// «إفراغ الغرفة» — offline removal of the customer's old furniture from a room photo.
// Pure pixel code (RGBA Uint8ClampedArray + mask Uint8Array, 1 = remove), no DOM → Node tests run it.
//
// Local fill (works with no network and no key):
//   1. multi-scale (anisotropic) harmonic fill: the masked hole is solved coarse-to-fine on an image pyramid; at each
//      level the hole is initialised from the level below and relaxed with Gauss-Seidel sweeps
//      (each hole pixel = mean of its 4 neighbours), so wall/floor colours and gradients flow in from
//      every edge without seams; vertical neighbours weigh less (default 0.3) because room photos are
//      dominated by horizontal structure (skirting tiles, floor/wall line), which then carries across;
//   2. "patch-lite" (texture=true, default): hole pixels copy the pixel mirrored across the nearest hole
//      edge on their row (column fallback), so tiles / skirting / grain keep their real colours, then a
//      guided Poisson relaxation blends the copies into the border and softens the seams.
// Good for walls / floors / plain backgrounds; large holes over strong patterns look smeared — that is
// what the optional AI removal (erase-ai.js) is for.

export function inpaint(rgba, w, h, mask, { texture = true, iters = 24, vertical = 0.3, sweeps = 60 } = {}) {
  const n = w * h;
  if (rgba.length !== n * 4 || mask.length !== n) throw new Error('SIZE_MISMATCH');
  const img = new Float32Array(n * 3), known = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    img[i * 3] = rgba[i * 4]; img[i * 3 + 1] = rgba[i * 4 + 1]; img[i * 3 + 2] = rgba[i * 4 + 2];
    known[i] = mask[i] ? 0 : 1;
  }
  const out = new Uint8ClampedArray(rgba);
  if (known.every((k) => k === 1)) return out;
  const orig = texture ? new Float32Array(img) : null;
  fillLevel(img, known, w, h, iters, vertical);           // smooth base (also the fallback where no source exists)
  if (texture) mirrorPoisson(img, orig, known, w, h, sweeps);
  for (let i = 0; i < n; i++) if (!known[i]) { out[i * 4] = img[i * 3]; out[i * 4 + 1] = img[i * 3 + 1]; out[i * 4 + 2] = img[i * 3 + 2]; out[i * 4 + 3] = 255; }
  return out;
}

/**
 * "Patch-lite": every hole pixel copies the pixel mirrored across the NEAREST hole edge on its row
 * (column when the row has none) — skirting tiles, floor joints and wall grain continue into the hole
 * with their real colours. Then a guided Poisson relaxation keeps those gradients, removes the seams
 * where the left and right copies meet, and matches the colours to the hole border.
 */
