// In-app orders (pure rules, no storage, no DOM) — shared by the app and the Node tests.
// Every sale goes through دارنا so the platform commission can be charged on each piece.
import { PLATFORM_COMMISSION_RATE, PAYMENT_METHOD, MAX_QTY } from './config.js';
import { WILAYAS } from './wilayas.js';

export const ORDER_STATUS = Object.freeze({ NEW: 'new', CONFIRMED: 'confirmed', DELIVERED: 'delivered', CANCELLED: 'cancelled' });
export const STATUS_LABELS = Object.freeze({ new: 'جديد', confirmed: 'مؤكد', delivered: 'تم التوصيل', cancelled: 'ملغى' });

/** Allowed moves: who may do them. Delivered and cancelled are final. */
const TRANSITIONS = Object.freeze({
  new: { confirmed: ['shop'], cancelled: ['shop', 'customer'] },
  confirmed: { delivered: ['shop'], cancelled: ['shop'] },
  delivered: {},
  cancelled: {},
});
export function canTransition(from, to, by = 'shop') { return !!TRANSITIONS[from]?.[to]?.includes(by); }
export function nextStatuses(from, by = 'shop') { return Object.keys(TRANSITIONS[from] || {}).filter((to) => canTransition(from, to, by)); }

/** Returns a NEW order object with the status changed and a history entry; throws on a forbidden move. */
export function transition(order, to, by = 'shop', at = new Date().toISOString()) {
  if (!canTransition(order?.status, to, by)) {
    const e = new Error('BAD_TRANSITION'); e.from = order?.status; e.to = to; e.by = by; throw e;
  }
  return { ...order, status: to, updatedAt: at, history: [...(order.history || []), { status: to, at, by }] };
}

/** Platform commission in whole DZD (rounded) on the item price × qty — delivery excluded. */
export function commissionFor(subtotalDzd, rate = PLATFORM_COMMISSION_RATE) {
  const s = Number(subtotalDzd) || 0, r = Number(rate);
  if (!(s > 0) || !(r >= 0) || r > 1) return 0;
  return Math.round(s * r);
}

/** Algerian mobile: 05/06/07 + 8 digits; accepts spaces, dots, dashes, +213 / 00213. → normalized "0XXXXXXXXX" or null. */
export function normalizePhone(phone) {
  const p = String(phone ?? '').replace(/[\s.()-]/g, '').replace(/^\+213/, '0').replace(/^00213/, '0');
  return /^0[567]\d{8}$/.test(p) ? p : null;
}
export const isValidPhone = (phone) => normalizePhone(phone) !== null;

export function lineTotals(item, qty = 1) {
  const q = clampQty(qty);
  const unit = Number(item?.priceDzd) || 0;
  const delivery = Number(item?.delivery?.feeDzd) || 0;
  const subtotal = unit * q;
  return { qty: q, unit, subtotal, delivery, total: subtotal + delivery };
}
export const clampQty = (q) => Math.min(MAX_QTY, Math.max(1, Math.round(Number(q) || 1)));

/** Arabic error for the order form, or null. */
export function validateOrderInput({ name, phone, wilaya, address, qty = 1, color, colors } = {}) {
  if (String(name || '').trim().length < 2) return 'أدخل الاسم الكامل.';
  if (!isValidPhone(phone)) return 'رقم الهاتف غير صحيح: 05 أو 06 أو 07 ثم 8 أرقام (مثال: 0550 12 34 56).';
  if (!WILAYAS.includes(String(wilaya || ''))) return 'اختر الولاية.';
  if (String(address || '').trim().length < 3) return 'أدخل العنوان (البلدية / الحي).';
  const q = Number(qty);
  if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) return `الكمية من 1 إلى ${MAX_QTY}.`;
  if (colors?.length && !colors.some((c) => c.name === color?.name)) return 'اختر اللون.';
  return null;
}

export function newOrderId(now = Date.now(), rnd = Math.random) {
  return `DRN-${now.toString(36).toUpperCase().slice(-5)}${Math.floor(rnd() * 46656).toString(36).toUpperCase().padStart(3, '0')}`;
}

/** Builds the order record (status «جديد») — throws Error(arabicMessage) on invalid input. */
export function buildOrder({ item, shop, color, qty = 1, customer, rate = PLATFORM_COMMISSION_RATE, now = Date.now(), id }) {
  if (!item?.id) throw new Error('القطعة غير معروفة.');
  const err = validateOrderInput({ ...customer, qty: Number(qty), color, colors: item.colors });
  if (err) throw new Error(err);
  const t = lineTotals(item, qty), at = new Date(now).toISOString();
  return {
    id: id || newOrderId(now),
    itemId: item.id, itemName: item.name, itemImage: item.cutout || item.image || '',
    shopId: item.shopId || shop?.id || '', shopName: shop?.name || item.shop || '',
    color: color ? { name: color.name, hex: color.hex } : null,
    qty: t.qty, unitPriceDzd: t.unit, subtotalDzd: t.subtotal, deliveryFeeDzd: t.delivery, totalDzd: t.total,
    deliveryDays: item.delivery?.days || '',
    customer: { name: customer.name.trim(), phone: normalizePhone(customer.phone), wilaya: customer.wilaya, address: customer.address.trim() },
    payment: PAYMENT_METHOD.code, paymentLabel: PAYMENT_METHOD.label,
    status: ORDER_STATUS.NEW, createdAt: at, updatedAt: at, history: [{ status: ORDER_STATUS.NEW, at, by: 'customer' }],
    commissionRate: rate, commissionDzd: commissionFor(t.subtotal, rate),
  };
}

/**
 * Shop dashboard numbers. Delivered orders = sales made, commission owed to دارنا;
 * new + confirmed = pending (expected) — cancelled orders count for nothing.
 */
export function commissionSummary(orders = [], rate = PLATFORM_COMMISSION_RATE) {
  const s = { count: 0, byStatus: { new: 0, confirmed: 0, delivered: 0, cancelled: 0 }, salesDzd: 0, commissionOwedDzd: 0, pendingSalesDzd: 0, commissionPendingDzd: 0, netDzd: 0, rate };
  for (const o of orders) {
    s.count++; s.byStatus[o.status] = (s.byStatus[o.status] || 0) + 1;
    const c = Number.isFinite(o.commissionDzd) ? o.commissionDzd : commissionFor(o.subtotalDzd, rate);
    if (o.status === 'delivered') { s.salesDzd += o.subtotalDzd; s.commissionOwedDzd += c; }
    else if (o.status === 'new' || o.status === 'confirmed') { s.pendingSalesDzd += o.subtotalDzd; s.commissionPendingDzd += c; }
  }
  s.netDzd = s.salesDzd - s.commissionOwedDzd;
  return s;
}

/**
 * Hides phone numbers / e-mails / WhatsApp links typed in order messages, so the deal stays in the app
 * (the platform fee is charged on in-app orders). → { text, masked }
 */
export function maskContacts(text) {
  let masked = false;
  const hide = () => { masked = true; return '[مخفي]'; };
  let t = String(text ?? '');
  t = t.replace(/(?:\+|00)?(?:213[\s.-]?)?0?[567](?:[\s.-]?\d){8}/g, hide);
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, hide);
  t = t.replace(/\b(?:https?:\/\/)?(?:wa\.me|api\.whatsapp\.com|m\.me|t\.me)\/\S*/gi, hide);
  return { text: t, masked };
}
