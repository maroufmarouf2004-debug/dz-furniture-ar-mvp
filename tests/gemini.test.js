// «واقعية قصوى» (Gemini) request building, response parsing, Arabic error mapping and room lock.
// Never calls Google: every network call is mocked and the only "key" is an obvious placeholder.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const core = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'gemini.js')).href);
const lock = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'roomlock.js')).href);
const provider = require('../server/services/providers/gemini');
const { createServer } = require('../server/index');
const { QuotaService } = require('../server/services/quota');

const FAKE_KEY = 'AIza_test_fake_key_not_real_000000000';
const GUIDE = 'data:image/jpeg;base64,' + Buffer.from('GUIDE-JPEG-\u00ff\u00d8').toString('base64');
const REF = 'data:image/webp;base64,' + Buffer.from('REF-WEBP-\u0000\u0001').toString('base64');
const OUT_B64 = Buffer.from('\u0089PNG-AI-RESULT').toString('base64');
const CANVAS = { width: 1280, height: 859 };
const ITEM = {
  id: 'armoire-test', name: 'خزانة', nameEn: '3-door wardrobe', nameFr: 'Armoire 3 portes',
  dimensionsCm: { length: 120, width: 55, height: 180 },
  aiFeatures: 'exactly 3 tall doors; exactly 2 small drawers at the bottom of the middle column',
};
const okBody = (b64 = OUT_B64, mime = 'image/png') => ({ candidates: [{ content: { parts: [{ text: 'here' }, { inlineData: { mimeType: mime, data: b64 } }] }, finishReason: 'STOP' }] });

function mockFetch(respond) {
  const calls = [];
  const fn = async (url, init = {}) => { calls.push({ url, init }); return respond(url, init, calls.length); };
  fn.calls = calls;
  return fn;
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('prompt carries product name, dimensions, features and the fidelity/room rules', async () => {
  const { buildMaxRealismPrompt } = await core();
  const p = buildMaxRealismPrompt(ITEM);
  assert.match(p, /3-door wardrobe, 120 x 55 x 180 cm \(width x depth x height\)/);
  assert.match(p, /exactly 3 tall doors; exactly 2 small drawers/);
  assert.match(p, /KEEP THE ROOM/); assert.match(p, /KEEP PLACEMENT/); assert.match(p, /PRODUCT FIDELITY/);
  assert.match(p, /same number of doors, drawers/);
  assert.match(p, /180 cm tall object/);
  // no features → generic counting instruction; newlines in names are flattened
  const g = buildMaxRealismPrompt({ nameFr: 'Table\nbasse', dimensionsCm: { length: 110, width: 60, height: 42 } });
  assert.match(g, /Table basse, 110 x 60 x 42 cm/);
  assert.match(g, /count its doors, drawers, shelves, cushions and handles in image 2/);
});

test('aspect ratio snaps to a supported Gemini ratio', async () => {
  const { nearestAspectRatio } = await core();
  assert.equal(nearestAspectRatio(1280, 859), '3:2');
  assert.equal(nearestAspectRatio(1200, 900), '4:3');
  assert.equal(nearestAspectRatio(1080, 1920), '9:16');
  assert.equal(nearestAspectRatio(1000, 1000), '1:1');
  assert.equal(nearestAspectRatio(0, 0), '4:3');
});

test('request: endpoint, key only in header, parts order guide→reference→prompt, 2K image output', async () => {
  const { buildGeminiRequest, splitDataUrl, DEFAULT_GEMINI_MODEL } = await core();
  const req = buildGeminiRequest({ apiKey: `  ${FAKE_KEY} `, guide: splitDataUrl(GUIDE), reference: splitDataUrl(REF), item: ITEM, canvas: CANVAS });
  assert.equal(req.method, 'POST');
  assert.equal(req.url, `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`);
  assert.equal(req.headers['x-goog-api-key'], FAKE_KEY);
  assert.equal(req.headers['Content-Type'], 'application/json');
  assert.ok(!req.url.includes(FAKE_KEY) && !JSON.stringify(req.body).includes(FAKE_KEY), 'key must never be in URL or body');
  const parts = req.body.contents[0].parts;
  assert.equal(req.body.contents[0].role, 'user');
  assert.match(parts[0].text, /Image 1/);
  assert.deepEqual(parts[1].inlineData, { mimeType: 'image/jpeg', data: GUIDE.split(',')[1] });
  assert.match(parts[2].text, /Image 2/);
  assert.deepEqual(parts[3].inlineData, { mimeType: 'image/webp', data: REF.split(',')[1] });
  assert.match(parts[4].text, /PRODUCT FIDELITY/);
  assert.deepEqual(req.body.generationConfig, { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '3:2', imageSize: '2K' } });
  // bytes round-trip exactly
  assert.equal(Buffer.from(parts[1].inlineData.data, 'base64').toString('utf8'), 'GUIDE-JPEG-\u00ff\u00d8');
  const other = buildGeminiRequest({ apiKey: FAKE_KEY, guide: splitDataUrl(GUIDE), reference: splitDataUrl(REF), item: ITEM, canvas: CANVAS, model: 'gemini-3.1-flash-image' });
  assert.match(other.url, /models\/gemini-3\.1-flash-image:generateContent$/);
});

