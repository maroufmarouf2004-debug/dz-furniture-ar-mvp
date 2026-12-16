// Photoroom Image Editing API v2 — one request builder shared by the Node server
// (server/services/providers/photoroom.js) and the app's "direct" mode (user's own key, stored on
// the phone only). No DOM access at import time, so Node tests can load it too.
//
// Request (identical in both places):
//   POST https://image-api.photoroom.com/v2/edit   (multipart/form-data)
//   headers: x-api-key, pr-ai-shadows-model-version: 2026-04-15, Accept
//   imageFile                 = transparent furniture sprite (PNG), drawn at its true scale
//   keepExistingAlphaChannel  = auto  (use the sprite's own cut-out edges, no re-segmentation)
//   background.imageFile      = room photo (JPEG) — the user's real room, kept unchanged
//   outputSize                = room size "WxH"; padding = 0
//   marginLeft/Right/Top/Bottom = where the user dragged the piece (px), verticalAlignment = bottom
//   shadow.mode               = ai.auto-with-overrides (new AI Shadows model) with
//     shadow.subjectPoseOverride=upright  (furniture stands on the floor, not a flat-lay)
//     shadow.intensityOverride=0.85, shadow.softnessOverride=0.4, shadow.spreadOverride=short
//     → a dark, short contact shadow that grounds the piece; the direction is left to the model.
// Chosen by an A/B test on real Algerian shop photos (Dec 2026): AI Relight (lighting.mode) was
// rejected because it shifts fabric/wood colours (the product must stay true to the catalogue);
// AI backgrounds guided by the room and Edit-with-AI re-render the room or the product.
// Fallback: if the new shadow model is refused (400/422/5xx), the same request is retried once with
// the legacy model (no model header, shadow.mode=ai.soft, no overrides).
// Response: the staged image (PNG bytes).
//
// In the Android APK the request goes through Capacitor's native HTTP (no CORS):
// CapacitorHttp.request with dataType "formData" (base64 file parts) and responseType "blob"
// (the PNG comes back base64). The patched window.fetch can send multipart, but it reads binary
// responses as text (Capacitor 6.2 default responseType), which corrupts the PNG — so it is not used here.

export const PHOTOROOM_EDIT_URL = 'https://image-api.photoroom.com/v2/edit';
export const PHOTOROOM_ACCOUNT_URL = 'https://image-api.photoroom.com/v2/account';
export const SHADOW_MODEL_VERSION = '2026-04-15';
export const DEFAULT_SHADOW_MODE = 'ai.auto-with-overrides';
export const LEGACY_SHADOW_MODE = 'ai.soft';
/** Shadow look for furniture standing on a floor (new 2026-04-15 model only). */
export const SHADOW_OVERRIDES = Object.freeze({
  'shadow.subjectPoseOverride': 'upright',
  'shadow.intensityOverride': '0.85',
  'shadow.softnessOverride': '0.4',
  'shadow.spreadOverride': 'short',
});
const LEGACY_MODES = new Set(['ai.soft', 'ai.hard', 'ai.floating']);
export const isLegacyShadowMode = (mode) => LEGACY_MODES.has(String(mode || ''));

export const isSandboxKey = (key) => /^sandbox_/i.test(String(key || '').trim());

/** server reachable → server; else user's Photoroom key → direct; else in-app demo composite. */
export function selectMode({ serverOk = false, photoroomKey = '' } = {}) {
  if (serverOk) return 'server';
  if (String(photoroomKey || '').trim()) return 'direct';
  return 'demo';
}

export function marginsFor(placement, canvas) {
  const W = Math.round(canvas.width), H = Math.round(canvas.height);
  const x = Math.max(0, Math.round(placement.x));
  const y = Math.max(0, Math.round(placement.y));
  const r = Math.min(W, Math.round(placement.x + placement.w));
  const b = Math.min(H, Math.round(placement.y + placement.h));
  if (r - x < 10 || b - y < 10) throw new Error('INVALID_PLACEMENT');
  return { W, H, left: x, top: y, right: W - r, bottom: H - b };
}

