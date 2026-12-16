// «واقعية قصوى» with Photoroom "Edit with AI" (apk-v7) — uses the Photoroom key the user already has,
// so no Gemini billing is needed. Request builder + pure pixel pipeline shared by the app (direct mode,
// key on the phone only) and the Node server (PHOTOROOM_API_KEY). No DOM access at import time.
//
// Pipeline (crop-edit-paste, see docs/max-realism.md):
//   1. guide   = room photo with the product (corner-pinned by the user) pasted at its true scale;
//   2. crop    = product bbox + 40% margin on every side (min context), upscaled so its long side is
//                ~1280 px → the product gets far more of Edit-with-AI's 1K output pixels than in the full frame;
//   3. Edit with AI on the crop: imageFile = guide crop, removeBackground=false, referenceBox=originalImage,
//      editWithAI.mode=ai.auto, prompt "do NOT redraw the product … keep exact size and position",
//      editWithAI.additionalImages.product.imageFile = clean cut-out on white;
//   4. checks  = output size must match the crop (aspect), and the product bbox may not grow > 15%
//                (scale guard) — otherwise the plain standard (v5) result stays on screen;
//   5. paste   = tone/colour match on the crop border, optional PRODUCT LOCK (original warped cut-out
//                pixels blended back where the AI barely changed them; AI shadows/light kept at edges),
//                change mask limited to the product + shadow zone, feathered paste. Outside the crop the
//                room is the original photo (room lock).
// Photoroom docs (Dec 2026): Edit with AI renders at 1K; 2K/4K exist only on Enterprise plans and the
// public OpenAPI (https://image-api.photoroom.com/openapi) has no resolution parameter for /v2/edit, so
// none is sent — the crop is how the product gets more pixels.
import { PHOTOROOM_EDIT_URL, PHOTOROOM_ERRORS_AR, photoroomErrorAr, PhotoroomError, dataUrlToBytes, sendPhotoroomRequest } from './photoroom.js';

export const EDITAI_PROVIDER = 'photoroom';
export const EDITAI_MODEL = 'photoroom-edit-with-ai';
export const EDITAI_DEFAULTS = Object.freeze({
  margin: 0.4,        // crop margin on every side, fraction of the product bbox
  minCtxFrac: 0.3,    // crop is at least 30% of the photo's short side …
  minCtxPx: 256,      // … and at least 256 px
  maxAspect: 2,       // crop aspect kept within 1:2 … 2:1
  targetLong: 1280,   // upscale/downscale the crop to this long side …
  minLong: 1024,      // … unless it is already within [minLong, maxLong]
  maxLong: 1536,
  featherFrac: 0.03,  // soft paste edge, fraction of the crop's short side (2–4%)
  growthLimit: 1.15,  // scale guard: reject when the product bbox grows more than 15%
  seed: 7,
});

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const cleanText = (s, max = 400) => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------- geometry ----------------
/** Crop rectangle (room px, integers, inside the canvas) around the placement bbox. */
export function cropBox(placement, canvas, opts = {}) {
  const o = { ...EDITAI_DEFAULTS, ...opts };
  const W = Math.round(canvas.width), H = Math.round(canvas.height);
  const { x, y, w, h } = placement;
  if (!(w > 0 && h > 0 && W > 0 && H > 0)) throw new Error('INVALID_PLACEMENT');
  let x0 = x - w * o.margin, x1 = x + w + w * o.margin, y0 = y - h * o.margin, y1 = y + h + h * o.margin;
  const minSide = Math.min(Math.min(W, H), Math.max(o.minCtxPx, o.minCtxFrac * Math.min(W, H)));
  const grow = (a0, a1, size) => { const c = (a0 + a1) / 2; const s = Math.max(a1 - a0, size); return [c - s / 2, c + s / 2]; };
  [x0, x1] = grow(x0, x1, minSide); [y0, y1] = grow(y0, y1, minSide);
  if ((x1 - x0) / (y1 - y0) > o.maxAspect) [y0, y1] = grow(y0, y1, (x1 - x0) / o.maxAspect);
  if ((y1 - y0) / (x1 - x0) > o.maxAspect) [x0, x1] = grow(x0, x1, (y1 - y0) / o.maxAspect);
  const fit = (a0, a1, max) => { // shift inside, then intersect
    const s = Math.min(a1 - a0, max);
    if (a0 < 0) a0 = 0; if (a0 + s > max) a0 = max - s;
    return [a0, a0 + s];
  };
  [x0, x1] = fit(x0, x1, W); [y0, y1] = fit(y0, y1, H);
  const cx = Math.max(0, Math.floor(x0)), cy = Math.max(0, Math.floor(y0));
  return { x: cx, y: cy, w: Math.min(W, Math.ceil(x1)) - cx, h: Math.min(H, Math.ceil(y1)) - cy };
}

