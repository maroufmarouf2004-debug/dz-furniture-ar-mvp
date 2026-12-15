// Photoroom request format + mode selection. Never calls Photoroom: every network call is mocked,
// and the only "key" used is an obviously fake placeholder.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

const core = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'photoroom.js')).href);
const provider = require('../server/services/providers/photoroom');

const FAKE_KEY = 'test_fake_key_not_real_0000';
const SANDBOX_FAKE = 'sandbox_test_fake_key_0000';
// tiny but distinct "images" (content does not matter, bytes must round-trip exactly)
const ROOM = 'data:image/jpeg;base64,' + Buffer.from('ROOM-JPEG-BYTES-\u00ff\u00d8\u0000\u0001').toString('base64');
const SPRITE = 'data:image/png;base64,' + Buffer.from('\u0089PNG-SPRITE-BYTES-\u0000\u00fe').toString('base64');
const PLACEMENT = { x: 250, y: 330, w: 400, h: 220 };
const CANVAS = { width: 1200, height: 750 };
const PNG_OUT = Buffer.from('\u0089PNG\r\n\u001a\nRESULT');

const EXPECTED_TEXT = {
  outputSize: '1200x750', padding: '0', marginLeft: '250px', marginRight: '550px', marginTop: '330px',
  marginBottom: '200px', verticalAlignment: 'bottom', 'shadow.mode': 'ai.auto-with-overrides',
  keepExistingAlphaChannel: 'auto', 'shadow.subjectPoseOverride': 'upright', 'shadow.intensityOverride': '0.85',
  'shadow.softnessOverride': '0.4', 'shadow.spreadOverride': 'short',
};

async function formToObject(form) {
  const out = {};
  for (const [k, v] of form.entries()) {
    out[k] = typeof v === 'string' ? v : { name: v.name, type: v.type, bytes: Buffer.from(await v.arrayBuffer()).toString('base64') };
  }
  return out;
}
const b64Of = (dataUrl) => dataUrl.split(',')[1];

function mockFetch(respond) {
  const calls = [];
  const fn = async (url, init = {}) => { calls.push({ url, init }); return respond(url, init); };
  fn.calls = calls;
  return fn;
}
const okPng = () => new Response(PNG_OUT, { status: 200, headers: { 'content-type': 'image/png' } });

test('mode selection: server > direct (own key) > demo', async () => {
  const { selectMode } = await core();
  assert.equal(selectMode({ serverOk: true, photoroomKey: FAKE_KEY }), 'server');
  assert.equal(selectMode({ serverOk: true, photoroomKey: '' }), 'server');
  assert.equal(selectMode({ serverOk: false, photoroomKey: FAKE_KEY }), 'direct');
  assert.equal(selectMode({ serverOk: false, photoroomKey: '   ' }), 'demo');
  assert.equal(selectMode({}), 'demo');
});

test('sandbox key prefix detection', async () => {
  const { isSandboxKey } = await core();
  assert.equal(isSandboxKey(SANDBOX_FAKE), true);
  assert.equal(isSandboxKey('  sandbox_x'), true);
  assert.equal(isSandboxKey(FAKE_KEY), false);
  assert.equal(isSandboxKey(''), false);
});

test('server provider sends the documented multipart request (mocked fetch)', async () => {
  const f = mockFetch(okPng);
  const out = await provider.stageWithPhotoroom({
    roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS,
    config: { photoroomApiKey: FAKE_KEY, photoroomShadow: 'ai.auto-with-overrides' }, fetchImpl: f,
  });
  assert.equal(out, 'data:image/png;base64,' + PNG_OUT.toString('base64'));
  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0];
  assert.equal(url, 'https://image-api.photoroom.com/v2/edit');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['x-api-key'], FAKE_KEY);
  assert.equal(init.headers['pr-ai-shadows-model-version'], '2026-04-15');
  const fields = await formToObject(init.body);
  assert.deepEqual(fields.imageFile, { name: 'furniture.png', type: 'image/png', bytes: b64Of(SPRITE) });
  assert.deepEqual(fields['background.imageFile'], { name: 'room.jpg', type: 'image/jpeg', bytes: b64Of(ROOM) });
  for (const [k, v] of Object.entries(EXPECTED_TEXT)) assert.equal(fields[k], v, k);
});

test('direct mode (browser fetch path) sends exactly what the server sends', async () => {
  const { stageDirect } = await core();
  const fs = mockFetch(okPng), fd = mockFetch(okPng);
  await provider.stageWithPhotoroom({ roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS,
    config: { photoroomApiKey: FAKE_KEY, photoroomShadow: 'ai.auto-with-overrides' }, fetchImpl: fs });
  const out = await stageDirect({ apiKey: FAKE_KEY, roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS, native: null, fetchImpl: fd });
  assert.equal(out, 'data:image/png;base64,' + PNG_OUT.toString('base64'));
  assert.equal(fd.calls[0].url, fs.calls[0].url);
  assert.deepEqual(fd.calls[0].init.headers, fs.calls[0].init.headers);
  assert.deepEqual(await formToObject(fd.calls[0].init.body), await formToObject(fs.calls[0].init.body));
});

