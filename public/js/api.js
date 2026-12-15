// Client for the three staging modes, in priority order:
//   1. server  — a Node backend (same origin or configured in settings) that holds its own AI keys;
//   2. direct  — no backend, but the user saved HIS OWN Photoroom key in settings (kept in this
//                device's localStorage only, never bundled in the app); the app calls Photoroom itself;
//   3. demo    — approximate in-app composite (no AI).
// Direct and demo share the local 5-preview quota. If a direct call fails, the demo composite is
// shown instead with an Arabic notice, and no preview is consumed.
import { selectMode, stageDirect, testKey, isSandboxKey, photoroomErrorAr } from './photoroom.js';
import { stageMaxRealism, testGeminiKey, geminiErrorAr, GeminiError } from './gemini.js';
import { applyRoomLock } from './roomlock.js';

const CLIENT_KEY = 'dari-ar-client-id';
export function clientId() {
  let id = localStorage.getItem(CLIENT_KEY);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^a-zA-Z0-9-]/g, '');
    localStorage.setItem(CLIENT_KEY, id);
  }
  return id;
}

// Static demo mode: when the page is hosted without the Node backend (e.g. a static host),
// the API falls back to the bundled catalog and an in-browser mock (no AI, no keys).
const DEMO_LIMIT = 5;
const DEMO_QUOTA_KEY = 'dari-ar-demo-used';
const DEMO_DISCLAIMER = 'المعاينة تقريبية لأغراض التصور فقط. المرجع النهائي هو المقاسات الفعلية للقطعة وللغرفة.';
let serverOk = false;
let serverMaxRealism = false; // server has its own Gemini key (/api/health → maxRealism)
const demoQuota = () => {
  const used = Math.min(DEMO_LIMIT, Number(localStorage.getItem(DEMO_QUOTA_KEY) || 0));
  return { limit: DEMO_LIMIT, used, remaining: DEMO_LIMIT - used };
};
const demoStage = async (payload, { consume = true } = {}) => {
  const q = demoQuota();
  if (q.remaining <= 0) { const e = new Error('QUOTA_EXCEEDED'); e.status = 402; e.body = { quota: q }; throw e; }
  await new Promise((r) => setTimeout(r, 600));
  if (consume) localStorage.setItem(DEMO_QUOTA_KEY, String(q.used + 1));
  return { mode: 'mock', provider: 'mock', resultDataUrl: payload.compositeImage, quota: demoQuota(), disclaimer: DEMO_DISCLAIMER };
};
const demo = {
  config: async () => ({ mockMode: true, freePreviews: DEMO_LIMIT, aiProvider: 'mock', staticDemo: true }),
  // APK / build dir bundles the catalog next to index.html (data/catalog.json);
  // the raw.githack demo serves public/, so the repo copy is one level up.
  catalog: async () => {
    let lastErr;
    for (const url of ['data/catalog.json', '../data/catalog.json']) {
      try {
        const res = await fetch(url);
        if (res.ok) { const body = await res.json(); if (body && Array.isArray(body.items)) return body; }
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('CATALOG_UNAVAILABLE');
  },
  quota: async () => demoQuota(),
  resetQuota: async () => { localStorage.removeItem(DEMO_QUOTA_KEY); return demoQuota(); },
  stage: (payload) => demoStage(payload),
};

// ---------------- user's own Photoroom key (this device only) ----------------
const PR_KEY = 'dari-ar-photoroom-key';
export function getPhotoroomKey() { try { return localStorage.getItem(PR_KEY) || ''; } catch { return ''; } }
export function setPhotoroomKey(key) {
  const k = String(key || '').trim();
  if (k) localStorage.setItem(PR_KEY, k); else localStorage.removeItem(PR_KEY);
  return k;
}
export const clearPhotoroomKey = () => setPhotoroomKey('');
export const photoroomKeyIsSandbox = () => isSandboxKey(getPhotoroomKey());
export const testPhotoroomKey = (key) => testKey({ apiKey: key ?? getPhotoroomKey() });
export { photoroomErrorAr, isSandboxKey };

const direct = {
  config: async () => ({ mockMode: false, freePreviews: DEMO_LIMIT, aiProvider: 'photoroom', direct: true, localQuota: true, sandbox: photoroomKeyIsSandbox() }),
  catalog: demo.catalog,
  quota: demo.quota,
  resetQuota: demo.resetQuota,
  stage: async (payload) => {
    const q = demoQuota();
    if (q.remaining <= 0) { const e = new Error('QUOTA_EXCEEDED'); e.status = 402; e.body = { quota: q }; throw e; }
    const key = getPhotoroomKey();
    const sandbox = isSandboxKey(key);
    try {
      if (!payload.spriteImage || !payload.placement || !payload.canvas) { const e = new Error('INVALID_IMAGE'); e.code = 'INVALID_IMAGE'; throw e; }
      const resultDataUrl = await stageDirect({
        apiKey: key, roomDataUrl: payload.roomImage, spriteDataUrl: payload.spriteImage,
        placement: payload.placement, canvas: payload.canvas,
      });
      localStorage.setItem(DEMO_QUOTA_KEY, String(q.used + 1));
      return { mode: 'live', provider: 'photoroom', direct: true, sandbox, resultDataUrl, quota: demoQuota(), disclaimer: DEMO_DISCLAIMER };
    } catch (e) {
      // Fall back to the approximate in-app composite; a failed AI call does not use a preview.
      console.warn('[photoroom direct]', e.code || e.message, e.status || '');
      const res = await demoStage(payload, { consume: false });
      return { ...res, fallback: true, errorCode: e.code || e.message, notice: photoroomErrorAr(e) };
    }
  },
};

// ---------------- «واقعية قصوى»: user's own Gemini key (this device only) ----------------
const GM_KEY = 'dari-ar-gemini-key';
export function getGeminiKey() { try { return localStorage.getItem(GM_KEY) || ''; } catch { return ''; } }
export function setGeminiKey(key) {
  const k = String(key || '').trim();
  if (k) localStorage.setItem(GM_KEY, k); else localStorage.removeItem(GM_KEY);
  return k;
}
export const clearGeminiKey = () => setGeminiKey('');
export const testGeminiKeyNow = (key) => testGeminiKey({ apiKey: key ?? getGeminiKey() });
export { geminiErrorAr };

/** Shop photo of the product (full photo, else cutout) as a JPEG data URL, long side ≤ 1024 px. */
async function productReference(item) {
  const src = item?.image || item?.cutout;
  if (!src) throw new GeminiError('INVALID_IMAGE');
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new GeminiError('INVALID_IMAGE')); i.src = src; });
  const s = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
  const x = c.getContext('2d'); x.fillStyle = '#ffffff'; x.fillRect(0, 0, c.width, c.height); // cutouts: white, not black
  x.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.9);
}