/** Size the crop is sent at: long side ~targetLong (kept as is when already in [minLong, maxLong]). */
export function cropScale(crop, opts = {}) {
  const o = { ...EDITAI_DEFAULTS, ...opts };
  const long = Math.max(crop.w, crop.h);
  const s = long >= o.minLong && long <= o.maxLong ? 1 : o.targetLong / long;
  return { s, w: Math.max(1, Math.round(crop.w * s)), h: Math.max(1, Math.round(crop.h * s)) };
}

/** Placement bbox expressed in crop pixels. */
export const boxInCrop = (placement, crop) => ({ x0: placement.x - crop.x, y0: placement.y - crop.y, x1: placement.x + placement.w - crop.x, y1: placement.y + placement.h - crop.y });

/**
 * The AI must return the crop at the aspect it was sent (within 2%). Edit with AI renders at its
 * native ~1 MP (a 1280×694 crop came back 1387×752 in the Dec 2026 test), so only the aspect is
 * checked and the image is resized back to the crop.
 */
export function outputSizeOk(sent, got) {
  if (!(got?.width > 0 && got?.height > 0 && sent?.w > 0 && sent?.h > 0)) return false;
  return Math.abs(Math.log((sent.w / sent.h) / (got.width / got.height))) < 0.02;
}

// ---------------- prompt + request ----------------
/** Prompt "B" from the Dec 2026 experiment (3/3 products faithful) + scale guard. */
export function buildEditAIPrompt(item = {}) {
  const name = cleanText(item.nameEn || item.nameFr || item.name || 'furniture item', 120);
  const feat = cleanText(item.aiFeatures || '', 400) || 'same number of doors, drawers, shelves, cushions and handles, same colours and materials';
  return [
    `The ${name} in this room photo was pasted in. Do NOT redraw, restyle or re-design the ${name}: keep it pixel-faithful to the reference image (${feat}).`,
    `Keep its exact size and position: do not enlarge, shrink, move, rotate or crop it, and keep every part of it at the same place.`,
    'Only make it physically sit in the room: replace the fake oval shadow with a realistic soft contact shadow and ambient occlusion under it and on the nearby wall, adjust its perspective only very slightly to match the floor, and match its lighting, colour temperature, grain and sharpness to the room.',
    'Keep everything else in the photo exactly unchanged. Do not add objects, text, logos or watermarks. Photorealistic interior photo.',
  ].join(' ');
}

/**
 * @param {{mime:string,bytes:Uint8Array}} p.guide     guide crop (JPEG)
 * @param {{mime:string,bytes:Uint8Array}} p.reference clean product cut-out on white
 * @returns {{url, method:'POST', headers, parts}}  parts as in photoroom.js (text {name,value}, file {name,bytes,contentType,fileName})
 */
