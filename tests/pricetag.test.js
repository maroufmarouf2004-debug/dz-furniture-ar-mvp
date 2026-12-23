// Price tag («ملصق السعر») geometry + demo order rules (public/js/pricetag.js).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'pricetag.js')).href);

test('price tag: pinned on the product, card above or below, clamped inside the image', async () => {
  const { tagAnchor } = await load();
  const c = { width: 1000, height: 600 };
  const a = tagAnchor({ x: 400, y: 300, w: 200, h: 200 }, c);
  assert.equal(a.x, 0.5); assert.ok(Math.abs(a.y - (360 / 600)) < 1e-9); assert.equal(a.below, false);
  assert.equal(tagAnchor({ x: 400, y: 10, w: 200, h: 100 }, c).below, true); // no room above -> card below
  assert.equal(tagAnchor({ x: -100, y: 300, w: 120, h: 100 }, c).x, 0.14);  // clamped
  assert.deepEqual(tagAnchor(null, c), { x: 0.5, y: 0.35, below: false });
});

test('price tag: hidden while the «قبل» side covers the product', async () => {
  const { coveredByBefore } = await load();
  assert.equal(coveredByBefore({ x: 0.4 }, 50), true);
  assert.equal(coveredByBefore({ x: 0.6 }, 50), false);
});

test('buy sheet: total and Algerian phone validation', async () => {
  const { orderTotal, validateOrder, fmtDzd } = await load();
  assert.equal(orderTotal({ priceDzd: 145000, delivery: { feeDzd: 3500 } }), 148500);
  assert.match(fmtDzd(148500), /دج$/);
  assert.equal(validateOrder({ name: 'مروف', phone: '0550 12 34 56', address: 'الوادي' }), null);
  assert.equal(validateOrder({ name: 'مروف', phone: '+213661234567', address: 'الوادي' }), null);
  assert.ok(validateOrder({ name: 'مروف', phone: '0450123456', address: 'الوادي' }));
  assert.ok(validateOrder({ name: '', phone: '0550123456', address: 'x' }));
  assert.ok(validateOrder({ name: 'مروف', phone: '0550123456', address: ' ' }));
});