test('request: missing key / invalid images are rejected before any network call', async () => {
  const { buildGeminiRequest, splitDataUrl } = await core();
  assert.throws(() => buildGeminiRequest({ apiKey: ' ', guide: splitDataUrl(GUIDE), reference: splitDataUrl(REF), item: ITEM, canvas: CANVAS }), /MISSING_KEY/);
  assert.throws(() => buildGeminiRequest({ apiKey: FAKE_KEY, guide: { mimeType: 'text/plain', data: 'x' }, reference: splitDataUrl(REF), item: ITEM, canvas: CANVAS }), /INVALID_IMAGE/);
  assert.throws(() => splitDataUrl('not-a-data-url'), /INVALID_IMAGE/);
});

test('response parsing: inlineData / inline_data, safety blocks, no image', async () => {
  const { parseGeminiResponse } = await core();
  assert.deepEqual(parseGeminiResponse(okBody()), { mimeType: 'image/png', data: OUT_B64 });
  assert.deepEqual(parseGeminiResponse(JSON.stringify({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/jpeg', data: 'QUJD' } }] } }] })), { mimeType: 'image/jpeg', data: 'QUJD' });
  assert.throws(() => parseGeminiResponse({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }), (e) => e.code === 'SAFETY');
  assert.throws(() => parseGeminiResponse({ candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [] } }] }), (e) => e.code === 'SAFETY');
  assert.throws(() => parseGeminiResponse({ candidates: [{ finishReason: 'NO_IMAGE', content: { parts: [{ text: 'sorry' }] } }] }), (e) => e.code === 'NO_IMAGE');
  assert.throws(() => parseGeminiResponse('<html>'), (e) => e.code === 'PROVIDER_ERROR');
});

test('error mapping: 401/403/400-bad-key/429 quota vs rate/region/billing/404/5xx', async () => {
  const { classifyGeminiError: c } = await core();
  const g = (code, status, message, reason) => ({ error: { code, status, message, details: reason ? [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason }] : [] } });
  assert.equal(c(400, g(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID')), 'INVALID_KEY');
  assert.equal(c(401, g(401, 'UNAUTHENTICATED', 'Request had invalid authentication credentials.')), 'INVALID_KEY');
  assert.equal(c(403, g(403, 'PERMISSION_DENIED', 'Method doesn\'t allow unregistered callers.')), 'INVALID_KEY');
  assert.equal(c(429, g(429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota, please check your plan and billing details. limit: 0')), 'QUOTA');
  assert.equal(c(429, g(429, 'RESOURCE_EXHAUSTED', 'Resource has been exhausted (e.g. check quota).')), 'QUOTA');
  assert.equal(c(429, g(429, 'RESOURCE_EXHAUSTED', 'Too many requests, slow down.')), 'RATE_LIMIT');
  assert.equal(c(400, g(400, 'FAILED_PRECONDITION', 'User location is not supported for the API use.')), 'REGION');
  assert.equal(c(400, g(400, 'FAILED_PRECONDITION', 'This model requires billing to be enabled.')), 'BILLING');
  assert.equal(c(404, g(404, 'NOT_FOUND', 'models/x is not found for API version v1beta')), 'MODEL_NOT_FOUND');
  assert.equal(c(400, g(400, 'INVALID_ARGUMENT', 'Request payload size exceeds the limit')), 'BAD_REQUEST');
  assert.equal(c(503, g(503, 'UNAVAILABLE', 'The model is overloaded.')), 'PROVIDER_ERROR');
  assert.equal(c(500, 'not json'), 'PROVIDER_ERROR');
});

test('every error code has an Arabic message; unknown codes fall back', async () => {
  const { GEMINI_ERRORS_AR, geminiErrorAr, GeminiError } = await core();
  for (const code of ['INVALID_KEY', 'QUOTA', 'BILLING', 'RATE_LIMIT', 'REGION', 'SAFETY', 'NO_IMAGE', 'MODEL_NOT_FOUND', 'BAD_REQUEST', 'PROVIDER_ERROR', 'NETWORK', 'CORS', 'TIMEOUT', 'MISSING_KEY', 'INVALID_IMAGE']) {
    assert.ok(GEMINI_ERRORS_AR[code] && /[\u0600-\u06FF]/.test(GEMINI_ERRORS_AR[code]), `missing Arabic text for ${code}`);
  }
  assert.equal(geminiErrorAr(new GeminiError('QUOTA')), GEMINI_ERRORS_AR.QUOTA);
  assert.equal(geminiErrorAr(new Error('weird')), GEMINI_ERRORS_AR.PROVIDER_ERROR);
  assert.match(GEMINI_ERRORS_AR.QUOTA, /429/); assert.match(GEMINI_ERRORS_AR.INVALID_KEY, /401\/403/);
});

test('stageMaxRealism (fetch): success returns a data URL; 404 model → next fallback model', async () => {
  const { stageMaxRealism, DEFAULT_GEMINI_MODEL, FALLBACK_GEMINI_MODELS } = await core();
  const f1 = mockFetch(() => json(200, okBody()));
  const r = await stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: null, fetchImpl: f1 });
  assert.equal(r.dataUrl, `data:image/png;base64,${OUT_B64}`); assert.equal(r.model, DEFAULT_GEMINI_MODEL);
  assert.equal(f1.calls.length, 1);
  const sent = JSON.parse(f1.calls[0].init.body);
  assert.equal(f1.calls[0].init.headers['x-goog-api-key'], FAKE_KEY);
  assert.equal(sent.contents[0].parts.length, 5);

  const f2 = mockFetch((url, init, n) => (n === 1 ? json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'not found' } }) : json(200, okBody())));
  const r2 = await stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: null, fetchImpl: f2 });
  assert.equal(r2.model, FALLBACK_GEMINI_MODELS[0]);
  assert.match(f2.calls[1].url, new RegExp(`models/${FALLBACK_GEMINI_MODELS[0].replace(/\./g, '\\.')}:generateContent`));
});

