// In-app orders + Darna commission (public/js/orders.js, config.js) and the local data layer (store.js).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');
const imp = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);
const catalog = require('../data/catalog.json');

const customer = { name: 'مروف مروف', phone: '0550 12 34 56', wilaya: 'الوادي', address: 'حي النور، الوادي' };

test('commission: default 5% of the item price (× qty), delivery excluded, rounded DZD', async () => {
  const { PLATFORM_COMMISSION_RATE } = await imp('config.js');
  const { commissionFor, buildOrder } = await imp('orders.js');
  assert.equal(PLATFORM_COMMISSION_RATE, 0.05);
  assert.equal(commissionFor(145000), 7250);
  assert.equal(commissionFor(19500, 0.05), 975);
  assert.equal(commissionFor(12345, 0.05), 617); // 617.25 → 617
  assert.equal(commissionFor(100000, 0.08), 8000); // configurable
  assert.equal(commissionFor(0), 0); assert.equal(commissionFor(-5), 0); assert.equal(commissionFor(1000, 2), 0);
  const it = catalog.items.find((i) => i.id === 'sofa-andalous-3p');
  const o = buildOrder({ item: it, color: it.colors[1], qty: 2, customer, now: Date.parse('2026-12-25T10:00:00Z') });
  assert.equal(o.subtotalDzd, 290000); assert.equal(o.deliveryFeeDzd, it.delivery.feeDzd);
  assert.equal(o.totalDzd, 290000 + it.delivery.feeDzd);
  assert.equal(o.commissionDzd, 14500); assert.equal(o.commissionRate, 0.05);
  assert.equal(o.status, 'new'); assert.equal(o.payment, 'COD'); assert.equal(o.paymentLabel, 'الدفع عند الاستلام');
  assert.equal(o.customer.phone, '0550123456'); assert.equal(o.color.name, it.colors[1].name);
  assert.equal(o.shopId, it.shopId); assert.match(o.id, /^DRN-[0-9A-Z]{8}$/);
});

test('phone validation: Algerian mobile 05/06/07 + 8 digits', async () => {
  const { normalizePhone, isValidPhone } = await imp('orders.js');
  for (const ok of ['0550123456', '0661 23 45 67', '07.71.23.45.67', '+213 550 12 34 56', '00213661234567', '0555-12-34-56'])
    assert.ok(isValidPhone(ok), ok);
  for (const bad of ['0450123456', '055012345', '05501234567', '021123456', '', 'abc', '+33612345678', '0850123456'])
    assert.equal(isValidPhone(bad), false, bad);
  assert.equal(normalizePhone('+213 771 23 45 67'), '0771234567');
});

test('order form: Arabic errors for name, phone, wilaya, address, qty, colour', async () => {
  const { validateOrderInput } = await imp('orders.js');
  const colors = [{ name: 'بيج', hex: '#ccc' }];
  assert.equal(validateOrderInput({ ...customer, qty: 1, color: colors[0], colors }), null);
  assert.match(validateOrderInput({ ...customer, name: ' ' }), /الاسم/);
  assert.match(validateOrderInput({ ...customer, phone: '0450123456' }), /الهاتف/);
  assert.match(validateOrderInput({ ...customer, wilaya: 'باريس' }), /الولاية/);
  assert.match(validateOrderInput({ ...customer, wilaya: 'بوسعادة' }) || 'ok', /ok/); // new wilaya 68 (2026)
  assert.match(validateOrderInput({ ...customer, address: '' }), /العنوان/);
  assert.match(validateOrderInput({ ...customer, qty: 0 }), /الكمية/);
  assert.match(validateOrderInput({ ...customer, qty: 11 }), /الكمية/);
  assert.match(validateOrderInput({ ...customer, color: { name: 'أحمر' }, colors }), /اللون/);
});

test('order status: new → confirmed → delivered, cancel rules, final states', async () => {
  const { canTransition, nextStatuses, transition, buildOrder } = await imp('orders.js');
  assert.ok(canTransition('new', 'confirmed', 'shop'));
  assert.ok(!canTransition('new', 'confirmed', 'customer'));
  assert.ok(canTransition('new', 'cancelled', 'customer'));
  assert.ok(!canTransition('confirmed', 'cancelled', 'customer'));
  assert.ok(canTransition('confirmed', 'delivered', 'shop'));
  assert.ok(!canTransition('new', 'delivered', 'shop')); // must be confirmed first
  assert.deepEqual(nextStatuses('delivered', 'shop'), []); assert.deepEqual(nextStatuses('cancelled', 'shop'), []);
  assert.deepEqual(nextStatuses('new', 'shop'), ['confirmed', 'cancelled']);
  const it = catalog.items[0];
  let o = buildOrder({ item: it, color: it.colors?.[0], customer });
  o = transition(o, 'confirmed', 'shop'); o = transition(o, 'delivered', 'shop');
  assert.equal(o.status, 'delivered'); assert.deepEqual(o.history.map((h) => h.status), ['new', 'confirmed', 'delivered']);
  assert.throws(() => transition(o, 'cancelled', 'shop'), /BAD_TRANSITION/);
});

