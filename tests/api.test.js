// Run with: npm test   (Node >= 18, no dependencies)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const { createServer } = require('../server/index');
const { QuotaService } = require('../server/services/quota');

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function withServer(fn) {
  const config = { port: 0, mockMode: true, freePreviews: 2, aiProvider: 'openai', openaiApiKey: 'sk-secret-test', maxUploadMb: 8 };
  const quota = new QuotaService({ limit: 2, file: path.join(os.tmpdir(), `quota-${Date.now()}-${Math.random()}.json`) });
  const srv = createServer(config, quota).listen(0);
  await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try { await fn(base); } finally { srv.close(); }
}
const H = { 'Content-Type': 'application/json', 'X-Client-Id': 'test-client' };

test('catalog has 6-8 items with required fields', () => withServer(async (b) => {
  const c = await (await fetch(`${b}/api/catalog`)).json();
  assert.ok(c.items.length >= 6 && c.items.length <= 8);
  for (const i of c.items) {
    for (const k of ['name', 'category', 'dimensionsCm', 'priceDzd', 'shop', 'wilaya', 'paymentMethods', 'delivery']) assert.ok(i[k], `${i.id} missing ${k}`);
  }
}));

test('config never leaks API key', () => withServer(async (b) => {
  const txt = await (await fetch(`${b}/api/config`)).text();
  assert.ok(!txt.includes('sk-secret-test'));
  assert.equal(JSON.parse(txt).mockMode, true);
}));

test('mock staging consumes quota and stops at limit', () => withServer(async (b) => {
  const body = JSON.stringify({ furnitureId: 'sofa-andalous-3p', compositeImage: PNG_1PX });
  const r1 = await (await fetch(`${b}/api/stage`, { method: 'POST', headers: H, body })).json();
  assert.equal(r1.mode, 'mock'); assert.equal(r1.quota.remaining, 1); assert.ok(r1.disclaimer);
  await fetch(`${b}/api/stage`, { method: 'POST', headers: H, body });
  const r3 = await fetch(`${b}/api/stage`, { method: 'POST', headers: H, body });
  assert.equal(r3.status, 402);
  const reset = await (await fetch(`${b}/api/quota/reset`, { method: 'POST', headers: H })).json();
  assert.equal(reset.remaining, 2);
}));

test('invalid image is rejected and refunded', () => withServer(async (b) => {
  const r = await fetch(`${b}/api/stage`, { method: 'POST', headers: H, body: JSON.stringify({ furnitureId: 'meuble-tv', compositeImage: 'nope' }) });
  assert.equal(r.status, 400);
  const q = await (await fetch(`${b}/api/quota`, { headers: H })).json();
  assert.equal(q.remaining, 2);
}));

test('serves frontend', () => withServer(async (b) => {
  const html = await (await fetch(`${b}/`)).text();
  assert.ok(html.includes('داري AR'));
}));

test('photoroom margins place the furniture rect exactly', async () => {
  const { marginsFor } = require('../server/services/providers/photoroom');
  const m = await marginsFor({ x: 250, y: 330, w: 400, h: 220 }, { width: 1200, height: 750 });
  assert.deepEqual(m, { W: 1200, H: 750, left: 250, top: 330, right: 550, bottom: 200 });
  await assert.rejects(() => marginsFor({ x: 0, y: 0, w: 2, h: 2 }, { width: 100, height: 100 }), /INVALID_PLACEMENT/);
});

test('falls back to mock when provider key missing', () => {
  const { getConfig } = require('../server/lib/env');
  const saved = { ...process.env };
  Object.assign(process.env, { MOCK_MODE: 'false', AI_PROVIDER: 'photoroom', PHOTOROOM_API_KEY: '' });
  const cfg = getConfig();
  process.env = saved;
  assert.equal(cfg.mockMode, true);
});
