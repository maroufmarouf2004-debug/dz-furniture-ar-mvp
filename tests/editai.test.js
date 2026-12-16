// apk-v7 «واقعية قصوى» with Photoroom Edit with AI: crop geometry, prompt/request, crop-edit-paste
// (tone match, product lock, feathered paste, room untouched), scale guard, corner-pin warp, server.
// Never calls Photoroom: network is mocked and the only "key" is an obvious placeholder.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const core = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'editai.js')).href);
const warp = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'warp.js')).href);
const provider = require('../server/services/providers/photoroomEditAI');
const { createServer } = require('../server/index');
const { QuotaService } = require('../server/services/quota');

const FAKE_KEY = 'sandbox_sk_pr_test_fake_key_not_real_0000';
const PNG = Buffer.from('\u0089PNG-EDIT-AI-CROP');
const GUIDE = 'data:image/jpeg;base64,' + Buffer.from('GUIDE-CROP-JPEG').toString('base64');
const REF = 'data:image/jpeg;base64,' + Buffer.from('REF-CUTOUT-ON-WHITE').toString('base64');
const ITEM = { id: 'armoire-test', nameEn: '3-door wardrobe', aiFeatures: 'exactly 3 tall doors; exactly 2 small drawers' };

// ---------- synthetic crop: room gradient, product = textured block, AI = guide + shadow + drift ----------
const W = 120, H = 90, BOX = { x0: 40, y0: 20, x1: 80, y1: 65 };
function makeScene() {
  const room = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = (y * W + x) * 4; room[p] = 150 + (x % 7); room[p + 1] = 130 + (y % 5); room[p + 2] = 110; room[p + 3] = 255; }
  const guide = new Uint8ClampedArray(room), alpha = new Uint8Array(W * H);
  for (let y = BOX.y0; y < BOX.y1; y++) for (let x = BOX.x0; x < BOX.x1; x++) {
    const p = (y * W + x) * 4; const v = (x + y) % 2 ? 235 : 215; // fine detail (door lines)
    guide[p] = v; guide[p + 1] = v; guide[p + 2] = v; alpha[y * W + x] = 255;
  }
  return { room, guide, alpha };
}
function aiFrom(guide, { drift = 0, scale = 1, shadow = true, farChange = false, remove = false } = {}) {
  const ai = new Uint8ClampedArray(guide);
  if (remove || scale !== 1) {
    const { room } = makeScene(); ai.set(room);
    if (!remove) {
      const bw = (BOX.x1 - BOX.x0) * scale, bh = (BOX.y1 - BOX.y0) * scale, cx = (BOX.x0 + BOX.x1) / 2;
      for (let y = Math.round(BOX.y1 - bh); y < BOX.y1; y++) for (let x = Math.round(cx - bw / 2); x < Math.round(cx + bw / 2); x++) {
        if (x < 0 || y < 0 || x >= W) continue; const p = (y * W + x) * 4; ai[p] = ai[p + 1] = ai[p + 2] = 225;
      }
    }
  }
  if (shadow) for (let y = BOX.y1; y < BOX.y1 + 4; y++) for (let x = BOX.x0 - 2; x < BOX.x1 + 2; x++) { const p = (y * W + x) * 4; ai[p] *= 0.55; ai[p + 1] *= 0.55; ai[p + 2] *= 0.55; }
  if (farChange) for (let y = 2; y < 8; y++) for (let x = 2; x < 12; x++) { const p = (y * W + x) * 4; ai[p] = 20; ai[p + 1] = 20; ai[p + 2] = 20; } // watermark-like, far from the product
  if (drift) for (let p = 0; p < ai.length; p += 4) { ai[p] += drift; ai[p + 1] += drift; ai[p + 2] += drift; }
  return ai;
}
const px = (a, x, y) => { const p = (y * W + x) * 4; return [a[p], a[p + 1], a[p + 2]]; };

