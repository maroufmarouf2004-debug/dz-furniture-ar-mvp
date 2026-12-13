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

async function call(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': clientId(), ...(opts.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(body.error || `HTTP ${res.status}`); e.status = res.status; e.body = body; throw e; }
  return body;
}

export const api = {
  config: () => call('/api/config'),
  catalog: () => call('/api/catalog'),
  quota: () => call('/api/quota'),
  resetQuota: () => call('/api/quota/reset', { method: 'POST' }),
  // payload: { furnitureId, compositeImage, roomImage, spriteImage, placement, canvas }
  stage: (payload) => call('/api/stage', { method: 'POST', body: JSON.stringify(payload) }),
};
