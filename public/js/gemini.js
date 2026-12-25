// «واقعية قصوى» (maximum realism, experimental) — Gemini image editing ("Nano Banana") request
// builder shared by the Node server (server/services/providers/gemini.js) and the app's direct mode
// (user's own Google AI Studio key, stored on the phone only). No DOM access at import time.
//
// Pipeline (chosen by a prototype on real Algerian shop photos, Dec 2026 — see docs/max-realism.md):
//   1. the app builds a placement guide: the room photo with the product pasted where the user
//      dragged it, at its true scale (canvas composite, or the Photoroom result when it carries no
//      watermark);
//   2. Gemini receives [guide, shop reference photo of the product] + an engineered prompt and redraws
//      only the product (camera perspective, contact shadow, light match) — "harmonize, keep geometry";
//   3. the app applies a "room lock" (public/js/roomlock.js): every room pixel outside the region the AI
//      changed around the product is copied back from the original photo, so the room stays unchanged.
//
// Request:  POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
//           headers: x-goog-api-key, Content-Type: application/json
//           body: { contents:[{ role:'user', parts:[text, inlineData(guide), text, inlineData(reference), text(prompt)] }],
//                   generationConfig:{ responseModalities:['IMAGE'], imageConfig:{ aspectRatio, imageSize:'2K' } } }
// Response: candidates[0].content.parts[].inlineData { mimeType, data(base64) }
// Docs: https://ai.google.dev/gemini-api/docs/image-generation , https://ai.google.dev/api/generate-content
//
// In the APK the call goes through Capacitor native HTTP (no CORS), JSON in / JSON out.

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_GEMINI_MODEL = 'gemini-nano-banana-3';
/** Tried once, in order, when the preferred model is unknown to the key/project (404). */
export const FALLBACK_GEMINI_MODELS = Object.freeze(['gemini-nano-banana-2.1', 'gemini-3.1-flash-image']);
export const DEFAULT_IMAGE_SIZE = '2K';
export const SUPPORTED_ASPECT_RATIOS = Object.freeze(['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']);

export const MAX_REALISM_LABEL_AR = 'واقعية قصوى (تجريبي)';
export const MAX_REALISM_NOTE_AR = 'وضع تجريبي: الذكاء الاصطناعي يعيد رسم القطعة بمنظور الغرفة وإضاءتها، وقد يغيّر بعض التفاصيل قليلاً. قارن دائماً مع صورة المنتج الأصلية.';

const ASPECT_VALUES = SUPPORTED_ASPECT_RATIOS.map((r) => { const [a, b] = r.split(':').map(Number); return [r, a / b]; });
/** Closest Gemini aspect ratio to a w×h image. */
export function nearestAspectRatio(width, height) {
  const r = Number(width) / Number(height);
  if (!isFinite(r) || r <= 0) return '4:3';
  let best = ASPECT_VALUES[0];
  for (const cand of ASPECT_VALUES) if (Math.abs(Math.log(cand[1] / r)) < Math.abs(Math.log(best[1] / r))) best = cand;
  return best[0];
}

const clean = (s, max = 300) => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cm = (v) => { const n = Math.round(Number(v)); return n > 0 ? n : null; };

/** Product description for the prompt, from a catalogue item. */
export function describeProduct(item = {}) {
  const d = item.dimensionsCm || {};
  return {
    name: clean(item.nameEn || item.nameFr || item.name || 'furniture item', 120),
    width: cm(d.length), depth: cm(d.width), height: cm(d.height),
    features: clean(item.aiFeatures || '', 400),
  };
}

/**
 * The engineered prompt (English: the model follows English best). Image 1 = placement guide,
 * Image 2 = shop reference photo. The product's name, dimensions and countable features are injected.
 */