test('crop box: product bbox + 40% margin, min context, kept inside the photo, aspect ≤ 2:1', async () => {
  const { cropBox } = await core();
  const c = cropBox({ x: 200, y: 490, w: 163, h: 250 }, { width: 1600, height: 1067 });
  assert.deepEqual(c, { x: 121, y: 390, w: 321, h: 450 }); // wardrobe from the Dec 2026 test
  for (const [pl, cv] of [[{ x: 0, y: 0, w: 50, h: 40 }, { width: 800, height: 600 }], [{ x: 700, y: 500, w: 90, h: 90 }, { width: 800, height: 600 }], [{ x: 10, y: 280, w: 760, h: 60 }, { width: 800, height: 600 }]]) {
    const b = cropBox(pl, cv);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= cv.width && b.y + b.h <= cv.height, 'inside the photo');
    assert.ok(b.x <= pl.x && b.y <= pl.y && b.x + b.w >= Math.min(cv.width, pl.x + pl.w) && b.y + b.h >= Math.min(cv.height, pl.y + pl.h), 'contains the product');
    assert.ok(Math.min(b.w, b.h) >= 180, 'minimum context (30% of the short side)');
    assert.ok(b.w / b.h <= 2.01 && b.h / b.w <= 2.01, 'aspect within 2:1');
  }
  assert.throws(() => cropBox({ x: 0, y: 0, w: 0, h: 10 }, { width: 100, height: 100 }), /INVALID_PLACEMENT/);
});

test('crop scale: long side ~1280, unchanged when already 1024–1536; output check is by aspect', async () => {
  const { cropScale, outputSizeOk } = await core();
  assert.deepEqual(cropScale({ w: 321, h: 450 }), { s: 1280 / 450, w: 913, h: 1280 });
  assert.deepEqual(cropScale({ w: 1280, h: 722 }), { s: 1, w: 1280, h: 722 });
  assert.equal(cropScale({ w: 3000, h: 1500 }).w, 1280);
  assert.equal(outputSizeOk({ w: 1280, h: 694 }, { width: 1387, height: 752 }), true, 'native 1K answer at the same aspect');
  assert.equal(outputSizeOk({ w: 913, h: 1280 }, { width: 912, height: 1280 }), true);
  assert.equal(outputSizeOk({ w: 1280, h: 694 }, { width: 1024, height: 1024 }), false);
  assert.equal(outputSizeOk({ w: 1280, h: 694 }, { width: 0, height: 0 }), false);
});

test('prompt = variant B + scale guard; request: Edit with AI fields, reference image, key only in header', async () => {
  const { buildEditAIPrompt, buildEditAIRequest } = await core();
  const pr = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'photoroom.js')).href);
  const p = buildEditAIPrompt(ITEM);
  assert.match(p, /Do NOT redraw, restyle or re-design the 3-door wardrobe/);
  assert.match(p, /exactly 3 tall doors; exactly 2 small drawers/);
  assert.match(p, /Keep its exact size and position: do not enlarge, shrink, move/);
  assert.match(p, /realistic soft contact shadow/);
  assert.match(buildEditAIPrompt({ nameFr: 'Table\nbasse' }), /Table basse/);
  const req = buildEditAIRequest({ apiKey: ` ${FAKE_KEY} `, guide: pr.dataUrlToBytes(GUIDE), reference: pr.dataUrlToBytes(REF), item: ITEM });
  assert.equal(req.url, 'https://image-api.photoroom.com/v2/edit');
  assert.equal(req.headers['x-api-key'], FAKE_KEY);
  const f = Object.fromEntries(req.parts.map((x) => [x.name, x.value ?? `<${x.contentType}:${Buffer.from(x.bytes).toString()}>`]));
  assert.deepEqual(Object.keys(f), ['imageFile', 'removeBackground', 'referenceBox', 'editWithAI.mode', 'editWithAI.prompt', 'editWithAI.seed', 'editWithAI.additionalImages.product.imageFile']);
  assert.equal(f.imageFile, '<image/jpeg:GUIDE-CROP-JPEG>');
  assert.equal(f['editWithAI.additionalImages.product.imageFile'], '<image/jpeg:REF-CUTOUT-ON-WHITE>');
  assert.equal(f.removeBackground, 'false'); assert.equal(f.referenceBox, 'originalImage'); assert.equal(f['editWithAI.mode'], 'ai.auto');
  assert.ok(!JSON.stringify(f).includes(FAKE_KEY), 'key never in the body');
  assert.throws(() => buildEditAIRequest({ apiKey: '', guide: pr.dataUrlToBytes(GUIDE), reference: pr.dataUrlToBytes(REF) }), /MISSING_KEY/);
  assert.throws(() => buildEditAIRequest({ apiKey: FAKE_KEY, guide: pr.dataUrlToBytes(GUIDE), reference: null }), /INVALID_IMAGE/);
});