// ---------- bytes helpers (atob/btoa exist in browsers and Node >= 16) ----------
export function dataUrlToBytes(dataUrl) {
  const m = /^data:(image\/[a-zA-Z+.-]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('INVALID_IMAGE');
  return { mime: m[1], bytes: base64ToBytes(m[2]) };
}
export function base64ToBytes(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function bytesToBase64(bytes) {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}

// ---------- the request (transport-neutral) ----------
/**
 * @param {{mime:string,bytes:Uint8Array}} p.room    room photo
 * @param {{mime:string,bytes:Uint8Array}} p.sprite  transparent furniture image
 * @returns {{url:string, method:'POST', headers:object, parts:Array}}
 *   parts: {name, value} for text fields, {name, bytes, contentType, fileName} for files
 */
export function buildPhotoroomRequest({ apiKey, room, sprite, placement, canvas, shadowMode = DEFAULT_SHADOW_MODE, legacy = false }) {
  if (!apiKey) throw new Error('MISSING_KEY');
  if (!room?.bytes?.length || !sprite?.bytes?.length || !placement || !canvas) throw new Error('INVALID_IMAGE');
  const m = marginsFor(placement, canvas);
  const mode = legacy ? (isLegacyShadowMode(shadowMode) ? shadowMode : LEGACY_SHADOW_MODE) : (shadowMode || DEFAULT_SHADOW_MODE);
  const useNewModel = !isLegacyShadowMode(mode);
  const parts = [
    { name: 'imageFile', bytes: sprite.bytes, contentType: sprite.mime, fileName: 'furniture.png' },
    { name: 'keepExistingAlphaChannel', value: 'auto' },
    { name: 'background.imageFile', bytes: room.bytes, contentType: room.mime, fileName: 'room.jpg' },
    { name: 'outputSize', value: `${m.W}x${m.H}` },
    { name: 'padding', value: '0' },
    { name: 'marginLeft', value: `${m.left}px` },
    { name: 'marginRight', value: `${m.right}px` },
    { name: 'marginTop', value: `${m.top}px` },
    { name: 'marginBottom', value: `${m.bottom}px` },
    { name: 'verticalAlignment', value: 'bottom' },
    { name: 'shadow.mode', value: mode },
  ];
  if (mode === 'ai.auto-with-overrides') {
    for (const [name, value] of Object.entries(SHADOW_OVERRIDES)) parts.push({ name, value });
  }
  const headers = { 'x-api-key': apiKey, Accept: 'image/png, application/json' };
  if (useNewModel) headers['pr-ai-shadows-model-version'] = SHADOW_MODEL_VERSION;
  return { url: PHOTOROOM_EDIT_URL, method: 'POST', headers, parts, legacy: !useNewModel };
}

/** True when a refused new-model request should be retried once with the legacy shadow model. */
export function shouldRetryLegacy(req, status) {
  return !!req && !req.legacy && (status === 400 || status === 422 || status >= 500);
}

/** Web/Node FormData (fetch sets the multipart boundary itself). */
export function toFormData(parts) {
  const form = new FormData();
  for (const p of parts) {
    if (p.bytes) form.append(p.name, new Blob([p.bytes], { type: p.contentType }), p.fileName);
    else form.append(p.name, p.value);
  }
  return form;
}

/** Capacitor 6 native HTTP form entries (CapacitorHttpUrlConnection.writeFormDataRequestBody). */
export function toCapacitorFormData(parts) {
  return parts.map((p) => (p.bytes
    ? { key: p.name, value: bytesToBase64(p.bytes), type: 'base64File', contentType: p.contentType, fileName: p.fileName }
    : { key: p.name, value: String(p.value), type: 'string' }));
}

// ---------- errors ----------
export class PhotoroomError extends Error {
  constructor(code, { status = 0, detail = '' } = {}) {
    super(code); this.code = code; this.status = status; this.detail = detail;
  }
}
export function classifyPhotoroomStatus(status) {
  if (status === 401 || status === 403) return 'INVALID_KEY';
  if (status === 402) return 'NO_CREDITS';
  if (status === 429) return 'RATE_LIMIT';
  if (status === 400 || status === 413 || status === 422) return 'BAD_REQUEST';
  return 'PROVIDER_ERROR';
}
export const PHOTOROOM_ERRORS_AR = {
  INVALID_KEY: 'مفتاح Photoroom غير صالح أو غير مسموح (401/403) — أو أن رصيده صفر. تحقّق من المفتاح في الإعدادات ⚙️.',
  NO_CREDITS: 'انتهى رصيد حساب Photoroom (402). اشحن الرصيد من لوحة Photoroom ثم أعد المحاولة.',
  RATE_LIMIT: 'تم تجاوز حدّ الطلبات في Photoroom (429). انتظر قليلاً ثم أعد المحاولة.',
  BAD_REQUEST: 'رفض Photoroom الصورة (طلب غير صالح). جرّب صورة غرفة أخرى أو حرّك القطعة.',
  PROVIDER_ERROR: 'خطأ من خادم Photoroom. حاول لاحقاً.',
  NETWORK: 'تعذّر الاتصال بـ Photoroom. تحقّق من الإنترنت.',
  CORS: 'المتصفح منع الاتصال المباشر بـ Photoroom (CORS) أو لا يوجد إنترنت. الوضع المباشر مضمون داخل تطبيق Android فقط.',
  TIMEOUT: 'انتهت مهلة الاتصال بـ Photoroom.',
  MISSING_KEY: 'لم يُحفظ مفتاح Photoroom بعد.',
  INVALID_IMAGE: 'الصورة أو موضع القطعة غير صالح للدمج بالذكاء الاصطناعي.',
  INVALID_PLACEMENT: 'القطعة صغيرة جداً أو خارج الصورة — كبّرها أو حرّكها داخل الغرفة.',
};
export const photoroomErrorAr = (e) => PHOTOROOM_ERRORS_AR[e?.code || e?.message] || PHOTOROOM_ERRORS_AR.PROVIDER_ERROR;

const detailOf = (data) => {
  if (!data) return '';
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return data.slice(0, 200); } }
  return String(data?.error?.message || data?.detail || data?.message || '').slice(0, 200);
};