export function buildMaxRealismPrompt(item = {}) {
  const p = describeProduct(item);
  const dims = p.width && p.depth && p.height ? `${p.width} x ${p.depth} x ${p.height} cm (width x depth x height)` : 'real size as in the guide';
  const tall = p.height ? `a ${p.height} cm tall object` : 'this object';
  const features = p.features
    ? `Key features to keep exactly: ${p.features}.`
    : 'Before editing, count its doors, drawers, shelves, cushions and handles in image 2 and keep exactly those counts.';
  return [
    `Photo edit of a real room photo (image 1). The customer has pasted a furniture product into it as a placement guide. Image 2 is the shop's reference photo of that exact product: ${p.name}, ${dims}. ${features}`,
    'Goal: make image 1 look like one real photograph taken with the same camera, as if this exact product were really standing in this room.',
    '1. KEEP THE ROOM - same camera, framing, aspect ratio and field of view. Do not change, move, add or remove anything in the room (walls, floor, windows, view outside, lights, ceiling, other furniture and objects).',
    `2. KEEP PLACEMENT - the product stays at the same spot and about the same size in the frame, standing on the floor at the same place (only correct the size if it is clearly unrealistic for ${tall} at that spot).`,
    "3. REALISM - correct only the product's perspective so its base and top follow the floor plane and the room's vanishing lines (a slight 3D rotation is allowed so it stands parallel to the nearest wall); add soft dark contact shadows and ambient occlusion where it touches the floor and walls; match the room's light direction, colour temperature, exposure, contrast, grain and sharpness; a subtle reflection on glossy floors.",
    '4. PRODUCT FIDELITY (most important) - identical design to image 2: same number of doors, drawers, shelves, cushions and handles, same handle positions, same colours, materials, wood carving pattern and proportions. Do not add or remove parts. Remove guide artefacts (hard paste edges, fake shadow). Do not add a TV, decorations, pillows, text, logos or watermarks; ignore the background and any other objects of image 2.',
    'Output: one photorealistic image with the same composition and aspect ratio as image 1.',
  ].join('\n');
}

// ---------- bytes helpers ----------
export function splitDataUrl(dataUrl) {
  const m = /^data:(image\/[a-zA-Z+.-]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('INVALID_IMAGE');
  return { mimeType: m[1], data: m[2].replace(/\s+/g, '') };
}

// ---------- the request (transport-neutral) ----------
/**
 * @param {string} p.apiKey
 * @param {{mimeType:string,data:string}} p.guide      room photo with the product pasted (image 1)
 * @param {{mimeType:string,data:string}} p.reference  shop photo of the product (image 2)
 * @param {object} p.item                              catalogue item (name, dimensionsCm, aiFeatures)
 * @param {{width:number,height:number}} p.canvas      guide size → output aspect ratio
 * @returns {{url, method:'POST', headers, body, model}}
 */
export function buildGeminiRequest({ apiKey, guide, reference, item, canvas, model = DEFAULT_GEMINI_MODEL, imageSize = DEFAULT_IMAGE_SIZE, prompt }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('MISSING_KEY');
  if (!guide?.data || !reference?.data || !/^image\//.test(guide.mimeType || '') || !/^image\//.test(reference.mimeType || '')) throw new Error('INVALID_IMAGE');
  const text = prompt || buildMaxRealismPrompt(item);
  const body = {
    contents: [{
      role: 'user',
      parts: [
        { text: 'Image 1 (the room photo with the placement guide):' },
        { inlineData: { mimeType: guide.mimeType, data: guide.data } },
        { text: "Image 2 (the shop's reference photo of the product):" },
        { inlineData: { mimeType: reference.mimeType, data: reference.data } },
        { text },
      ],
    }],
    generationConfig: {
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: nearestAspectRatio(canvas?.width, canvas?.height), imageSize },
    },
  };
  return {
    url: `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`,
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body,
    model,
  };
}

// ---------- errors ----------
export class GeminiError extends Error {
  constructor(code, { status = 0, detail = '' } = {}) {
    super(code); this.code = code; this.status = status; this.detail = detail;
  }
}

const errInfo = (data) => {
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return { message: data.slice(0, 300), status: '', reasons: '' }; } }
  const e = Array.isArray(data) ? data[0]?.error : data?.error;
  const reasons = (e?.details || []).map((d) => d?.reason || '').join(' ');
  return { message: String(e?.message || '').slice(0, 300), status: String(e?.status || ''), reasons };
};

/** HTTP status + error body → error code. */
export function classifyGeminiError(status, data) {
  const { message, status: st, reasons } = errInfo(data);
  const all = `${message} ${st} ${reasons}`;
  if (/API_KEY_INVALID|API key not valid|API_KEY_.*(EXPIRED|REVOKED)/i.test(all)) return 'INVALID_KEY';
  if (/location is not supported|not available in your (country|region)/i.test(all)) return 'REGION';
  if (status === 401 || status === 403) return 'INVALID_KEY';
  if (status === 429 || st === 'RESOURCE_EXHAUSTED') return /quota|billing|limit:\s*0|free.?tier|plan/i.test(all) ? 'QUOTA' : 'RATE_LIMIT';
  if (/billing/i.test(all) || st === 'FAILED_PRECONDITION') return 'BILLING';
  if (status === 404) return 'MODEL_NOT_FOUND';
  if (status === 400 || status === 413) return 'BAD_REQUEST';
  if (status === 503 || status === 500 || status === 504) return 'PROVIDER_ERROR';
  return 'PROVIDER_ERROR';
}