test('crop/paste: room untouched outside the product+shadow zone, feathered edge, tone match, product lock', async () => {
  const { composeCrop } = await core();
  const { room, guide, alpha } = makeScene();
  const ai = aiFrom(guide, { drift: 9, farChange: true });
  const r = composeCrop({ room, guide, ai, alpha, w: W, h: H, box: BOX });
  // far change (watermark-like) and every pixel outside the zone keep the original room
  assert.deepEqual(px(r.data, 5, 5), px(room, 5, 5));
  assert.deepEqual(px(r.data, 110, 10), px(room, 110, 10));
  for (let x = 0; x < W; x++) { assert.deepEqual(px(r.data, x, 0), px(room, x, 0)); assert.deepEqual(px(r.data, x, H - 1), px(room, x, H - 1)); } // crop border = room (no seam)
  // product lock: interior product pixels are the original cut-out pixels (drift removed)
  for (const [x, y] of [[50, 30], [51, 30], [60, 45], [70, 55]]) {
    const got = px(r.data, x, y), want = px(guide, x, y);
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= 3), `product pixel ${x},${y} kept (${got} vs ${want})`);
  }
  // AI contact shadow below the product is kept (darker than the room), tone-matched
  const sh = px(r.data, 60, BOX.y1 + 1), rm = px(room, 60, BOX.y1 + 1);
  assert.ok(sh[0] < rm[0] - 30, 'shadow kept');
  assert.ok(r.tone.every((t) => t.offset < -4), 'global drift compensated by the tone match');
  assert.ok(r.lockedFrac > 0.8);
  // product lock off → AI pixels (with the drift removed by the tone match) inside the product
  const off = composeCrop({ room, guide, ai, alpha, w: W, h: H, box: BOX, productLockOn: false });
  assert.equal(off.lockedFrac, 0);
  assert.deepEqual(px(off.data, 5, 5), px(room, 5, 5));
});

test('product lock keeps AI pixels where the AI really changed the product (edges, light), original elsewhere', async () => {
  const { productLock } = await core();
  const { guide, alpha } = makeScene();
  const ai = new Uint8ClampedArray(guide);
  for (let y = 25; y < 35; y++) for (let x = 45; x < 55; x++) { const p = (y * W + x) * 4; ai[p] = 60; ai[p + 1] = 60; ai[p + 2] = 60; } // big change
  for (let y = 50; y < 60; y++) for (let x = 60; x < 75; x++) { const p = (y * W + x) * 4; ai[p] += 6; } // tiny change
  const r = productLock(ai, guide, alpha, W, H);
  assert.deepEqual(px(r.data, 50, 30), [60, 60, 60], 'strong change stays AI');
  assert.deepEqual(px(r.data, 67, 55), px(guide, 67, 55), 'small change → original pixels');
  assert.deepEqual(px(r.data, 40, 20), px(ai, 40, 20), 'product edge (eroded away) stays AI');
});