function mirrorPoisson(img, orig, known, w, h, sweeps) {
  const n = w * h, M = new Float32Array(img), side = new Int8Array(n); // side: 1 left, 2 right, 3 top, 4 bottom, 0 none
  const take = (i, s, sd) => { if (s >= 0 && known[s]) { M[i * 3] = orig[s * 3]; M[i * 3 + 1] = orig[s * 3 + 1]; M[i * 3 + 2] = orig[s * 3 + 2]; side[i] = sd; return true; } return false; };
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (known[y * w + x]) { x++; continue; }
      const a = x; while (x < w && !known[y * w + x]) x++; const b = x - 1;
      for (let xx = a; xx <= b; xx++) {
        const i = y * w + xx, dl = xx - a, dr = b - xx, L = a - 1 - dl, R = b + 1 + dr;
        const lOk = L >= 0, rOk = R < w;
        if (dl <= dr) { if (!(lOk && take(i, y * w + L, 1))) if (rOk) take(i, y * w + R, 2); }
        else if (!(rOk && take(i, y * w + R, 2))) if (lOk) take(i, y * w + L, 1);
      }
    }
  }
  for (let x = 0; x < w; x++) { // rows without a usable source → columns
    let y = 0;
    while (y < h) {
      if (known[y * w + x]) { y++; continue; }
      const a = y; while (y < h && !known[y * w + x]) y++; const b = y - 1;
      for (let yy = a; yy <= b; yy++) {
        const i = yy * w + x; if (side[i]) continue;
        const dt = yy - a, db = b - yy, T = a - 1 - dt, B = b + 1 + db;
        if (dt <= db) { if (!(T >= 0 && take(i, T * w + x, 3))) if (B < h) take(i, B * w + x, 4); }
        else if (!(B < h && take(i, B * w + x, 4))) if (T >= 0) take(i, T * w + x, 3);
      }
    }
  }
  const holes = [];
  for (let i = 0; i < n; i++) if (!known[i]) { holes.push(i); if (side[i]) for (let c = 0; c < 3; c++) img[i * 3 + c] = M[i * 3 + c]; }
  // guided Gauss-Seidel: R_i = mean(R_n + g_in), g = M_i − M_n inside one copy, 0 across a seam / at the border
  const G = (i, j) => (known[j] || !side[i] || side[i] !== side[j] ? -1 : 1);
  for (let s = 0; s < sweeps; s++) {
    const fwd = s % 2 === 0;
    for (let k = 0; k < holes.length; k++) {
      const i = holes[fwd ? k : holes.length - 1 - k], x = i % w, y = (i / w) | 0;
      let c = 0, r = 0, g = 0, b = 0;
      const nb = (j) => {
        const guided = G(i, j) > 0;
        r += img[j * 3] + (guided ? M[i * 3] - M[j * 3] : 0);
        g += img[j * 3 + 1] + (guided ? M[i * 3 + 1] - M[j * 3 + 1] : 0);
        b += img[j * 3 + 2] + (guided ? M[i * 3 + 2] - M[j * 3 + 2] : 0); c++;
      };
      if (x > 0) nb(i - 1); if (x < w - 1) nb(i + 1); if (y > 0) nb(i - w); if (y < h - 1) nb(i + w);
      img[i * 3] = r / c; img[i * 3 + 1] = g / c; img[i * 3 + 2] = b / c;
    }
  }
}

function fillLevel(img, known, w, h, iters, kv = 1) {
  const holes = [];
  for (let i = 0; i < w * h; i++) if (!known[i]) holes.push(i);
  if (!holes.length) return;
  let sweeps;
  if (w > 24 && h > 24) {
    const lw = Math.ceil(w / 2), lh = Math.ceil(h / 2);
    const limg = new Float32Array(lw * lh * 3), lknown = new Uint8Array(lw * lh);
    for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
      let c = 0, r = 0, g = 0, b = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const sx = 2 * x + dx, sy = 2 * y + dy; if (sx >= w || sy >= h) continue;
        const si = sy * w + sx; if (!known[si]) continue;
        c++; r += img[si * 3]; g += img[si * 3 + 1]; b += img[si * 3 + 2];
      }
      const li = y * lw + x;
      if (c) { lknown[li] = 1; limg[li * 3] = r / c; limg[li * 3 + 1] = g / c; limg[li * 3 + 2] = b / c; }
    }
    fillLevel(limg, lknown, lw, lh, iters, kv);
    for (const i of holes) { // bilinear upsample of the solved low level
      const x = i % w, y = (i / w) | 0;
      const fx = Math.min(lw - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), fy = Math.min(lh - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = fx | 0, y0 = fy | 0, x1 = Math.min(lw - 1, x0 + 1), y1 = Math.min(lh - 1, y0 + 1), ax = fx - x0, ay = fy - y0;
      for (let c = 0; c < 3; c++) {
        const v = (limg[(y0 * lw + x0) * 3 + c] * (1 - ax) + limg[(y0 * lw + x1) * 3 + c] * ax) * (1 - ay)
          + (limg[(y1 * lw + x0) * 3 + c] * (1 - ax) + limg[(y1 * lw + x1) * 3 + c] * ax) * ay;
        img[i * 3 + c] = v;
      }
    }
    sweeps = iters;
  } else {
    let c = 0; const m = [0, 0, 0];
    for (let i = 0; i < w * h; i++) if (known[i]) { c++; m[0] += img[i * 3]; m[1] += img[i * 3 + 1]; m[2] += img[i * 3 + 2]; }
    for (const i of holes) for (let k = 0; k < 3; k++) img[i * 3 + k] = c ? m[k] / c : 128;
    sweeps = c ? 300 : 0;
  }
  for (let s = 0; s < sweeps; s++) { // Gauss-Seidel, alternating direction
    const fwd = s % 2 === 0;
    for (let k = 0; k < holes.length; k++) {
      const i = holes[fwd ? k : holes.length - 1 - k], x = i % w, y = (i / w) | 0;
      let c = 0, r = 0, g = 0, b = 0;
      if (x > 0) { const j = (i - 1) * 3; r += img[j]; g += img[j + 1]; b += img[j + 2]; c++; }
      if (x < w - 1) { const j = (i + 1) * 3; r += img[j]; g += img[j + 1]; b += img[j + 2]; c++; }
      if (y > 0) { const j = (i - w) * 3; r += kv * img[j]; g += kv * img[j + 1]; b += kv * img[j + 2]; c += kv; }
      if (y < h - 1) { const j = (i + w) * 3; r += kv * img[j]; g += kv * img[j + 1]; b += kv * img[j + 2]; c += kv; }
      img[i * 3] = r / c; img[i * 3 + 1] = g / c; img[i * 3 + 2] = b / c;
    }
  }
}

