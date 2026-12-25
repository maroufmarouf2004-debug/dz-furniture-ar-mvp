// «إفراغ الغرفة»: local mask fill (public/js/inpaint.js) + the Photoroom/Gemini removal request (erase-ai.js).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');
const imp = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);

function image(w, h, fn) { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = fn(x, y); const i = (y * w + x) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; } return d; }
function rectMask(w, h, x0, y0, x1, y1) { const m = new Uint8Array(w * h); for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 1; return m; }

test('mask fill: a dark "sofa" on a plain wall is replaced by the wall colour; unmasked pixels untouched', async () => {
  const { inpaint } = await imp('inpaint.js');
  const w = 120, h = 90;
  const src = image(w, h, (x, y) => (x >= 40 && x < 80 && y >= 30 && y < 70 ? [20, 15, 10] : [200, 190, 170]));
  const mask = rectMask(w, h, 36, 26, 84, 74);
  const out = inpaint(src, w, h, mask);
  for (let i = 0; i < w * h; i++) if (!mask[i]) for (let c = 0; c < 4; c++) assert.equal(out[i * 4 + c], src[i * 4 + c]);
  let maxErr = 0;
  for (let i = 0; i < w * h; i++) if (mask[i]) maxErr = Math.max(maxErr, Math.abs(out[i * 4] - 200), Math.abs(out[i * 4 + 1] - 190), Math.abs(out[i * 4 + 2] - 170));
  assert.ok(maxErr <= 2, `max error ${maxErr}`);
});

test('mask fill: wall above / floor below — the hole follows both (no single flat colour)', async () => {
  const { inpaint } = await imp('inpaint.js');
  const w = 100, h = 100;
  const src = image(w, h, (x, y) => (y < 50 ? [230, 225, 215] : [120, 80, 50]));
  const mask = rectMask(w, h, 30, 20, 70, 80);
  const out = inpaint(src, w, h, mask, { texture: false });
  const px = (x, y) => out[(y * w + x) * 4];
  assert.ok(px(50, 22) > 200, `top of hole ~wall: ${px(50, 22)}`);
  assert.ok(px(50, 78) < 150, `bottom of hole ~floor: ${px(50, 78)}`);
  assert.ok(px(50, 22) > px(50, 50) && px(50, 50) > px(50, 78), 'monotonic blend wall → floor');
});

test('mask fill: texture keeps grain in the hole; empty mask returns a copy', async () => {
  const { inpaint } = await imp('inpaint.js');
  const w = 80, h = 40;
  const src = image(w, h, (x, y) => { const v = 120 + ((x * 7 + y * 13) % 5) * 12; return [v, v, v]; });
  const mask = rectMask(w, h, 30, 10, 50, 30);
  const sd = (arr) => { const v = []; for (let y = 10; y < 30; y++) for (let x = 30; x < 50; x++) v.push(arr[(y * w + x) * 4]); const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };
  assert.ok(sd(inpaint(src, w, h, mask, { texture: true })) > sd(inpaint(src, w, h, mask, { texture: false })) + 3);
  const same = inpaint(src, w, h, new Uint8Array(w * h));
  assert.deepEqual(Array.from(same), Array.from(src)); assert.notStrictEqual(same, src);
  assert.throws(() => inpaint(src, w + 1, h, mask), /SIZE_MISMATCH/);
});

test('mask tools: brush stroke, eraser, bbox, dilation, feathered paste keeps outside pixels', async () => {
  const { paintLine, paintDisc, maskCount, maskBBox, dilateMask, featherMask, blendByAlpha, markedImage } = await imp('inpaint.js');
  const w = 60, h = 40, m = new Uint8Array(w * h);
  paintLine(m, w, h, { x: 10, y: 20 }, { x: 50, y: 20 }, 4, 1);
  const bb = maskBBox(m, w, h); assert.ok(bb.x <= 6 && bb.x + bb.w >= 54 && bb.h >= 8 && bb.h <= 9);
  const before = maskCount(m); paintDisc(m, w, h, 30, 20, 5, 0); assert.ok(maskCount(m) < before);
  assert.equal(maskBBox(new Uint8Array(4), 2, 2), null);
  assert.ok(maskCount(dilateMask(m, w, h, 2)) > maskCount(m));
  const a = featherMask(m, w, h, 2, 2);
  for (let i = 0; i < m.length; i++) if (m[i]) assert.equal(a[i], 1);
  assert.equal(a[0], 0);
  const base = image(w, h, () => [10, 10, 10]), over = image(w, h, () => [250, 250, 250]);
  const out = blendByAlpha(base, over, a);
  assert.equal(out[0], 10); assert.equal(out[(20 * w + 12) * 4], 250);
  const mk = markedImage(base, m); assert.ok(mk[(20 * w + 12) * 4] > 100); assert.equal(mk[0], 10);
});

test('AI removal: Photoroom has no mask API → Edit with AI on the red-marked photo; Gemini optional', async () => {
  const { buildEraseRequest, ERASE_PROMPT, ERASE_PROMPT_GEMINI } = await imp('erase-ai.js');
  const req = buildEraseRequest({ apiKey: ' sandbox_sk_pr_test ', marked: { mime: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) } });
  assert.equal(req.url, 'https://image-api.photoroom.com/v2/edit'); assert.equal(req.headers['x-api-key'], 'sandbox_sk_pr_test');
  const f = Object.fromEntries(req.parts.filter((p) => 'value' in p).map((p) => [p.name, p.value]));
  assert.equal(f['editWithAI.mode'], 'ai.auto'); assert.equal(f.removeBackground, 'false'); assert.equal(f.referenceBox, 'originalImage');
  assert.match(f['editWithAI.prompt'], /red/i); assert.match(ERASE_PROMPT, /walls/); assert.match(ERASE_PROMPT_GEMINI, /lighting/);
  assert.ok(!req.parts.some((p) => /mask/i.test(p.name)));
  assert.throws(() => buildEraseRequest({ apiKey: '', marked: { mime: 'image/jpeg', bytes: new Uint8Array([1]) } }), /MISSING_KEY/);
});