test('stageMaxRealism: auth/quota errors are not retried; network failure → NETWORK; no key → MISSING_KEY', async () => {
  const { stageMaxRealism } = await core();
  const f = mockFetch(() => json(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota' } }));
  await assert.rejects(stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: null, fetchImpl: f }), (e) => e.code === 'QUOTA' && e.status === 429);
  assert.equal(f.calls.length, 1);
  const boom = mockFetch(() => { throw new TypeError('fetch failed'); });
  await assert.rejects(stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: null, fetchImpl: boom }), (e) => e.code === 'NETWORK');
  await assert.rejects(stageMaxRealism({ apiKey: '', guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: null, fetchImpl: boom }), (e) => e.code === 'MISSING_KEY');
  await assert.rejects(stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: 'bad', referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: null, fetchImpl: boom }), (e) => e.code === 'INVALID_IMAGE');
  const blocked = mockFetch(() => json(200, { promptFeedback: { blockReason: 'SAFETY' } }));
  await assert.rejects(stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: null, fetchImpl: blocked }), (e) => e.code === 'SAFETY');
});

test('stageMaxRealism (Capacitor native HTTP): JSON object body, json response, timeout mapping', async () => {
  const { stageMaxRealism } = await core();
  const calls = [];
  const native = async (opts) => { calls.push(opts); return { status: 200, data: okBody('TkFUSVZF', 'image/jpeg'), headers: {} }; };
  const r = await stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native, fetchImpl: null });
  assert.equal(r.dataUrl, 'data:image/jpeg;base64,TkFUSVZF');
  assert.equal(calls[0].method, 'POST'); assert.equal(calls[0].responseType, 'json');
  assert.equal(typeof calls[0].data, 'object'); assert.equal(calls[0].data.contents[0].parts[1].inlineData.mimeType, 'image/jpeg');
  assert.equal(calls[0].headers['x-goog-api-key'], FAKE_KEY);
  const slow = async () => { throw new Error('Read timed out'); };
  await assert.rejects(stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: slow, fetchImpl: null }), (e) => e.code === 'TIMEOUT');
  const bad = async () => ({ status: 400, data: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] } } });
  await assert.rejects(stageMaxRealism({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, canvas: CANVAS, native: bad, fetchImpl: null }), (e) => e.code === 'INVALID_KEY');
});

