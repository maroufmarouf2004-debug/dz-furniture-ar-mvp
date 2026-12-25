// دارنا data layer — the ONLY module the UI talks to for shops, follows, orders and order messages.
// This demo keeps everything on the phone (localStorage). Every method is async and returns plain
// JSON, so a real backend (Supabase / Firebase / own API) can replace LocalAdapter without touching
// the UI: implement the same methods (see RemoteAdapter sketch at the end) and pass it to createStore.
//
// Rules that MUST move server-side with a real backend: the commission rate, order status changes
// (only the shop may confirm / deliver), and hiding the shop's phone number from customers.
import { PLATFORM_COMMISSION_RATE } from './config.js';
import { buildOrder, transition, commissionSummary, maskContacts, newOrderId } from './orders.js';

const K = { orders: 'darna-orders', msgs: 'darna-messages', follows: 'darna-follows', mode: 'darna-shop-mode', likes: 'darna-likes', me: 'darna-customer' };

export function memoryStorage() { // for tests / no localStorage
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

class LocalAdapter {
  constructor(storage) { this.s = storage; }
  read(k, def) { try { const v = this.s.getItem(k); return v ? JSON.parse(v) : def; } catch { return def; } }
  write(k, v) { this.s.setItem(k, JSON.stringify(v)); }
}

/**
 * @param {object} o
 * @param {object} o.catalog   data/catalog.json ({ items, shops })
 * @param {Storage} [o.storage] localStorage-like
 * @param {number} [o.rate]    platform commission (config.js)
 */
export function createStore({ catalog, storage = globalThis.localStorage || memoryStorage(), rate = PLATFORM_COMMISSION_RATE, now = () => Date.now() } = {}) {
  const db = new LocalAdapter(storage);
  const shops = (catalog?.shops || []).map((s) => ({ ...s }));
  const items = catalog?.items || [];
  const shopOf = (id) => shops.find((s) => s.id === id) || null;
  // public view of a shop: never the phone (deals must stay in the app)
  const pub = (s) => { if (!s) return null; const { phone, privatePhone, ...rest } = s; return { ...rest, productCount: items.filter((i) => i.shopId === s.id).length, rating: ratingOf(s) }; };
  const ratingOf = (s) => { const r = s.reviews || []; return r.length ? { stars: Math.round((r.reduce((a, b) => a + b.stars, 0) / r.length) * 10) / 10, count: r.length } : { stars: 0, count: 0 }; };
  const orders = () => db.read(K.orders, []);
  const saveOrders = (list) => db.write(K.orders, list.slice(-200));

  return {
    rate,
    // ---------- shops ----------
    async listShops() { return shops.map(pub); },
    async getShop(id) { return pub(shopOf(id)); },
    async shopItems(id) { return items.filter((i) => i.shopId === id); },
    async isFollowing(id) { return !!db.read(K.follows, {})[id]; },
    async followers(id) { const s = shopOf(id); return (s?.followers || 0) + (db.read(K.follows, {})[id] ? 1 : 0); },
    async toggleFollow(id) {
      const f = db.read(K.follows, {}); f[id] = !f[id]; if (!f[id]) delete f[id]; db.write(K.follows, f);
      return { following: !!f[id], followers: await this.followers(id) };
    },
    async isLiked(postId) { return !!db.read(K.likes, {})[postId]; },
    async toggleLike(postId) { const l = db.read(K.likes, {}); l[postId] = !l[postId]; if (!l[postId]) delete l[postId]; db.write(K.likes, l); return !!l[postId]; },

    // ---------- orders ----------
    async placeOrder({ itemId, color, qty, customer }) {
      const item = items.find((i) => i.id === itemId);
      const list = orders();
      let order = buildOrder({ item, shop: shopOf(item?.shopId), color, qty, customer, rate, now: now() });
      while (list.some((o) => o.id === order.id)) order = { ...order, id: newOrderId(now()) };
      saveOrders([...list, order]);
      db.write(K.me, order.customer);
      return order;
    },
    async lastCustomer() { return db.read(K.me, null); },
    /** customer's own orders (this phone) — or one shop's incoming orders with { shopId } */
    async listOrders({ shopId } = {}) {
      const list = orders().slice().reverse();
      return shopId ? list.filter((o) => o.shopId === shopId) : list;
    },
    async getOrder(id) { return orders().find((o) => o.id === id) || null; },
    async setStatus(id, to, by) {
      const list = orders(); const i = list.findIndex((o) => o.id === id);
      if (i < 0) throw new Error('NOT_FOUND');
      list[i] = transition(list[i], to, by, new Date(now()).toISOString());
      saveOrders(list);
      return list[i];
    },
    async summary(shopId) { return commissionSummary(orders().filter((o) => o.shopId === shopId), rate); },

    // ---------- order messages (one thread per order) ----------
    async messages(orderId) { return db.read(K.msgs, {})[orderId] || []; },
    async sendMessage(orderId, from, text) {
      const clean = String(text || '').trim().slice(0, 600);
      if (!clean) throw new Error('EMPTY');
      if (!orders().some((o) => o.id === orderId)) throw new Error('NOT_FOUND');
      const { text: safe, masked } = maskContacts(clean);
      const all = db.read(K.msgs, {});
      const msg = { from, text: safe, masked, at: new Date(now()).toISOString() };
      all[orderId] = [...(all[orderId] || []), msg].slice(-100);
      db.write(K.msgs, all);
      return msg;
    },

    // ---------- demo «وضع المحل» (a real app = shop owner account + login) ----------
    async getShopMode() { return db.read(K.mode, { on: false, shopId: shops[0]?.id || '' }); },
    async setShopMode(m) { const v = { on: !!m.on, shopId: shopOf(m.shopId) ? m.shopId : (shops[0]?.id || '') }; db.write(K.mode, v); return v; },
  };
}

// RemoteAdapter sketch (not used in the demo): with Supabase, tables shops / shop_private(phone) /
// orders / order_messages / follows, row-level security so a customer sees only their orders and a
// shop only its own, the commission computed by a database trigger from a settings row, and status
// changes through an RPC that enforces orders.js TRANSITIONS.