// ---------- transports ----------
/** Capacitor native HTTP when running inside the APK, else null. */
export function nativeHttp(win = typeof window !== 'undefined' ? window : undefined) {
  const cap = win?.Capacitor;
  if (!cap || typeof cap.nativePromise !== 'function') return null;
  const isNative = typeof cap.isNativePlatform === 'function' ? cap.isNativePlatform() : (cap.getPlatform?.() !== 'web');
  if (!isNative) return null;
  return (options) => cap.nativePromise('CapacitorHttp', 'request', options);
}

const randomBoundary = () => '----DariAR' + Math.random().toString(36).slice(2) + Date.now().toString(36);

async function sendNative(native, req, timeoutMs) {
  const boundary = randomBoundary();
  let res;
  try {
    res = await native({
      url: req.url,
      method: req.method,
      headers: { ...req.headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      data: toCapacitorFormData(req.parts),
      dataType: 'formData',
      responseType: 'blob', // 2xx body → base64 string
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
  } catch (e) {
    throw new PhotoroomError(/timeout/i.test(String(e?.message)) ? 'TIMEOUT' : 'NETWORK', { detail: String(e?.message || e).slice(0, 200) });
  }
  if (res.status < 200 || res.status >= 300) throw new PhotoroomError(classifyPhotoroomStatus(res.status), { status: res.status, detail: detailOf(res.data) });
  if (typeof res.data !== 'string' || !res.data) throw new PhotoroomError('PROVIDER_ERROR', { status: res.status, detail: 'empty response' });
  const ct = String(res.headers?.['Content-Type'] || res.headers?.['content-type'] || 'image/png').split(';')[0];
  return `data:${ct.startsWith('image/') ? ct : 'image/png'};base64,${res.data.replace(/\s+/g, '')}`;
}

async function sendFetch(fetchImpl, req, timeoutMs, { browser }) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctl && timeoutMs ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetchImpl(req.url, { method: req.method, headers: req.headers, body: toFormData(req.parts), signal: ctl?.signal });
  } catch (e) {
    if (e?.name === 'AbortError') throw new PhotoroomError('TIMEOUT');
    throw new PhotoroomError(browser ? 'CORS' : 'NETWORK', { detail: String(e?.message || e).slice(0, 200) });
  } finally { if (t) clearTimeout(t); }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new PhotoroomError(classifyPhotoroomStatus(res.status), { status: res.status, detail: detailOf(txt) });
  }
  const ct = (res.headers?.get?.('content-type') || 'image/png').split(';')[0];
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) throw new PhotoroomError('PROVIDER_ERROR', { status: res.status, detail: 'empty response' });
  return `data:${ct.startsWith('image/') ? ct : 'image/png'};base64,${bytesToBase64(bytes)}`;
}