const SAFETY_REASONS = new Set(['SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII']);

/** generateContent JSON → { mimeType, data } of the first image, or throws GeminiError. */
export function parseGeminiResponse(json) {
  if (typeof json === 'string') { try { json = JSON.parse(json); } catch { throw new GeminiError('PROVIDER_ERROR', { detail: 'invalid JSON' }); } }
  const block = json?.promptFeedback?.blockReason;
  if (block) throw new GeminiError('SAFETY', { detail: String(block) });
  const cand = json?.candidates?.[0];
  for (const part of cand?.content?.parts || []) {
    const inl = part.inlineData || part.inline_data;
    if (inl?.data && /^image\//.test(inl.mimeType || inl.mime_type || 'image/png')) {
      return { mimeType: inl.mimeType || inl.mime_type || 'image/png', data: String(inl.data).replace(/\s+/g, '') };
    }
  }
  const reason = String(cand?.finishReason || '');
  if (SAFETY_REASONS.has(reason)) throw new GeminiError('SAFETY', { detail: reason });
  throw new GeminiError('NO_IMAGE', { detail: reason || 'no image in response' });
}

export const GEMINI_ERRORS_AR = {
  INVALID_KEY: 'مفتاح Gemini غير صالح أو غير مسموح (401/403). تحقّق من المفتاح في الإعدادات ⚙️.',
  QUOTA: 'نفدت حصة Gemini أو أن الحساب بلا فوترة (429). نماذج الصور تتطلب تفعيل الفوترة في Google AI Studio.',
  BILLING: 'مشروع Google لهذا المفتاح غير مفعّل الفوترة. فعّلها في Google AI Studio ثم أعد المحاولة.',
  RATE_LIMIT: 'طلبات كثيرة في وقت قصير على Gemini (429). انتظر دقيقة ثم أعد المحاولة.',
  REGION: 'خدمة Gemini غير متاحة من موقعك الحالي.',
  SAFETY: 'رفض Gemini هذه الصورة لأسباب السلامة. جرّب صورة غرفة أخرى (بدون أشخاص).',
  NO_IMAGE: 'لم يُرجع Gemini أي صورة هذه المرة. أعد المحاولة.',
  MODEL_NOT_FOUND: 'نموذج الصور غير متاح لهذا المفتاح.',
  BAD_REQUEST: 'رفض Gemini الطلب (صورة كبيرة أو غير صالحة).',
  PROVIDER_ERROR: 'خادم Gemini مشغول أو حدث خطأ. حاول لاحقاً.',
  NETWORK: 'تعذّر الاتصال بـ Gemini. تحقّق من الإنترنت.',
  CORS: 'المتصفح منع الاتصال المباشر بـ Gemini أو لا يوجد إنترنت. الوضع المباشر مضمون داخل تطبيق Android.',
  TIMEOUT: 'استغرق Gemini وقتاً أطول من المسموح.',
  MISSING_KEY: 'لم يُحفظ مفتاح Gemini بعد (الإعدادات ⚙️).',
  INVALID_IMAGE: 'تعذّر تجهيز صور الطلب للذكاء الاصطناعي.',
};
export const geminiErrorAr = (e) => GEMINI_ERRORS_AR[e?.code || e?.message] || GEMINI_ERRORS_AR.PROVIDER_ERROR;

// ---------- transports ----------
/** Capacitor native HTTP when running inside the APK, else null. */
export function nativeHttp(win = typeof window !== 'undefined' ? window : undefined) {
  const cap = win?.Capacitor;
  if (!cap || typeof cap.nativePromise !== 'function') return null;
  const isNative = typeof cap.isNativePlatform === 'function' ? cap.isNativePlatform() : (cap.getPlatform?.() !== 'web');
  if (!isNative) return null;
  return (options) => cap.nativePromise('CapacitorHttp', 'request', options);
}

const netCode = (e) => (/timeout|timed out/i.test(String(e?.message || e)) ? 'TIMEOUT' : 'NETWORK');

async function sendNative(native, req, timeoutMs) {
  let res;
  try {
    res = await native({ url: req.url, method: req.method, headers: req.headers, data: req.body, responseType: 'json', connectTimeout: 20000, readTimeout: timeoutMs });
  } catch (e) { throw new GeminiError(netCode(e), { detail: String(e?.message || e).slice(0, 200) }); }
  return { status: res.status, data: res.data };
}