test('scale guard: rejects a product grown > 15% or removed, accepts faithful output with a new shadow', async () => {
  const { scaleGuard, composeCrop } = await core();
  const { room, guide, alpha } = makeScene();
  const ok = scaleGuard({ room, guide, ai: aiFrom(guide, { shadow: true }), w: W, h: H, box: BOX });
  assert.equal(ok.ok, true); assert.ok(ok.growth < 1.05, `shadow below must not count (${ok.growth})`);
  const small = scaleGuard({ room, guide, ai: aiFrom(guide, { scale: 1.08 }), w: W, h: H, box: BOX });
  assert.equal(small.ok, true);
  const big = scaleGuard({ room, guide, ai: aiFrom(guide, { scale: 1.3 }), w: W, h: H, box: BOX });
  assert.equal(big.ok, false); assert.equal(big.code, 'SCALE_GUARD'); assert.ok(big.growth > 1.2);
  const gone = scaleGuard({ room, guide, ai: aiFrom(guide, { remove: true, shadow: false }), w: W, h: H, box: BOX });
  assert.equal(gone.ok, false); assert.equal(gone.code, 'NO_PRODUCT');
  assert.throws(() => composeCrop({ room, guide, ai: aiFrom(guide, { scale: 1.3 }), alpha, w: W, h: H, box: BOX }), (e) => e.code === 'SCALE_GUARD' && e.guard.growth > 1.15);
});

test('Arabic errors for the new failure codes, Photoroom codes reused', async () => {
  const { editaiErrorAr } = await core();
  assert.match(editaiErrorAr({ code: 'SCALE_GUARD' }), /حجم القطعة/);
  assert.match(editaiErrorAr({ code: 'SIZE_MISMATCH' }), /بمقاس مختلف/);
  assert.match(editaiErrorAr({ code: 'NO_CREDITS' }), /رصيد/);
  assert.match(editaiErrorAr({ code: 'MISSING_KEY' }), /Photoroom/);
  assert.match(editaiErrorAr({ code: '???' }), /Photoroom/);
});

test('stageEditAI: multipart sent with the key header only; HTTP errors map to Photoroom codes', async () => {
  const { stageEditAI } = await core();
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init }); return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }); };
  const out = await stageEditAI({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, native: null, fetchImpl: f });
  assert.equal(out, `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(calls[0].init.headers['x-api-key'], FAKE_KEY);
  const fd = calls[0].init.body;
  assert.equal(fd.get('editWithAI.mode'), 'ai.auto');
  assert.ok(fd.get('editWithAI.additionalImages.product.imageFile') instanceof Blob);
  for (const [status, code] of [[402, 'NO_CREDITS'], [401, 'INVALID_KEY'], [429, 'RATE_LIMIT'], [400, 'BAD_REQUEST']]) {
    await assert.rejects(stageEditAI({ apiKey: FAKE_KEY, guideDataUrl: GUIDE, referenceDataUrl: REF, item: ITEM, native: null, fetchImpl: async () => new Response('{}', { status }) }), (e) => e.code === code);
  }
  await assert.rejects(stageEditAI({ apiKey: '', guideDataUrl: GUIDE, referenceDataUrl: REF, native: null, fetchImpl: f }), (e) => e.code === 'MISSING_KEY');
});

test('corner pin: homography maps the corners, identity warp copies pixels, handles clamp, crossed quads refused', async () => {
  const { homography, applyHomography, warpImageData, quadFromRect, quadBBox, cornerOffsetFor, isConvexQuad, isIdentityCorners, freshCorners } = await warp();
  const src = [[0, 0], [100, 0], [100, 50], [0, 50]], dst = [[10, 5], [90, 12], [100, 60], [0, 55]];
  const Hm = homography(src, dst);
  for (let i = 0; i < 4; i++) { const [u, v] = applyHomography(Hm, ...src[i]); assert.ok(Math.abs(u - dst[i][0]) < 1e-6 && Math.abs(v - dst[i][1]) < 1e-6); }
  const sw = 8, sh = 6, img = new Uint8ClampedArray(sw * sh * 4);
  for (let i = 0; i < sw * sh; i++) { img[i * 4] = i * 5; img[i * 4 + 1] = 100; img[i * 4 + 2] = 200 - i; img[i * 4 + 3] = 255; }
  const same = warpImageData(img, sw, sh, [[0, 0], [sw, 0], [sw, sh], [0, sh]], sw, sh);
  for (let i = 0; i < img.length; i++) assert.ok(Math.abs(same[i] - img[i]) <= 1, 'identity warp');
  const keystone = warpImageData(img, sw, sh, [[2, 0], [6, 0], [8, 6], [0, 6]], 8, 6);
  assert.equal(keystone[3], 0, 'outside the quad stays transparent'); assert.equal(keystone[(5 * 8 + 4) * 4 + 3], 255);
  const rect = { x: 100, y: 200, w: 200, h: 100 };
  const c = freshCorners(); assert.equal(isIdentityCorners(c), true);
  c[1] = cornerOffsetFor(rect, 1, 280, 215); assert.deepEqual(c[1], { dx: -0.1, dy: 0.15 });
  assert.deepEqual(cornerOffsetFor(rect, 0, -1000, -1000), { dx: -0.45, dy: -0.45 }, 'clamped');
  const q = quadFromRect(rect, c); assert.deepEqual(q[1], [280, 215]);
  assert.deepEqual(quadBBox(q), { x: 100, y: 200, w: 200, h: 100 });
  assert.equal(isConvexQuad(q), true);
  assert.equal(isConvexQuad([[0, 0], [10, 10], [10, 0], [0, 10]]), false, 'crossed handles');
});

// ---------- server: same provider in POST /api/stage/max-realism, PHOTOROOM_API_KEY from env ----------
async function withServer(config, fn) {
  const quota = new QuotaService({ limit: 2, file: path.join(os.tmpdir(), `quota-ea-${Date.now()}-${Math.random()}.json`) });
  const srv = createServer({ port: 0, mockMode: true, freePreviews: 2, aiProvider: 'photoroom', maxUploadMb: 8, ...config }, quota).listen(0);
  await new Promise((r) => srv.once('listening', r));
  try { await fn(`http://127.0.0.1:${srv.address().port}`); } finally { srv.close(); }
}
const HDR = { 'Content-Type': 'application/json', 'X-Client-Id': 'ea-client' };