test('testGeminiKey: GET model metadata, 404 means key OK but model missing', async () => {
  const { testGeminiKey } = await core();
  const f = mockFetch(() => json(200, { name: 'models/gemini-nano-banana-3' }));
  assert.deepEqual(await testGeminiKey({ apiKey: FAKE_KEY, native: null, fetchImpl: f }), { ok: true, model: 'gemini-nano-banana-3' });
  assert.equal(f.calls[0].init.method, 'GET'); assert.equal(f.calls[0].init.headers['x-goog-api-key'], FAKE_KEY);
  const nf = mockFetch(() => json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'not found' } }));
  assert.equal((await testGeminiKey({ apiKey: FAKE_KEY, native: null, fetchImpl: nf })).modelMissing, true);
  const bad = mockFetch(() => json(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid.' } }));
  await assert.rejects(testGeminiKey({ apiKey: FAKE_KEY, native: null, fetchImpl: bad }), (e) => e.code === 'INVALID_KEY');
  await assert.rejects(testGeminiKey({ apiKey: '', native: null, fetchImpl: bad }), (e) => e.code === 'MISSING_KEY');
});

test('room lock mask: keeps AI pixels connected to the product, drops changes elsewhere', async () => {
  const { computeLockMask, gridBox } = await lock();
  const gw = 40, gh = 30;
  const room = new Uint8ClampedArray(gw * gh * 4).fill(120);
  const ai = new Uint8ClampedArray(room);
  const paint = (x0, y0, x1, y1, v) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const p = (y * gw + x) * 4; ai[p] = ai[p + 1] = ai[p + 2] = v; } };
  paint(10, 10, 20, 20, 30);  // redrawn product (larger than the guide box)
  paint(10, 21, 22, 22, 80);  // its shadow, touching it
  paint(33, 2, 36, 5, 250);   // unrelated drift far away (must be dropped)
  paint(0, 28, 39, 29, 132);  // tiny global shift below threshold (must be ignored)
  const box = { x0: 12, y0: 12, x1: 18, y1: 20 };
  const m = computeLockMask(room, ai, gw, gh, box, { grow: 0 });
  const at = (x, y) => m[y * gw + x];
  assert.equal(at(15, 15), 255); assert.equal(at(10, 10), 255); assert.equal(at(22, 22), 255);
  assert.equal(at(34, 3), 0, 'disconnected change must keep the room pixel');
  assert.equal(at(5, 28), 0, 'sub-threshold difference must keep the room pixel');
  assert.equal(at(2, 2), 0);
  const grown = computeLockMask(room, ai, gw, gh, box, { grow: 1 });
  assert.equal(grown[9 * gw + 15], 255); // grown by one pixel above the product
  assert.deepEqual(gridBox({ x: 100, y: 50, w: 200, h: 100 }, 0.5), { x0: 50, y0: 25, x1: 150, y1: 75 });
});