export function buildEditAIRequest({ apiKey, guide, reference, item, seed = EDITAI_DEFAULTS.seed, prompt }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('MISSING_KEY');
  if (!guide?.bytes?.length || !reference?.bytes?.length || !/^image\//.test(guide.mime || '') || !/^image\//.test(reference.mime || '')) throw new Error('INVALID_IMAGE');
  const parts = [
    { name: 'imageFile', bytes: guide.bytes, contentType: guide.mime, fileName: 'guide.jpg' },
    { name: 'removeBackground', value: 'false' },
    { name: 'referenceBox', value: 'originalImage' },
    { name: 'editWithAI.mode', value: 'ai.auto' },
    { name: 'editWithAI.prompt', value: prompt || buildEditAIPrompt(item) },
    { name: 'editWithAI.seed', value: String(seed) },
    { name: 'editWithAI.additionalImages.product.imageFile', bytes: reference.bytes, contentType: reference.mime, fileName: 'product.jpg' },
  ];
  return { url: PHOTOROOM_EDIT_URL, method: 'POST', headers: { 'x-api-key': key, Accept: 'image/png, application/json' }, parts };
}

/**
 * One Edit-with-AI call on the guide crop (app direct mode or server). → data URL of the AI crop.
 * Throws PhotoroomError (codes as photoroom.js: INVALID_KEY, NO_CREDITS, RATE_LIMIT, BAD_REQUEST …).
 */
export async function stageEditAI({ apiKey, guideDataUrl, referenceDataUrl, item, seed, native, fetchImpl, timeoutMs = 120000 }) {
  let req;
  try {
    req = buildEditAIRequest({ apiKey, guide: dataUrlToBytes(guideDataUrl), reference: dataUrlToBytes(referenceDataUrl), item, seed });
  } catch (e) { throw new PhotoroomError(e.message); }
  const opts = { timeoutMs };
  if (native !== undefined) opts.native = native;
  if (fetchImpl !== undefined) opts.fetchImpl = fetchImpl;
  return sendPhotoroomRequest(req, opts);
}

// ---------------- errors ----------------
export const EDITAI_ERRORS_AR = {
  ...PHOTOROOM_ERRORS_AR,
  SCALE_GUARD: 'غيّر الذكاء الاصطناعي حجم القطعة (أكبر من 15%)، فعُرضت النتيجة العادية الدقيقة بدلاً منه. أعد المحاولة أو عدّل الزوايا.',
  SIZE_MISMATCH: 'أعاد Photoroom صورة بمقاس مختلف عن المطلوب، فعُرضت النتيجة العادية.',
  NO_PRODUCT: 'لم يُعثر على القطعة في نتيجة الذكاء الاصطناعي، فعُرضت النتيجة العادية.',
  MISSING_KEY: 'لم يُحفظ مفتاح Photoroom بعد (الإعدادات ⚙️).',
};
export const editaiErrorAr = (e) => EDITAI_ERRORS_AR[e?.code || e?.message] || photoroomErrorAr(e);

// ---------------- pixel pipeline (RGBA arrays, all the same w×h = crop at room resolution) ----------------
/** Max-channel |a-b| per pixel, box-blurred (radius r) to ignore JPEG noise. */
export function diffMap(a, b, w, h, r = 1) {
  const n = w * h, d = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) d[i] = Math.max(Math.abs(a[p] - b[p]), Math.abs(a[p + 1] - b[p + 1]), Math.abs(a[p + 2] - b[p + 2]));
  return r > 0 ? boxBlur(d, w, h, r) : d;
}

/** Separable box blur of a single-channel float map. */
export function boxBlur(src, w, h, r) {
  if (r <= 0) return Float32Array.from(src);
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0; const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / (2 * r + 1);
      acc += src[row + clamp(x + r + 1, 0, w - 1)] - src[row + clamp(x - r, 0, w - 1)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
    }
  }
  return out;
}

const intBox = (b, w, h) => ({ x0: clamp(Math.floor(b.x0), 0, w - 1), y0: clamp(Math.floor(b.y0), 0, h - 1), x1: clamp(Math.ceil(b.x1), 0, w - 1), y1: clamp(Math.ceil(b.y1), 0, h - 1) });

/** Flood fill of `on` pixels connected to the seeds (seedAll: every pixel of the box is a seed). */
function flood(on, w, h, box, { seedAll = false, limit = null } = {}) {
  const n = w * h, keep = new Uint8Array(n), q = new Int32Array(n);
  let head = 0, tail = 0;
  const b = intBox(box, w, h);
  const L = limit ? intBox(limit, w, h) : { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
  for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
    const i = y * w + x; if (seedAll || on[i]) { keep[i] = 1; q[tail++] = i; }
  }
  const push = (i, x, y) => { if (!keep[i] && on[i] && x >= L.x0 && x <= L.x1 && y >= L.y0 && y <= L.y1) { keep[i] = 1; q[tail++] = i; } };
  while (head < tail) {
    const i = q[head++], x = i % w, y = (i - x) / w;
    if (x > 0) push(i - 1, x - 1, y); if (x < w - 1) push(i + 1, x + 1, y);
    if (y > 0) push(i - w, x, y - 1); if (y < h - 1) push(i + w, x, y + 1);
  }
  return keep;
}

/**
 * Robust bbox of what differs from the empty room around the product: changed pixels (diff > thr)
 * connected to the placement box; a row/column counts when ≥ minFrac of the box extent is changed.
 * → {x0,y0,x1,y1} or null.
 */