test('server: Photoroom Edit-with-AI provider (default when PHOTOROOM_API_KEY is set), key never leaked', async () => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://image-api.photoroom.com/')) { seen.push(init); return new Response(PNG, { status: seen.length === 2 ? 402 : 200, headers: { 'content-type': 'image/png' } }); }
    return real(url, init);
  };
  try {
    await withServer({ photoroomApiKey: FAKE_KEY }, async (b) => {
      const h = await (await real(`${b}/api/health`)).text();
      assert.deepEqual(JSON.parse(h).maxRealismProviders, ['photoroom']);
      assert.ok(!h.includes(FAKE_KEY));
      const body = { furnitureId: 'armoire-3-portes', guideImage: GUIDE, referenceImage: REF, canvas: { width: 913, height: 1280 } };
      const r = await real(`${b}/api/stage/max-realism`, { method: 'POST', headers: HDR, body: JSON.stringify(body) });
      const txt = await r.text();
      assert.equal(r.status, 200, txt);
      const j = JSON.parse(txt);
      assert.equal(j.provider, 'photoroom'); assert.equal(j.aiImage, `data:image/png;base64,${PNG.toString('base64')}`); assert.equal(j.roomLock, 'client');
      assert.ok(!txt.includes(FAKE_KEY));
      assert.equal(seen[0].headers['x-api-key'], FAKE_KEY);
      assert.match(seen[0].body.get('editWithAI.prompt'), /3-door wardrobe/);
      const r2 = await real(`${b}/api/stage/max-realism`, { method: 'POST', headers: HDR, body: JSON.stringify(body) });
      const j2 = await r2.json();
      assert.equal(r2.status, 502); assert.equal(j2.code, 'NO_CREDITS'); assert.equal(j2.quota.remaining, 1, 'failed call refunded');
      const g = await real(`${b}/api/stage/max-realism`, { method: 'POST', headers: HDR, body: JSON.stringify({ ...body, provider: 'gemini' }) });
      assert.equal(g.status, 501, 'gemini not configured on this server');
    });
  } finally { globalThis.fetch = real; }
  const req = await provider.buildServerRequest({ guideDataUrl: GUIDE, item: require('../data/catalog.json').items[0], config: { photoroomApiKey: FAKE_KEY } });
  assert.match(req.parts.at(-1).contentType, /^image\//, 'falls back to the catalogue cut-out as reference');
  assert.equal(provider.pickReference('data:text/html;base64,AAAA', { cutout: '../../etc/passwd' }), null);
});