/**
 * Sends any built Photoroom request (parts) and returns the image as a data URL; throws PhotoroomError.
 * Used by Edit with AI («واقعية قصوى», public/js/editai.js) with the same transports as staging.
 */
export async function sendPhotoroomRequest(req, { native = nativeHttp(), fetchImpl = typeof fetch !== 'undefined' ? fetch : null, timeoutMs = 90000 } = {}) {
  if (native) return sendNative(native, req, timeoutMs);
  if (!fetchImpl) throw new PhotoroomError('NETWORK');
  return sendFetch(fetchImpl, req, timeoutMs, { browser: typeof window !== 'undefined' });
}

/**
 * Direct staging with the user's own key. Returns a data URL of the staged image.
 * native: Capacitor native HTTP function (APK) or null → fetch (browser; may hit CORS).
 */
export async function stageDirect({ apiKey, roomDataUrl, spriteDataUrl, placement, canvas, shadowMode,
  native = nativeHttp(), fetchImpl = typeof fetch !== 'undefined' ? fetch : null, timeoutMs = 90000 }) {
  const build = (legacy) => {
    try {
      return buildPhotoroomRequest({ apiKey: String(apiKey || '').trim(), room: dataUrlToBytes(roomDataUrl), sprite: dataUrlToBytes(spriteDataUrl), placement, canvas, shadowMode, legacy });
    } catch (e) { throw new PhotoroomError(e.message); }
  };
  if (!native && !fetchImpl) throw new PhotoroomError('NETWORK');
  const send = (req) => (native ? sendNative(native, req, timeoutMs) : sendFetch(fetchImpl, req, timeoutMs, { browser: typeof window !== 'undefined' }));
  const req = build(false);
  try {
    return await send(req);
  } catch (e) {
    if (!(e instanceof PhotoroomError) || !shouldRetryLegacy(req, e.status)) throw e;
    return send(build(true)); // new AI Shadows model refused → legacy ai.soft once
  }
}

/**
 * Checks a key with GET /v2/account (no image credit used).
 * → { ok:true, available?, subscription?, plan?, sandbox } or throws PhotoroomError.
 */
export async function testKey({ apiKey, native = nativeHttp(), fetchImpl = typeof fetch !== 'undefined' ? fetch : null, timeoutMs = 20000 }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new PhotoroomError('MISSING_KEY');
  const headers = { 'x-api-key': key, Accept: 'application/json' };
  let status, data;
  if (native) {
    try {
      const r = await native({ url: PHOTOROOM_ACCOUNT_URL, method: 'GET', headers, responseType: 'json', connectTimeout: timeoutMs, readTimeout: timeoutMs });
      status = r.status; data = r.data;
    } catch (e) { throw new PhotoroomError('NETWORK', { detail: String(e?.message || e).slice(0, 200) }); }
  } else {
    try {
      const r = await fetchImpl(PHOTOROOM_ACCOUNT_URL, { headers });
      status = r.status; data = await r.text();
    } catch (e) { throw new PhotoroomError(typeof window !== 'undefined' ? 'CORS' : 'NETWORK', { detail: String(e?.message || e).slice(0, 200) }); }
  }
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch { /* keep text */ } }
  const sandbox = isSandboxKey(key);
  if (status >= 200 && status < 300) {
    const pool = data?.images || data?.credits || {};
    return { ok: true, sandbox, available: pool.available, subscription: pool.subscription, plan: data?.plan };
  }
  // Sandbox keys may answer 400 on the account endpoint while still working for /v2/edit.
  if (status === 400 && sandbox) return { ok: true, sandbox, unverified: true };
  throw new PhotoroomError(classifyPhotoroomStatus(status), { status, detail: detailOf(data) });
}