export function changedBBox(diff, w, h, box, { thr = 40, minFrac = 0.45 } = {}) {
  const on = new Uint8Array(w * h);
  for (let i = 0; i < on.length; i++) on[i] = diff[i] > thr ? 1 : 0;
  const keep = flood(on, w, h, box);
  const bw = Math.max(1, box.x1 - box.x0), bh = Math.max(1, box.y1 - box.y0);
  const cols = new Int32Array(w), rows = new Int32Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (keep[y * w + x]) { cols[x]++; rows[y]++; }
  const first = (arr, need) => arr.findIndex((v) => v >= need);
  const last = (arr, need) => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] >= need) return i; return -1; };
  const x0 = first(cols, minFrac * bh), x1 = last(cols, minFrac * bh), y0 = first(rows, minFrac * bw), y1 = last(rows, minFrac * bw);
  if (x0 < 0 || y0 < 0 || x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

/**
 * Scale guard: compares the product's footprint in the AI output with the guide (both against the
 * empty room). Width growth and height growth measured from the floor line (the bottom of the guide
 * product) to the AI top, so new contact shadows below the piece do not count. Pass the tone-matched
 * AI crop: a global colour drift or the sandbox watermark over a window must not count as growth
 * (calibrated on the Dec 2026 outputs: enlarged TV 1.36 and wardrobe 1.19 rejected, faithful ones ≤ 1.03).
 */
export function scaleGuard({ room, guide, ai, w, h, box, limit = EDITAI_DEFAULTS.growthLimit, thr = 40 }) {
  const gb = changedBBox(diffMap(guide, room, w, h), w, h, box, { thr });
  const ab = changedBBox(diffMap(ai, room, w, h), w, h, box, { thr });
  if (!gb) return { ok: true, growth: 1, growthW: 1, growthH: 1, skipped: true };
  if (!ab) return { ok: false, code: 'NO_PRODUCT', growth: 0, growthW: 0, growthH: 0 };
  const growthW = (ab.x1 - ab.x0 + 1) / (gb.x1 - gb.x0 + 1);
  const growthH = (gb.y1 - ab.y0 + 1) / (gb.y1 - gb.y0 + 1);
  const growth = Math.max(growthW, growthH);
  return { ok: growth <= limit, code: growth <= limit ? null : 'SCALE_GUARD', growth, growthW, growthH, guideBox: gb, aiBox: ab };
}

/** Allowed change zone: the product box plus room for shadows (sides 12%, top 6%, bottom 22%). */
export const shadowZone = (box, w, h) => {
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  return { x0: Math.max(0, box.x0 - 0.12 * bw), y0: Math.max(0, box.y0 - 0.06 * bh), x1: Math.min(w - 1, box.x1 + 0.12 * bw), y1: Math.min(h - 1, box.y1 + 0.22 * bh) };
};

/**
 * Tone/colour match: per-channel gain/offset so the AI crop's border ring has the room's statistics
 * (removes global colour/exposure drift that would show as a seam). Gains clamped to [0.85, 1.18];
 * ring pixels that differ by more than `outlier` (watermark letters, new objects) are ignored.
 */
export function toneMatch(ai, room, w, h, zone, { ring = 0.12, outlier = 45 } = {}) {
  const band = Math.max(2, Math.round(ring * Math.min(w, h)));
  const s = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]]; // sumA, sumA2, sumR, sumR2, n
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= band && x < w - band && y >= band && y < h - band) continue;
    if (x >= zone.x0 && x <= zone.x1 && y >= zone.y0 && y <= zone.y1) continue;
    const p = (y * w + x) * 4;
    if (Math.max(Math.abs(ai[p] - room[p]), Math.abs(ai[p + 1] - room[p + 1]), Math.abs(ai[p + 2] - room[p + 2])) > outlier) continue; // watermark letters, new objects
    for (let c = 0; c < 3; c++) { const a = ai[p + c], r = room[p + c]; s[c][0] += a; s[c][1] += a * a; s[c][2] += r; s[c][3] += r * r; s[c][4]++; }
  }
  const out = new Uint8ClampedArray(ai);
  const params = s.map(([sa, sa2, sr, sr2, n]) => {
    if (n < 16) return { gain: 1, offset: 0 };
    const ma = sa / n, mr = sr / n;
    const sda = Math.sqrt(Math.max(1, sa2 / n - ma * ma)), sdr = Math.sqrt(Math.max(1, sr2 / n - mr * mr));
    const gain = clamp(sdr / sda, 0.85, 1.18);
    return { gain, offset: clamp(mr - gain * ma, -40, 40) };
  });
  for (let p = 0; p < out.length; p += 4) for (let c = 0; c < 3; c++) out[p + c] = ai[p + c] * params[c].gain + params[c].offset;
  return { data: out, params };
}

