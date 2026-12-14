// Thin client for the backend. The frontend never sees API keys.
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
let demoMode = false;
const demoQuota = () => {
  const used = Math.min(DEMO_LIMIT, Number(localStorage.getItem(DEMO_QUOTA_KEY) || 0));
  return { limit: DEMO_LIMIT, used, remaining: DEMO_LIMIT - used };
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
  stage: async (payload) => {
    const q = demoQuota();
    if (q.remaining <= 0) { const e = new Error('QUOTA_EXCEEDED'); e.status = 402; e.body = { quota: q }; throw e; }
    await new Promise((r) => setTimeout(r, 600));
    localStorage.setItem(DEMO_QUOTA_KEY, String(q.used + 1));
    return { mode: 'mock', provider: 'mock', resultDataUrl: payload.compositeImage, quota: demoQuota(), disclaimer: DEMO_DISCLAIMER };
  },
};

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
    demoMode = !(res.ok && body && body.ok);
  } catch { demoMode = true; }
}
const ready = detectBackend();
const route = (name) => async (...args) => { await ready; return (demoMode ? demo : server)[name](...args); };

export const isDemo = async () => { await ready; return demoMode; };
export const api = {
  config: route('config'), catalog: route('catalog'), quota: route('quota'),
  resetQuota: route('resetQuota'), stage: route('stage'),
};