test('server provider: same core request, catalogue photo as reference, key only in header', async () => {
  const catalog = require('../data/catalog.json');
  const item = catalog.items.find((i) => i.id === 'sofa-andalous-3p');
  assert.ok(item.aiFeatures && item.nameEn, 'catalogue items carry English name + countable features for the prompt');
  const ref = provider.referenceDataUrl(item);
  assert.match(ref, /^data:image\/webp;base64,/);
  const req = await provider.buildServerRequest({ guideDataUrl: GUIDE, item, canvas: CANVAS, config: { geminiApiKey: FAKE_KEY } });
  assert.equal(req.headers['x-goog-api-key'], FAKE_KEY);
  assert.ok(!JSON.stringify(req.body).includes(FAKE_KEY));
  assert.equal(req.body.contents[0].parts[3].inlineData.data, ref.split(',')[1]);
  assert.match(req.body.contents[0].parts[4].text, /Andalusian 3-seat sofa, 220 x 90 x 85 cm/);
  assert.equal(provider.referenceDataUrl({ image: '../../etc/passwd' }), null, 'no path traversal');
  const f = mockFetch(() => json(200, okBody()));
  const out = await provider.stageWithGemini({ guideDataUrl: GUIDE, item, canvas: CANVAS, config: { geminiApiKey: FAKE_KEY }, fetchImpl: f });
  assert.equal(out.aiImage, `data:image/png;base64,${OUT_B64}`);
});

async function withServer(config, fn) {
  const quota = new QuotaService({ limit: 2, file: path.join(os.tmpdir(), `quota-gm-${Date.now()}-${Math.random()}.json`) });
  const srv = createServer({ port: 0, mockMode: true, freePreviews: 2, aiProvider: 'photoroom', maxUploadMb: 8, ...config }, quota).listen(0);
  await new Promise((r) => srv.once('listening', r));
  try { await fn(`http://127.0.0.1:${srv.address().port}`); } finally { srv.close(); }
}
const H = { 'Content-Type': 'application/json', 'X-Client-Id': 'gm-client' };

test('server: max realism is off without GEMINI_API_KEY and never leaks the key', async () => {
  await withServer({}, async (b) => {
    assert.equal((await (await fetch(`${b}/api/health`)).json()).maxRealism, false);
    const r = await fetch(`${b}/api/stage/max-realism`, { method: 'POST', headers: H, body: JSON.stringify({ furnitureId: 'sofa-andalous-3p', guideImage: GUIDE, canvas: CANVAS }) });
    assert.equal(r.status, 501);
  });
  await withServer({ geminiApiKey: FAKE_KEY }, async (b) => {
    const h = await (await fetch(`${b}/api/health`)).text();
    const c = await (await fetch(`${b}/api/config`)).text();
    assert.equal(JSON.parse(h).maxRealism, true); assert.equal(JSON.parse(c).maxRealism, true);
    assert.ok(!h.includes(FAKE_KEY) && !c.includes(FAKE_KEY));
    const bad = await fetch(`${b}/api/stage/max-realism`, { method: 'POST', headers: H, body: JSON.stringify({ furnitureId: 'sofa-andalous-3p', guideImage: 'nope', canvas: CANVAS }) });
    assert.equal(bad.status, 400);
  });
});