async function sendFetch(fetchImpl, req, timeoutMs, { browser }) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctl && timeoutMs ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body ? JSON.stringify(req.body) : undefined, signal: ctl?.signal });
    const txt = await res.text().catch(() => '');
    return { status: res.status, data: txt };
  } catch (e) {
    if (e?.name === 'AbortError') throw new GeminiError('TIMEOUT');
    throw new GeminiError(browser ? 'CORS' : 'NETWORK', { detail: String(e?.message || e).slice(0, 200) });
  } finally { if (t) clearTimeout(t); }
}

const transport = (native, fetchImpl) => {
  if (native) return (req, ms) => sendNative(native, req, ms);
  if (fetchImpl) return (req, ms) => sendFetch(fetchImpl, req, ms, { browser: typeof window !== 'undefined' });
  return null;
};

/**
 * Max-realism edit. Returns the raw AI image as a data URL (apply the room lock afterwards).
 * Tries DEFAULT_GEMINI_MODEL, then FALLBACK_GEMINI_MODELS when the model is unknown (404).
 */
export async function stageMaxRealism({ apiKey, guideDataUrl, referenceDataUrl, item, canvas, model = DEFAULT_GEMINI_MODEL,
  native = nativeHttp(), fetchImpl = typeof fetch !== 'undefined' ? fetch : null, timeoutMs = 150000 }) {
  const send = transport(native, fetchImpl);
  if (!send) throw new GeminiError('NETWORK');
  let guide, reference;
  try { guide = splitDataUrl(guideDataUrl); reference = splitDataUrl(referenceDataUrl); } catch { throw new GeminiError('INVALID_IMAGE'); }
  const models = [model, ...FALLBACK_GEMINI_MODELS.filter((m) => m !== model)];
  let last;
  for (const m of models) {
    let req;
    try { req = buildGeminiRequest({ apiKey, guide, reference, item, canvas, model: m }); } catch (e) { throw new GeminiError(e.message); }
    const { status, data } = await send(req, timeoutMs);
    if (status >= 200 && status < 300) {
      const img = parseGeminiResponse(data);
      return { dataUrl: `data:${img.mimeType};base64,${img.data}`, model: m };
    }
    last = new GeminiError(classifyGeminiError(status, data), { status, detail: errInfo(data).message });
    if (last.code !== 'MODEL_NOT_FOUND') throw last;
  }
  throw last;
}

/**
 * Generic image edit with prebuilt content parts (used by «إفراغ الغرفة», erase-ai.js).
 * parts: [{text}|{inlineData:{mimeType,data}}]. Same model fallback as stageMaxRealism. → { dataUrl, model }
 */
export async function geminiImageEdit({ apiKey, parts, canvas, model = DEFAULT_GEMINI_MODEL, imageSize = DEFAULT_IMAGE_SIZE,
  native = nativeHttp(), fetchImpl = typeof fetch !== 'undefined' ? fetch : null, timeoutMs = 150000 }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new GeminiError('MISSING_KEY');
  const send = transport(native, fetchImpl);
  if (!send) throw new GeminiError('NETWORK');
  const models = [model, ...FALLBACK_GEMINI_MODELS.filter((m) => m !== model)];
  let last;
  for (const m of models) {
    const req = {
      url: `${GEMINI_API_BASE}/models/${encodeURIComponent(m)}:generateContent`, method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: nearestAspectRatio(canvas?.width, canvas?.height), imageSize } } },
    };
    const { status, data } = await send(req, timeoutMs);
    if (status >= 200 && status < 300) { const img = parseGeminiResponse(data); return { dataUrl: `data:${img.mimeType};base64,${img.data}`, model: m }; }
    last = new GeminiError(classifyGeminiError(status, data), { status, detail: errInfo(data).message });
    if (last.code !== 'MODEL_NOT_FOUND') throw last;
  }
  throw last;
}

/** Checks a key without generating an image: GET /models/{model}. → { ok, model } or throws GeminiError. */
export async function testGeminiKey({ apiKey, model = DEFAULT_GEMINI_MODEL, native = nativeHttp(), fetchImpl = typeof fetch !== 'undefined' ? fetch : null, timeoutMs = 20000 }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new GeminiError('MISSING_KEY');
  const send = transport(native, fetchImpl);
  if (!send) throw new GeminiError('NETWORK');
  const req = { url: `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}`, method: 'GET', headers: { 'x-goog-api-key': key, Accept: 'application/json' } };
  const { status, data } = await send(req, timeoutMs);
  if (status >= 200 && status < 300) return { ok: true, model };
  const code = classifyGeminiError(status, data);
  if (code === 'MODEL_NOT_FOUND') return { ok: true, model, modelMissing: true }; // key accepted, model id unknown
  throw new GeminiError(code, { status, detail: errInfo(data).message });
}