// Re-implements CapacitorHttpUrlConnection.writeFormDataRequestBody (Capacitor 6.2.x) so the native
// payload can be turned into real multipart bytes and parsed back by a standard parser.
function javaMultipart(contentType, entries) {
  const boundary = contentType.split(';')[1].split('=')[1];
  const chunks = [];
  const w = (s) => chunks.push(Buffer.from(s, 'latin1'));
  for (const e of entries) {
    if (e.type === 'string') {
      w(`--${boundary}\r\nContent-Disposition: form-data; name="${e.key}"\r\n\r\n`); chunks.push(Buffer.from(e.value, 'utf8')); w('\r\n');
    } else if (e.type === 'base64File') {
      w(`--${boundary}\r\nContent-Disposition: form-data; name="${e.key}"; filename="${e.fileName}"\r\nContent-Type: ${e.contentType}\r\nContent-Transfer-Encoding: binary\r\n\r\n`);
      chunks.push(Buffer.from(e.value, 'base64')); w('\r\n');
    }
  }
  w(`--${boundary}--\r\n`);
  return Buffer.concat(chunks);
}

test('direct mode (APK native HTTP path) builds a Capacitor formData request that decodes to the same multipart', async () => {
  const { stageDirect } = await core();
  const calls = [];
  const native = async (opts) => { calls.push(opts); return { status: 200, headers: { 'Content-Type': 'image/png' }, data: PNG_OUT.toString('base64'), url: opts.url }; };
  const out = await stageDirect({ apiKey: FAKE_KEY, roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS, native, fetchImpl: null });
  assert.equal(out, 'data:image/png;base64,' + PNG_OUT.toString('base64'));
  const o = calls[0];
  assert.equal(o.url, 'https://image-api.photoroom.com/v2/edit');
  assert.equal(o.method, 'POST');
  assert.equal(o.dataType, 'formData');
  assert.equal(o.responseType, 'blob');
  assert.equal(o.headers['x-api-key'], FAKE_KEY);
  assert.match(o.headers['Content-Type'], /^multipart\/form-data; boundary=[^;=\s]+$/);
  // what Android would put on the wire, parsed by a standard multipart parser
  const body = javaMultipart(o.headers['Content-Type'], o.data);
  const parsed = await new Response(body, { headers: { 'content-type': o.headers['Content-Type'] } }).formData();
  const fields = await formToObject(parsed);
  assert.deepEqual(fields.imageFile, { name: 'furniture.png', type: 'image/png', bytes: b64Of(SPRITE) });
  assert.deepEqual(fields['background.imageFile'], { name: 'room.jpg', type: 'image/jpeg', bytes: b64Of(ROOM) });
  for (const [k, v] of Object.entries(EXPECTED_TEXT)) assert.equal(fields[k], v, k);
});

test('direct mode maps HTTP errors to clear codes (native and fetch)', async () => {
  const { stageDirect, photoroomErrorAr } = await core();
  const args = { apiKey: FAKE_KEY, roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS };
  for (const [status, code] of [[401, 'INVALID_KEY'], [403, 'INVALID_KEY'], [402, 'NO_CREDITS'], [429, 'RATE_LIMIT'], [500, 'PROVIDER_ERROR'], [400, 'BAD_REQUEST']]) {
    const native = async () => ({ status, headers: { 'Content-Type': 'application/json' }, data: { error: { message: 'x' } } });
    await assert.rejects(() => stageDirect({ ...args, native }), (e) => e.code === code && e.status === status);
    const f = mockFetch(() => new Response(JSON.stringify({ error: { message: 'x' } }), { status, headers: { 'content-type': 'application/json' } }));
    await assert.rejects(() => stageDirect({ ...args, native: null, fetchImpl: f }), (e) => e.code === code);
  }
  await assert.rejects(() => stageDirect({ ...args, native: async () => { throw new Error('UnknownHostException'); } }), (e) => e.code === 'NETWORK');
  await assert.rejects(() => stageDirect({ ...args, native: null, fetchImpl: async () => { throw new TypeError('fetch failed'); } }), (e) => e.code === 'NETWORK');
  await assert.rejects(() => stageDirect({ ...args, placement: { x: 0, y: 0, w: 2, h: 2 }, native: null, fetchImpl: mockFetch(okPng) }), (e) => e.code === 'INVALID_PLACEMENT');
  assert.match(photoroomErrorAr({ code: 'INVALID_KEY' }), /غير صالح/);
  assert.match(photoroomErrorAr({ code: 'NO_CREDITS' }), /رصيد/);
});