test('commission summary: delivered = owed, new/confirmed = pending, cancelled = nothing', async () => {
  const { commissionSummary } = await imp('orders.js');
  const s = commissionSummary([
    { status: 'delivered', subtotalDzd: 100000, commissionDzd: 5000 },
    { status: 'delivered', subtotalDzd: 20000, commissionDzd: 1000 },
    { status: 'confirmed', subtotalDzd: 40000, commissionDzd: 2000 },
    { status: 'new', subtotalDzd: 10000, commissionDzd: 500 },
    { status: 'cancelled', subtotalDzd: 99999, commissionDzd: 5000 },
  ]);
  assert.equal(s.salesDzd, 120000); assert.equal(s.commissionOwedDzd, 6000); assert.equal(s.netDzd, 114000);
  assert.equal(s.pendingSalesDzd, 50000); assert.equal(s.commissionPendingDzd, 2500);
  assert.deepEqual(s.byStatus, { new: 1, confirmed: 1, delivered: 2, cancelled: 1 }); assert.equal(s.count, 5);
});

test('messages: phone numbers, e-mails and WhatsApp links are hidden so the deal stays in the app', async () => {
  const { maskContacts } = await imp('orders.js');
  assert.deepEqual(maskContacts('هل اللون البيج متوفر؟'), { text: 'هل اللون البيج متوفر؟', masked: false });
  for (const t of ['اتصل بي 0550 12 34 56', 'رقمي +213661234567', 'wa.me/213550123456', 'shop@mail.dz', '07-71-23-45-67']) {
    const r = maskContacts(t); assert.ok(r.masked, t); assert.ok(!/\d{6}/.test(r.text.replace(/\s|-/g, '')), r.text);
  }
});

test('store: order flow, shop dashboard, follow, messages, shop phone never exposed', async () => {
  const { createStore, memoryStorage } = await imp('store.js');
  const cat = JSON.parse(JSON.stringify(catalog)); cat.shops[0].phone = '0550000000';
  const store = createStore({ catalog: cat, storage: memoryStorage(), now: () => Date.parse('2026-12-25T09:00:00Z') });
  const shops = await store.listShops();
  assert.ok(shops.length >= 2 && shops.length <= 3);
  for (const s of shops) { assert.equal(s.phone, undefined); assert.ok(s.productCount > 0); }
  for (const it of cat.items) assert.ok(cat.shops.some((s) => s.id === it.shopId), it.id);
  const sh = shops[0];
  assert.equal((await store.toggleFollow(sh.id)).followers, sh.followers + 1);
  assert.equal(await store.isFollowing(sh.id), true);
  assert.equal((await store.toggleFollow(sh.id)).following, false);
  const it = (await store.shopItems(sh.id))[0];
  const o = await store.placeOrder({ itemId: it.id, color: it.colors?.[0], qty: 1, customer });
  await assert.rejects(store.placeOrder({ itemId: it.id, color: it.colors?.[0], customer: { ...customer, phone: '123' } }), /الهاتف/);
  assert.equal((await store.listOrders()).length, 1);
  assert.equal((await store.listOrders({ shopId: sh.id })).length, 1);
  assert.equal((await store.listOrders({ shopId: 'other' })).length, 0);
  await assert.rejects(store.setStatus(o.id, 'confirmed', 'customer'), /BAD_TRANSITION/);
  await store.setStatus(o.id, 'confirmed', 'shop'); await store.setStatus(o.id, 'delivered', 'shop');
  const sum = await store.summary(sh.id);
  assert.equal(sum.commissionOwedDzd, Math.round(it.priceDzd * 0.05)); assert.equal(sum.salesDzd, it.priceDzd);
  const m = await store.sendMessage(o.id, 'customer', 'رقمي 0661 23 45 67');
  assert.equal(m.masked, true); assert.ok(!m.text.includes('0661'));
  assert.equal((await store.messages(o.id)).length, 1);
  assert.equal((await store.lastCustomer()).phone, '0550123456');
  const mode = await store.setShopMode({ on: true, shopId: sh.id }); assert.deepEqual(mode, await store.getShopMode());
});
