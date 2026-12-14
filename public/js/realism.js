// Photographic compositing helpers: place a furniture cutout (transparent product photo) into a
// room photo with contact + directional shadows, light/colour matching and soft edges.
// Pure canvas 2D — runs offline in the APK, no AI involved.

const cutoutCache = new Map();

// Real-world width (m) that the cutout's pixel width represents. The product photos are 3/4 views,
// so the visible width is roughly length + a slice of the depth. Catalog may override with cutoutSpanCm.
export function cutoutSpanM(item) {
  if (item.cutoutSpanCm) return item.cutoutSpanCm / 100;
  const d = item.dimensionsCm;
  return (d.length + d.width * 0.35) / 100;
}

export function loadImage(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

export async function loadCutout(item) {
  if (!item?.cutout) return null;
  if (!cutoutCache.has(item.cutout)) cutoutCache.set(item.cutout, loadImage(item.cutout).catch(() => null));
  return cutoutCache.get(item.cutout);
}

// Average light of a room image: brightness (0..1), warmth (r-b, -1..1), dominant light side (-1 left .. 1 right).
export function analyzeLight(src, sw, sh) {
  const W = 48, H = Math.max(8, Math.round(48 * (sh / sw)) || 32);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  try { ctx.drawImage(src, 0, 0, W, H); } catch { return defaultLight(); }
  let d;
  try { d = ctx.getImageData(0, 0, W, H).data; } catch { return defaultLight(); }
  let r = 0, g = 0, b = 0, n = 0, left = 0, right = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
    if (x < W / 2) left += l; else right += l;
  }
  r /= n; g /= n; b /= n;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const side = Math.max(-1, Math.min(1, (right - left) / Math.max(1, right + left) * 6));
  return { lum, warmth: (r - b) / 255, r, g, b, side };
}
function defaultLight() { return { lum: 0.6, warmth: 0.05, r: 160, g: 150, b: 140, side: 0 }; }

// Colour-match the cutout to the room: brightness/contrast toward the room's exposure and a subtle
// tint toward its average colour. Returns a canvas the size of the cutout (or a scaled size).
export function matchCutout(img, light, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, { flip = false } = {}) {
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d');
  const L = light || defaultLight();
  // Studio photos are exposed for ~0.62 average; pull toward the room (kept subtle).
  const bright = clamp(0.88 + (L.lum - 0.55) * 0.45, 0.72, 1.1);
  const contrast = clamp(0.94 + (L.lum - 0.5) * 0.15, 0.85, 1.02);
  const sat = clamp(0.96 + L.warmth * 0.2, 0.9, 1.04);
  ctx.save();
  if (flip) { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
  ctx.filter = `brightness(${bright.toFixed(3)}) contrast(${contrast.toFixed(3)}) saturate(${sat.toFixed(3)})`;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  ctx.restore();
  // ambient tint (room colour bleeding onto the furniture), only where the furniture is
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = `rgba(${L.r | 0},${L.g | 0},${L.b | 0},0.07)`;
  ctx.fillRect(0, 0, c.width, c.height);
  // light falloff across the piece: brighter on the window side, slightly darker at the base
  const gx = ctx.createLinearGradient(0, 0, c.width, 0);
  const lit = 'rgba(255,248,236,0.07)', shade = 'rgba(0,0,0,0.12)';
  gx.addColorStop(0, L.side < 0 ? lit : shade); gx.addColorStop(1, L.side < 0 ? shade : lit);
  ctx.fillStyle = gx; ctx.fillRect(0, 0, c.width, c.height);
  const gy = ctx.createLinearGradient(0, 0, 0, c.height);
  gy.addColorStop(0.55, 'rgba(0,0,0,0)'); gy.addColorStop(1, 'rgba(0,0,0,0.16)');
  ctx.fillStyle = gy; ctx.fillRect(0, 0, c.width, c.height);
  ctx.globalCompositeOperation = 'source-over';
  return c;
}

// Draw the furniture into ctx at rect {x,y,w,h} (y+h = floor contact line).
export function drawFurniture(ctx, img, rect, light, { flip = false, rotation = 0 } = {}) {
  const L = light || defaultLight();
  const { x, y, w, h } = rect;
  const base = y + h;
  const cx = x + w / 2;
  const shadowStrength = clamp(0.35 + L.lum * 0.4, 0.3, 0.7);
  const { canvas: matched, sil } = cachedMatch(img, L, w, h, flip, shadowStrength);

  ctx.save();
  if (rotation) { ctx.translate(cx, base); ctx.rotate(rotation); ctx.translate(-cx, -base); }

  // 1) soft directional drop shadow: the silhouette offset away from the light and blurred,
  //    as if cast on the wall / floor just behind the piece
  const dir = L.side >= 0 ? -1 : 1; // light from the right -> shadow to the left
  ctx.save();
  ctx.filter = `blur(${Math.max(3, h * 0.045).toFixed(1)}px)`;
  ctx.globalAlpha = 0.75;
  ctx.drawImage(sil, x + dir * h * 0.07, y - h * 0.025, w, h);
  ctx.restore();
  // floor-plane shear (long soft shadow toward the back): a point t px above the base lands
  // t*0.18 above it and t*0.5 sideways
  ctx.save();
  ctx.filter = `blur(${Math.max(4, h * 0.06).toFixed(1)}px)`;
  ctx.globalAlpha = 0.6;
  ctx.transform(1, 0, -dir * 0.5, 0.18, 0, base - h * 0.06);
  ctx.drawImage(sil, x, -h, w, h);
  ctx.restore();

  // 2) contact shadow: ambient occlusion under the piece, spanning back feet -> front feet
  ctx.save();
  ctx.filter = `blur(${Math.max(3, h * 0.04).toFixed(1)}px)`;
  ctx.fillStyle = `rgba(0,0,0,${(shadowStrength * 0.9).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(cx, base - h * 0.1, w * 0.46, Math.max(4, h * 0.075), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.filter = `blur(${Math.max(1.5, h * 0.012).toFixed(1)}px)`;
  ctx.fillStyle = `rgba(0,0,0,${(shadowStrength * 0.55).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(cx, base - h * 0.035, w * 0.42, Math.max(2, h * 0.025), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 3) the furniture, with slight edge feathering (soft halo pass + sharp pass)
  ctx.save();
  ctx.filter = 'blur(0.8px)';
  ctx.globalAlpha = 0.9;
  ctx.drawImage(matched, x, y, w, h);
  ctx.restore();
  ctx.drawImage(matched, x, y, w, h);
  ctx.restore();
}

const matchMemo = new WeakMap();
function cachedMatch(img, L, w, h, flip, shadowStrength) {
  const key = [Math.round(w), Math.round(h), flip, L.lum.toFixed(3), L.side.toFixed(2), L.r | 0, L.g | 0, L.b | 0].join('|');
  const hit = matchMemo.get(img);
  if (hit && hit.key === key) return hit;
  const canvas = matchCutout(img, L, w, h, { flip });
  const entry = { key, canvas, sil: silhouette(canvas, `rgba(0,0,0,${(shadowStrength * 0.5).toFixed(3)})`) };
  matchMemo.set(img, entry);
  return entry;
}

function silhouette(canvas, color) {
  const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color; ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

export function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
