// "Room lock" for the max-realism mode: the AI may re-render the whole frame, so after the edit we copy
// every room pixel back from the user's original photo except the region the AI really changed around
// the product (the redrawn product, its shadow and reflection). That region is found by a difference
// mask between the AI output and the original room, kept only where it is connected to the product's
// placement box, then grown and feathered. Result: the room is pixel-identical outside the product.
// computeLockMask is pure (Node-testable); applyRoomLock needs a DOM canvas.

export const LOCK_GRID = 320;      // mask resolution (long side, px)
export const LOCK_THRESHOLD = 22;  // per-channel difference (0-255) that counts as "changed"

/**
 * @param {Uint8ClampedArray|Uint8Array} room RGBA pixels of the original room at gw×gh
 * @param {Uint8ClampedArray|Uint8Array} ai   RGBA pixels of the AI output at gw×gh
 * @param {{x0,y0,x1,y1}} box placement box in grid pixels (always kept)
 * @returns {Uint8Array} gw*gh mask, 255 = take AI pixel, 0 = keep room pixel (before feathering)
 */
export function computeLockMask(room, ai, gw, gh, box, { threshold = LOCK_THRESHOLD, grow = 2 } = {}) {
  const n = gw * gh;
  const changed = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const d = Math.max(Math.abs(room[p] - ai[p]), Math.abs(room[p + 1] - ai[p + 1]), Math.abs(room[p + 2] - ai[p + 2]));
    if (d > threshold) changed[i] = 1;
  }
  const keep = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  const x0 = Math.max(0, Math.floor(box.x0)), y0 = Math.max(0, Math.floor(box.y0));
  const x1 = Math.min(gw - 1, Math.ceil(box.x1)), y1 = Math.min(gh - 1, Math.ceil(box.y1));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * gw + x; keep[i] = 1; queue[tail++] = i; }
  while (head < tail) { // flood-fill the changed pixels connected to the placement box
    const i = queue[head++]; const x = i % gw, y = (i - x) / gw;
    if (x > 0 && !keep[i - 1] && changed[i - 1]) { keep[i - 1] = 1; queue[tail++] = i - 1; }
    if (x < gw - 1 && !keep[i + 1] && changed[i + 1]) { keep[i + 1] = 1; queue[tail++] = i + 1; }
    if (y > 0 && !keep[i - gw] && changed[i - gw]) { keep[i - gw] = 1; queue[tail++] = i - gw; }
    if (y < gh - 1 && !keep[i + gw] && changed[i + gw]) { keep[i + gw] = 1; queue[tail++] = i + gw; }
  }
  let cur = keep; // grow (square dilation) so edges/shadow fringes come from the AI image
  for (let g = 0; g < grow; g++) {
    const next = new Uint8Array(n);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      if (cur[i] || (x > 0 && cur[i - 1]) || (x < gw - 1 && cur[i + 1]) || (y > 0 && cur[i - gw]) || (y < gh - 1 && cur[i + gw])) next[i] = 1;
    }
    cur = next;
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = cur[i] ? 255 : 0;
  return out;
}

/** Placement rect (room px) → box in a grid scaled by s. */
export const gridBox = (placement, s) => ({ x0: placement.x * s, y0: placement.y * s, x1: (placement.x + placement.w) * s, y1: (placement.y + placement.h) * s });

const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('INVALID_IMAGE')); i.src = src; });

/**
 * Room-locked result as a JPEG data URL at the room's size.
 * @param {string} roomDataUrl original room (canvas size), @param {string} aiDataUrl AI output (any size)
 */
export async function applyRoomLock({ roomDataUrl, aiDataUrl, placement, canvas, doc = document }) {
  const [room, ai] = await Promise.all([loadImg(roomDataUrl), loadImg(aiDataUrl)]);
  const W = canvas.width, H = canvas.height;
  const s = LOCK_GRID / Math.max(W, H);
  const gw = Math.max(8, Math.round(W * s)), gh = Math.max(8, Math.round(H * s));
  const mk = (w, h) => { const c = doc.createElement('canvas'); c.width = w; c.height = h; return c; };
  const sample = (img) => { const c = mk(gw, gh); const x = c.getContext('2d', { willReadFrequently: true }); x.filter = 'blur(1px)'; x.drawImage(img, 0, 0, gw, gh); return x.getImageData(0, 0, gw, gh).data; };
  const mask = computeLockMask(sample(room), sample(ai), gw, gh, gridBox(placement, s));
  const mc = mk(gw, gh); const mx = mc.getContext('2d'); const md = mx.createImageData(gw, gh);
  for (let i = 0; i < mask.length; i++) { md.data[i * 4 + 3] = mask[i]; }
  mx.putImageData(md, 0, 0);
  const layer = mk(W, H); const lx = layer.getContext('2d');
  lx.drawImage(ai, 0, 0, W, H);
  lx.globalCompositeOperation = 'destination-in';
  lx.filter = `blur(${Math.max(2, Math.round(W / 250))}px)`; // feather the seam
  lx.imageSmoothingEnabled = true;
  lx.drawImage(mc, 0, 0, W, H);
  const out = mk(W, H); const ox = out.getContext('2d');
  ox.drawImage(room, 0, 0, W, H);
  ox.drawImage(layer, 0, 0);
  let used = 0; for (let i = 0; i < mask.length; i++) used += mask[i] ? 1 : 0;
  return { dataUrl: out.toDataURL('image/jpeg', 0.92), aiArea: used / mask.length };
}