// ---------------- mask helpers ----------------
/** Paint (value 1) or clear (0) a filled disc into the mask. */
export function paintDisc(mask, w, h, cx, cy, r, value = 1) {
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) mask[y * w + x] = value;
}
/** Stroke between two points (discs every r/2 px). */
export function paintLine(mask, w, h, a, b, r, value = 1) {
  const d = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(1, Math.ceil(d / Math.max(1, r / 2)));
  for (let s = 0; s <= steps; s++) paintDisc(mask, w, h, a.x + (b.x - a.x) * s / steps, a.y + (b.y - a.y) * s / steps, r, value);
}
export const maskCount = (mask) => { let c = 0; for (let i = 0; i < mask.length; i++) if (mask[i]) c++; return c; };
export function maskBBox(mask, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
/** Square dilation by r px (separable max). */
export function dilateMask(mask, w, h, r) {
  if (r <= 0) return new Uint8Array(mask);
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { let last = -1e9; for (let x = 0; x < w; x++) { if (mask[y * w + x]) last = x; if (x - last <= r) tmp[y * w + x] = 1; }
    last = 1e9; for (let x = w - 1; x >= 0; x--) { if (mask[y * w + x]) last = x; if (last - x <= r) tmp[y * w + x] = 1; } }
  for (let x = 0; x < w; x++) { let last = -1e9; for (let y = 0; y < h; y++) { if (tmp[y * w + x]) last = y; if (y - last <= r) out[y * w + x] = 1; }
    last = 1e9; for (let y = h - 1; y >= 0; y--) { if (tmp[y * w + x]) last = y; if (last - y <= r) out[y * w + x] = 1; } }
  return out;
}
/** Soft alpha (0..1): mask grown by `grow` px, then box-feathered by `feather` px. */
export function featherMask(mask, w, h, grow = 6, feather = 6) {
  const m = dilateMask(mask, w, h, grow), a = new Float32Array(w * h);
  for (let i = 0; i < a.length; i++) a[i] = m[i];
  if (feather <= 0) return a;
  const tmp = new Float32Array(w * h), r = feather, d = 2 * r + 1;
  for (let y = 0; y < h; y++) { let s = 0; for (let x = -r; x <= r; x++) s += a[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) { tmp[y * w + x] = s / d; s += a[y * w + Math.min(w - 1, x + r + 1)] - a[y * w + Math.max(0, x - r)]; } }
  for (let x = 0; x < w; x++) { let s = 0; for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) { a[y * w + x] = s / d; s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]; } }
  for (let i = 0; i < a.length; i++) if (mask[i]) a[i] = 1; // the painted area itself is always replaced
  return a;
}
/** base outside the mask, `over` (e.g. the AI result) inside it, soft edge. Same size RGBA arrays. */
export function blendByAlpha(base, over, alpha) {
  const out = new Uint8ClampedArray(base.length);
  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i];
    for (let c = 0; c < 3; c++) out[i * 4 + c] = base[i * 4 + c] * (1 - a) + over[i * 4 + c] * a;
    out[i * 4 + 3] = 255;
  }
  return out;
}
/** Room photo with the painted area tinted red — what the AI is shown so it knows what to remove. */
export function markedImage(rgba, mask, { color = [255, 0, 60], opacity = 0.55 } = {}) {
  const out = new Uint8ClampedArray(rgba);
  for (let i = 0; i < mask.length; i++) if (mask[i]) for (let c = 0; c < 3; c++) out[i * 4 + c] = rgba[i * 4 + c] * (1 - opacity) + color[c] * opacity;
  return out;
}