/** Min-filter (erosion) of an 8-bit alpha map, radius r (square). */
export function erode(alpha, w, h, r) {
  let cur = alpha;
  for (let k = 0; k < r; k++) {
    const nx = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let m = cur[i];
      if (x > 0) m = Math.min(m, cur[i - 1]); if (x < w - 1) m = Math.min(m, cur[i + 1]);
      if (y > 0) m = Math.min(m, cur[i - w]); if (y < h - 1) m = Math.min(m, cur[i + w]);
      nx[i] = m;
    }
    cur = nx;
  }
  return cur;
}

const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/**
 * Product lock: inside the (eroded) product alpha, blend the original warped cut-out pixels (from
 * the guide) back over the AI where the AI changed them only a little (diff < lo → original,
 * > hi → AI). Edges and strongly changed pixels (new shadows, light) stay AI.
 */
export function productLock(ai, guide, alpha, w, h, { lo = 16, hi = 42, erodePx = 2 } = {}) {
  const a = erode(alpha, w, h, erodePx);
  const d = diffMap(ai, guide, w, h, 1);
  const wgt = new Float32Array(w * h);
  for (let i = 0; i < wgt.length; i++) wgt[i] = (a[i] / 255) * (1 - smoothstep(lo, hi, d[i]));
  const ws = boxBlur(wgt, w, h, 1);
  const out = new Uint8ClampedArray(ai);
  let locked = 0, area = 0;
  for (let i = 0, p = 0; i < ws.length; i++, p += 4) {
    const k = Math.min(ws[i], a[i] / 255);
    if (a[i] > 127) { area++; if (k > 0.5) locked++; }
    if (k <= 0) continue;
    for (let c = 0; c < 3; c++) out[p + c] = ai[p + c] * (1 - k) + guide[p + c] * k;
  }
  return { data: out, lockedFrac: area ? locked / area : 0 };
}

/**
 * Change mask for the paste: AI pixels that differ from the room (diff > thr) connected to the product
 * box, limited to the shadow zone, grown and feathered; times a soft crop edge. → Float32 alpha 0..1.
 */
export function pasteMask(ai, room, w, h, box, { thr = 22, grow = 3, featherFrac = EDITAI_DEFAULTS.featherFrac } = {}) {
  const d = diffMap(ai, room, w, h, 1);
  const on = new Uint8Array(w * h);
  for (let i = 0; i < on.length; i++) on[i] = d[i] > thr ? 1 : 0;
  const zone = shadowZone(box, w, h);
  let keep = flood(on, w, h, box, { seedAll: true, limit: zone });
  for (let g = 0; g < grow; g++) {
    const nx = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      nx[i] = keep[i] || (x > 0 && keep[i - 1]) || (x < w - 1 && keep[i + 1]) || (y > 0 && keep[i - w]) || (y < h - 1 && keep[i + w]) ? 1 : 0;
    }
    keep = nx;
  }
  const f = Math.max(2, Math.round(featherFrac * Math.min(w, h)));
  const m = boxBlur(Float32Array.from(keep), w, h, Math.max(1, Math.round(f / 2)));
  let area = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const edge = clamp(Math.min(x, y, w - 1 - x, h - 1 - y) / f, 0, 1);
    m[i] = clamp(m[i], 0, 1) * edge;
    area += m[i];
  }
  return { mask: m, area: area / (w * h) };
}

/**
 * Whole paste step on the crop. All arrays RGBA w×h (room = empty room crop, guide = guide crop,
 * ai = AI crop resized to the crop, alpha = warped product alpha w×h 0..255).
 * → { data (final crop RGBA), guard, lockedFrac, maskArea, tone }  or throws Error(code) when the guard rejects.
 */
export function composeCrop({ room, guide, ai, alpha, w, h, box, productLockOn = true, opts = {} }) {
  const o = { ...EDITAI_DEFAULTS, ...opts };
  const zone = shadowZone(box, w, h);
  const tone = toneMatch(ai, room, w, h, zone);
  const guard = scaleGuard({ room, guide, ai: tone.data, w, h, box, limit: o.growthLimit });
  if (!guard.ok) { const e = new Error(guard.code); e.code = guard.code; e.guard = guard; throw e; }
  let img = tone.data, lockedFrac = 0;
  if (productLockOn && alpha) ({ data: img, lockedFrac } = productLock(img, guide, alpha, w, h));
  const { mask, area } = pasteMask(img, room, w, h, box, { featherFrac: o.featherFrac });
  const out = new Uint8ClampedArray(room);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const k = mask[i]; if (k <= 0) continue;
    for (let c = 0; c < 3; c++) out[p + c] = room[p + c] * (1 - k) + img[p + c] * k;
  }
  return { data: out, guard, lockedFrac, maskArea: area, tone: tone.params };
}