test('new AI Shadows model refused (400/5xx) → one retry with legacy ai.soft, identical in server and app', async () => {
  const { stageDirect } = await core();
  const refuseNew = (url, init) => (init.headers['pr-ai-shadows-model-version']
    ? new Response('{"error":{"message":"unsupported shadow model"}}', { status: 400, headers: { 'content-type': 'application/json' } })
    : okPng());
  const fs = mockFetch(refuseNew), fd = mockFetch(refuseNew);
  const outS = await provider.stageWithPhotoroom({ roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS,
    config: { photoroomApiKey: FAKE_KEY, photoroomShadow: 'ai.auto-with-overrides' }, fetchImpl: fs });
  const outD = await stageDirect({ apiKey: FAKE_KEY, roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS, native: null, fetchImpl: fd });
  assert.equal(outS, 'data:image/png;base64,' + PNG_OUT.toString('base64'));
  assert.equal(outD, outS);
  for (const f of [fs, fd]) {
    assert.equal(f.calls.length, 2);
    const legacy = f.calls[1].init;
    assert.equal(legacy.headers['pr-ai-shadows-model-version'], undefined);
    const fields = await formToObject(legacy.body);
    assert.equal(fields['shadow.mode'], 'ai.soft');
    assert.equal(fields['shadow.subjectPoseOverride'], undefined);
    assert.equal(fields.marginLeft, '250px');
  }
  assert.deepEqual(await formToObject(fd.calls[1].init.body), await formToObject(fs.calls[1].init.body));
  // auth / credit errors are not retried
  const f401 = mockFetch(() => new Response('{}', { status: 401 }));
  await assert.rejects(() => stageDirect({ apiKey: FAKE_KEY, roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS, native: null, fetchImpl: f401 }), (e) => e.code === 'INVALID_KEY');
  assert.equal(f401.calls.length, 1);
  // a legacy mode set in config skips the new model entirely
  const fl = mockFetch(okPng);
  await provider.stageWithPhotoroom({ roomDataUrl: ROOM, spriteDataUrl: SPRITE, placement: PLACEMENT, canvas: CANVAS,
    config: { photoroomApiKey: FAKE_KEY, photoroomShadow: 'ai.soft' }, fetchImpl: fl });
  assert.equal(fl.calls.length, 1);
  assert.equal(fl.calls[0].init.headers['pr-ai-shadows-model-version'], undefined);
});

test('key test uses GET /v2/account and never consumes an image', async () => {
  const { testKey } = await core();
  const calls = [];
  const native = async (o) => { calls.push(o); return { status: 200, headers: {}, data: { images: { available: 83, subscription: 100 }, plan: 'basic' } }; };
  const r = await testKey({ apiKey: FAKE_KEY, native });
  assert.deepEqual(r, { ok: true, sandbox: false, available: 83, subscription: 100, plan: 'basic' });
  assert.equal(calls[0].url, 'https://image-api.photoroom.com/v2/account');
  assert.equal(calls[0].method, 'GET');
  await assert.rejects(() => testKey({ apiKey: FAKE_KEY, native: async () => ({ status: 401, headers: {}, data: '' }) }), (e) => e.code === 'INVALID_KEY');
  const sb = await testKey({ apiKey: SANDBOX_FAKE, native: async () => ({ status: 400, headers: {}, data: { error: { message: 'credits.available: Required' } } }) });
  assert.equal(sb.ok, true); assert.equal(sb.sandbox, true); assert.equal(sb.unverified, true);
  await assert.rejects(() => testKey({ apiKey: '' }), (e) => e.code === 'MISSING_KEY');
});

test('api.js: direct mode uses the local quota and falls back to the demo composite on failure', async () => {
  const store = new Map();
  global.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  let photoroomStatus = 200;
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('image-api.photoroom.com')) {
      return photoroomStatus === 200 ? okPng() : new Response('{"error":{"message":"Unauthorized"}}', { status: photoroomStatus, headers: { 'content-type': 'application/json' } });
    }
    throw new TypeError('no backend'); // api/health probe fails → no server
  };
  try {
    const api = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'api.js')).href);
    assert.equal(await api.getMode(), 'demo');
    api.setPhotoroomKey(SANDBOX_FAKE);
    assert.equal(await api.getMode(), 'direct');
    const cfg = await api.api.config();
    assert.equal(cfg.direct, true); assert.equal(cfg.sandbox, true); assert.equal(cfg.mockMode, false);
    const payload = { furnitureId: 'meuble-tv', roomImage: ROOM, compositeImage: ROOM, spriteImage: SPRITE, placement: PLACEMENT, canvas: CANVAS };
    const ok = await api.api.stage(payload);
    assert.equal(ok.mode, 'live'); assert.equal(ok.direct, true); assert.equal(ok.sandbox, true);
    assert.equal(ok.quota.remaining, 4); assert.ok(ok.disclaimer);
    photoroomStatus = 401;
    const fb = await api.api.stage(payload);
    assert.equal(fb.mode, 'mock'); assert.equal(fb.fallback, true); assert.equal(fb.errorCode, 'INVALID_KEY');
    assert.equal(fb.resultDataUrl, ROOM); assert.equal(fb.quota.remaining, 4, 'failed AI call does not use a preview');
    assert.match(fb.notice, /غير صالح/);
    api.clearPhotoroomKey();
    assert.equal(await api.getMode(), 'demo');
  } finally {
    global.fetch = realFetch; delete global.localStorage;
  }
});