/**
 * Opt-in max-realism pass, run AFTER the standard staging result is ready (it stays the fallback).
 * Guide = the standard result when it is a clean Photoroom image (no sandbox watermark), else the
 * in-app canvas composite; both carry the user's position and true scale.
 * Uses the server's Gemini key when the server offers it, else the user's own key on this phone.
 * → { resultDataUrl, model, via } — throws GeminiError (caller keeps the standard result).
 */
export async function enhanceMaxRealism({ shot, standard, item }) {
  await ready;
  const cleanPhotoroom = standard && standard.mode === 'live' && standard.provider === 'photoroom' && !standard.sandbox && !standard.fallback;
  const guideDataUrl = cleanPhotoroom ? standard.resultDataUrl : shot.compositeImage;
  let aiDataUrl, model, via;
  if (currentMode() === 'server' && serverMaxRealism) {
    let body;
    try {
      body = await call('api/stage/max-realism', { method: 'POST', body: JSON.stringify({ furnitureId: item.id, guideImage: guideDataUrl, canvas: shot.canvas }) });
    } catch (e) { throw new GeminiError(e.body?.code || 'PROVIDER_ERROR', { status: e.status || 0, detail: e.message }); }
    aiDataUrl = body.aiImage; model = body.model; via = 'server';
  } else {
    const apiKey = getGeminiKey();
    if (!apiKey) throw new GeminiError('MISSING_KEY');
    const referenceDataUrl = await productReference(item);
    ({ dataUrl: aiDataUrl, model } = await stageMaxRealism({ apiKey, guideDataUrl, referenceDataUrl, item, canvas: shot.canvas }));
    via = 'direct';
  }
  if (!shot.placement) return { resultDataUrl: aiDataUrl, model, via, roomLocked: false };
  const locked = await applyRoomLock({ roomDataUrl: shot.roomImage, aiDataUrl, placement: shot.placement, canvas: shot.canvas });
  return { resultDataUrl: locked.dataUrl, model, via, roomLocked: true, aiArea: locked.aiArea };
}

// Optional remote backend (e.g. for the Android app): set once with ?api=https://my-server.example
// or from the in-app settings. Empty = same origin as the page.
const BASE_KEY = 'dari-ar-api-base';
const normBase = (u) => (u ? String(u).trim().replace(/\/+$/, '') + '/' : '');
export function getApiBase() {
  try {
    const q = new URLSearchParams(location.search).get('api');
    if (q !== null) setApiBase(q);
  } catch { /* ignore */ }
  return localStorage.getItem(BASE_KEY) || '';
}
export function setApiBase(url) {
  const b = normBase(url);
  if (b) localStorage.setItem(BASE_KEY, b); else localStorage.removeItem(BASE_KEY);
  return b;
}
const BASE = getApiBase();

async function call(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': clientId(), ...(opts.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(body.error || `HTTP ${res.status}`); e.status = res.status; e.body = body; throw e; }
  return body;
}

const server = {
  config: () => call('api/config'),
  catalog: () => call('api/catalog'),
  quota: () => call('api/quota'),
  resetQuota: () => call('api/quota/reset', { method: 'POST' }),
  // payload: { furnitureId, compositeImage, roomImage, spriteImage, placement, canvas }
  stage: (payload) => call('api/stage', { method: 'POST', body: JSON.stringify(payload) }),
};

// Probe the backend once; switch to the static demo if it is not there.
async function detectBackend() {
  try {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl && setTimeout(() => ctl.abort(), 5000);
    const res = await fetch(BASE + 'api/health', { headers: { 'X-Client-Id': clientId() }, signal: ctl?.signal });
    if (t) clearTimeout(t);
    const body = await res.json();
    serverOk = !!(res.ok && body && body.ok);
    serverMaxRealism = !!(serverOk && body.maxRealism);
  } catch { serverOk = false; }
}
const ready = detectBackend();
export const currentMode = () => selectMode({ serverOk, photoroomKey: getPhotoroomKey() });
const IMPL = { server, direct, demo };
const route = (name) => async (...args) => { await ready; return IMPL[currentMode()][name](...args); };

export const getMode = async () => { await ready; return currentMode(); };
export const isDemo = async () => (await getMode()) === 'demo';
export const api = {
  config: route('config'), catalog: route('catalog'), quota: route('quota'),
  resetQuota: route('resetQuota'), stage: route('stage'),
};
