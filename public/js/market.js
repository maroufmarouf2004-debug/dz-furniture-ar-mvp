// دارنا marketplace UI: shops list, shop profile page (FB/IG style), in-app buy flow, «طلباتي»,
// shop dashboard («وضع المحل») with Darna's commission, and one message thread per order.
// All data goes through store.js (localStorage in this demo, a backend later).
import { STATUS_LABELS, nextStatuses, lineTotals, clampQty, validateOrderInput } from './orders.js';
import { MAX_QTY } from './config.js';
import { WILAYAS } from './wilayas.js';

const ACTION_LABELS = { confirmed: '✅ تأكيد الطلب', delivered: '📦 تم التوصيل', cancelled: '✖ إلغاء' };
const STEPS = ['new', 'confirmed', 'delivered'];

export function createMarket(ctx) {
  const { store, $, esc, fmtDzd, toast, showView, previewInRoom, items } = ctx;
  const itemById = (id) => items().find((i) => i.id === id);
  const stars = (n) => { const r = Math.round(n); return '★★★★★'.slice(0, r) + '☆☆☆☆☆'.slice(0, 5 - r); };
  const dateAr = (iso) => { try { return new Intl.DateTimeFormat('ar-DZ', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)); } catch { return String(iso).slice(0, 10); } };
  const timeAr = (iso) => { try { return new Intl.DateTimeFormat('ar-DZ', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); } catch { return iso; } };
  const logo = (s, cls = '') => `<span class="sp-logo ${cls}" style="--c:${esc(s.logo?.color || '#c9a96e')}">${esc(s.logo?.letter || s.name[0])}</span>`;
  const badge = (s) => (s.verified ? '<span class="verified" title="شارة توثيق — تجريبية">✔ موثّق</span>' : '<span class="verified pending" title="شارة توثيق — تجريبية">قيد التوثيق</span>');
  const statusChip = (st) => `<span class="st st-${st}">${STATUS_LABELS[st]}</span>`;
  let mode = { on: false, shopId: '' };
  let currentShop = null, ordersFilter = '';

  async function loadMode() { mode = await store.getShopMode(); return mode; }

  // ---------------- shops list / explore ----------------
  async function renderShops() {
    const q = ($('shopSearch')?.value || '').trim();
    const list = (await store.listShops()).filter((s) => !q || s.name.includes(q) || s.wilaya.includes(q) || s.bio.includes(q));
    const box = $('shopsList'); box.innerHTML = '';
    for (const s of list) {
      const following = await store.isFollowing(s.id), followers = await store.followers(s.id);
      const el = document.createElement('article');
      el.className = 'shop-card glass';
      el.innerHTML = `
        <div class="sc-cover" style="background-image:url('${esc(s.cover)}')"></div>
        <div class="sc-body">
          ${logo(s, 'sm')}
          <div class="sc-main">
            <h3>${esc(s.name)} ${badge(s)}</h3>
            <p class="muted small">📍 ${esc(s.wilaya)} · ${s.productCount} منتجات · <span class="stars">★ ${s.rating.stars || '–'}</span> · ${followers} متابع</p>
          </div>
          <button type="button" class="btn ${following ? 'ghost' : 'secondary'} small sc-follow">${following ? 'متابَع ✓' : '+ متابعة'}</button>
        </div>`;
      el.onclick = (e) => { if (!e.target.closest('.sc-follow')) openShop(s.id); };
      el.querySelector('.sc-follow').onclick = async () => { await store.toggleFollow(s.id); renderShops(); };
      box.appendChild(el);
    }
    if (!list.length) box.innerHTML = '<p class="muted">لا توجد محلات مطابقة.</p>';
  }

  // ---------------- shop profile page ----------------
  async function openShop(id, tab = 'products') {
    const s = await store.getShop(id); if (!s) return toast('المحل غير موجود');
    currentShop = s;
    showView('shop');
    await renderShop(tab);
  }

  async function renderShop(tab = 'products') {
    const s = currentShop; if (!s) return;
    const following = await store.isFollowing(s.id), followers = await store.followers(s.id);
    const page = $('shopPage');
    page.innerHTML = `
      <button type="button" class="btn ghost small sp-back" id="spBack">→ المحلات</button>
      <div class="sp-cover" style="background-image:url('${esc(s.cover)}')"></div>
      <div class="sp-head">
        ${logo(s)}
        <div class="sp-title">
          <h2>${esc(s.name)} ${badge(s)}</h2>
          <p class="muted small" dir="rtl">@<span dir="ltr">${esc(s.handle)}</span> · منذ ${esc(s.since)}</p>
        </div>
      </div>
      <p class="sp-bio">${esc(s.bio)}</p>
      <p class="muted small sp-addr">📍 ${esc(s.address)}</p>
      <div class="sp-stats">
        <div><b>${s.productCount}</b><span>منتجات</span></div>
        <div><b id="spFollowers">${followers}</b><span>متابع</span></div>
        <div><b>★ ${s.rating.stars || '–'}</b><span>${s.rating.count} تقييمات</span></div>
      </div>
      <div class="sp-actions">
        <button type="button" class="btn ${following ? 'ghost' : 'primary'}" id="spFollow">${following ? 'متابَع ✓' : '+ متابعة'}</button>
        <button type="button" class="btn secondary" id="spMsg">💬 مراسلة المحل</button>
      </div>
      <p class="sp-privacy small">🔒 رقم هاتف المحل لا يظهر — الشراء والتواصل يتمّان داخل دارنا (رسائل الطلب)، لحمايتك وحماية المحل.</p>
      <div class="sp-tabs" role="tablist">
        <button type="button" role="tab" data-tab="products">المنتجات</button>
        <button type="button" role="tab" data-tab="posts">المنشورات</button>
        <button type="button" role="tab" data-tab="reviews">التقييمات</button>
      </div>
      <div id="spPanel" class="sp-panel"></div>`;
    $('spBack').onclick = () => showView('shops');
    $('spFollow').onclick = async () => { await store.toggleFollow(s.id); renderShop(tab); };
    $('spMsg').onclick = async () => {
      const mine = (await store.listOrders()).find((o) => o.shopId === s.id);
      if (mine) openOrder(mine.id, { focusChat: true });
      else toast('المراسلة متاحة بعد الطلب: اختر قطعة واضغط «شراء»، ثم تواصل مع المحل في صفحة الطلب.', 5000);
    };
    page.querySelectorAll('.sp-tabs button').forEach((b) => { b.classList.toggle('active', b.dataset.tab === tab); b.onclick = () => renderShop(b.dataset.tab); });
    const panel = $('spPanel');
    if (tab === 'products') {
      const list = await store.shopItems(s.id);
      panel.innerHTML = `<div class="sp-grid">${list.map((it) => `
        <article class="sp-item" data-id="${esc(it.id)}">
          <div class="sp-item-img"><img src="${esc(it.cutout || it.image)}" alt="${esc(it.name)}" loading="lazy" /></div>
          <h4>${esc(it.name)}</h4>
          <span class="price">${fmtDzd(it.priceDzd)}</span>
          <div class="sp-item-actions"><button type="button" class="btn secondary small" data-act="room">🏠 في غرفتي</button><button type="button" class="btn primary small" data-act="buy">شراء</button></div>
        </article>`).join('')}</div>`;
      panel.querySelectorAll('.sp-item').forEach((el) => {
        const it = itemById(el.dataset.id);
        el.onclick = (e) => { if (e.target.closest('[data-act="buy"]')) return openBuy(it); previewInRoom(it); };
      });
    } else if (tab === 'posts') {
      const html = [];
      for (const p of s.posts || []) {
        const liked = await store.isLiked(p.id);
        const it = items().find((i) => i.image === p.image && i.shopId === s.id);
        html.push(`<article class="post glass" data-id="${esc(p.id)}">
          <header>${logo(s, 'xs')}<div><b>${esc(s.name)}</b><span class="muted small">${dateAr(p.date)}</span></div></header>
          <img src="${esc(p.image)}" alt="" loading="lazy" />
          <div class="post-actions"><button type="button" class="like ${liked ? 'on' : ''}">${liked ? '♥' : '♡'} <span>${p.likes + (liked ? 1 : 0)}</span></button>
            ${it ? `<button type="button" class="btn ghost small" data-item="${esc(it.id)}">🏠 جرّبها في غرفتي</button>` : ''}</div>
          <p>${esc(p.caption)}</p></article>`);
      }
      panel.innerHTML = html.join('') || '<p class="muted">لا توجد منشورات بعد.</p>';
      panel.querySelectorAll('.post').forEach((el) => {
        el.querySelector('.like').onclick = async () => { await store.toggleLike(el.dataset.id); renderShop('posts'); };
        const b = el.querySelector('[data-item]'); if (b) b.onclick = () => previewInRoom(itemById(b.dataset.item));
      });
    } else {
      const r = s.reviews || [];
      panel.innerHTML = `<div class="rv-sum glass"><b>${s.rating.stars || '–'}</b><span class="stars">${stars(s.rating.stars)}</span><span class="muted small">${r.length} تقييمات (تجريبية)</span></div>
        ${r.map((x) => `<div class="review"><div><b>${esc(x.name)}</b> <span class="stars">${stars(x.stars)}</span></div><p>${esc(x.text)}</p><span class="muted small">${dateAr(x.date)}</span></div>`).join('')}
        <p class="muted small">التقييم متاح للزبائن بعد استلام الطلب (في النسخة القادمة مع الخادم).</p>`;
    }
  }

  // ---------------- buy (in-app order) ----------------
  const buy = { item: null, color: null, qty: 1 };
  async function openBuy(it) {
    if (!it) return;
    buy.item = it; buy.qty = 1; buy.color = it.colors?.[0] || null;
    const shop = await store.getShop(it.shopId);
    $('bsImg').src = it.cutout || it.image || ''; $('bsImg').alt = it.name;
    $('bsName').textContent = it.name;
    $('bsShop').innerHTML = shop ? `<button type="button" class="link-btn" id="bsShopLink">${esc(shop.name)} ${shop.verified ? '✔' : ''}</button> · ${esc(shop.wilaya)}` : esc(it.shop);
    if ($('bsShopLink')) $('bsShopLink').onclick = () => { $('buySheet').close(); openShop(shop.id); };
    const cbox = $('bsColors');
    cbox.innerHTML = (it.colors || []).map((c, i) => `<button type="button" class="color-chip${i === 0 ? ' on' : ''}" data-i="${i}"><i style="background:${esc(c.hex)}"></i>${esc(c.name)}</button>`).join('');
    $('bsColorsWrap').classList.toggle('hidden', !it.colors?.length);
    cbox.querySelectorAll('.color-chip').forEach((b) => (b.onclick = () => { buy.color = it.colors[+b.dataset.i]; cbox.querySelectorAll('.color-chip').forEach((x) => x.classList.toggle('on', x === b)); }));
    $('bsPay').textContent = `التوصيل ${it.delivery.days} · ${it.delivery.assembly}`;
    $('bsError').textContent = '';
    const me = await store.lastCustomer();
    if (me) { $('bsCustName').value ||= me.name; $('bsPhone').value ||= me.phone; $('bsWilaya').value ||= me.wilaya; $('bsAddress').value ||= me.address; }
    syncBuy();
    $('buySheet').showModal();
  }
  function syncBuy() {
    const t = lineTotals(buy.item, buy.qty);
    $('bsQty').textContent = t.qty;
    $('bsPrice').textContent = t.qty > 1 ? `${fmtDzd(t.unit)} × ${t.qty}` : fmtDzd(t.unit);
    $('bsDelivery').textContent = fmtDzd(t.delivery);
    $('bsTotal').textContent = fmtDzd(t.total);
    $('bsMinus').disabled = t.qty <= 1; $('bsPlus').disabled = t.qty >= MAX_QTY;
  }
  async function confirmBuy() {
    const customer = { name: $('bsCustName').value, phone: $('bsPhone').value, wilaya: $('bsWilaya').value, address: $('bsAddress').value };
    const err = validateOrderInput({ ...customer, qty: buy.qty, color: buy.color, colors: buy.item.colors });
    if (err) { $('bsError').textContent = err; return; }
    try {
      const order = await store.placeOrder({ itemId: buy.item.id, color: buy.color, qty: buy.qty, customer });
      $('buySheet').close();
      toast(`✅ تم إرسال طلبك ${order.id} إلى ${order.shopName} — ${fmtDzd(order.totalDzd)} عند الاستلام`, 5000);
      refreshOrdersBadge();
      openOrder(order.id);
    } catch (e) { $('bsError').textContent = e.message; }
  }
  function bindBuy() {
    const sel = $('bsWilaya');
    sel.add(new Option('اختر الولاية', ''));
    WILAYAS.forEach((w, i) => sel.add(new Option(`${String(i + 1).padStart(2, '0')} - ${w}`, w)));
    $('bsMinus').onclick = () => { buy.qty = clampQty(buy.qty - 1); syncBuy(); };
    $('bsPlus').onclick = () => { buy.qty = clampQty(buy.qty + 1); syncBuy(); };
    $('bsConfirm').onclick = confirmBuy;
  }

  // ---------------- orders: customer «طلباتي» / shop dashboard ----------------
  async function renderOrders() {
    await loadMode();
    const page = $('ordersPage');
    if (mode.on) return renderDashboard(page);
    const list = await store.listOrders();
    page.innerHTML = `<div class="panel-head"><h2>طلباتي</h2><span class="muted small">${list.length} طلب</span></div>
      ${list.length ? '' : `<div class="glass panel empty"><p>لا توجد طلبات بعد.</p><p class="muted small">اختر قطعة من الكتالوج أو من صفحة محل واضغط «شراء» — الدفع عند الاستلام.</p><button type="button" class="btn primary" id="toShops">تصفّح المحلات</button></div>`}
      <div class="order-list">${list.map(orderCard).join('')}</div>`;
    if ($('toShops')) $('toShops').onclick = () => showView('shops');
    page.querySelectorAll('.order-card').forEach((el) => (el.onclick = () => openOrder(el.dataset.id)));
  }
  function orderCard(o, shopSide = false) {
    return `<article class="order-card glass" data-id="${esc(o.id)}">
      <img src="${esc(o.itemImage)}" alt="" />
      <div class="oc-main">
        <div class="oc-top"><b>${esc(o.itemName)}</b>${statusChip(o.status)}</div>
        <p class="muted small">${o.color ? `<i class="dot" style="background:${esc(o.color.hex)}"></i>${esc(o.color.name)} · ` : ''}الكمية ${o.qty} · <b class="gold">${fmtDzd(o.totalDzd)}</b></p>
        <p class="muted small">${shopSide ? `👤 ${esc(o.customer.name)} · ${esc(o.customer.wilaya)}` : `🏬 ${esc(o.shopName)}`} · <span dir="ltr">${esc(o.id)}</span> · ${timeAr(o.createdAt)}</p>
      </div></article>`;
  }

  async function renderDashboard(page) {
    const shop = await store.getShop(mode.shopId);
    const s = await store.summary(mode.shopId);
    const all = await store.listOrders({ shopId: mode.shopId });
    const list = ordersFilter ? all.filter((o) => o.status === ordersFilter) : all;
    const pct = Math.round(s.rate * 1000) / 10;
    page.innerHTML = `
      <div class="dash-head">${logo(shop, 'sm')}<div><h2>لوحة المحل</h2><p class="muted small">${esc(shop.name)} · وضع المحل (تجريبي)</p></div></div>
      <div class="stats-grid">
        <div class="stat glass"><span>طلبات جديدة</span><b>${s.byStatus.new}</b></div>
        <div class="stat glass"><span>مؤكدة قيد التوصيل</span><b>${s.byStatus.confirmed}</b></div>
        <div class="stat glass"><span>المبيعات (تم التوصيل)</span><b>${fmtDzd(s.salesDzd)}</b></div>
        <div class="stat glass gold-stat"><span>عمولة دارنا المستحقة (${pct}%)</span><b>${fmtDzd(s.commissionOwedDzd)}</b></div>
        <div class="stat glass"><span>صافي المحل</span><b>${fmtDzd(s.netDzd)}</b></div>
        <div class="stat glass"><span>عمولة متوقعة (طلبات جارية)</span><b>${fmtDzd(s.commissionPendingDzd)}</b></div>
      </div>
      <p class="muted small">العمولة ${pct}% من سعر القطعة فقط (بدون التوصيل)، تُحتسب عند «تم التوصيل». الطلبات الملغاة بدون عمولة.</p>
      <div class="chips" id="ordFilter">${['', 'new', 'confirmed', 'delivered', 'cancelled'].map((k) => `<button type="button" data-k="${k}" class="${ordersFilter === k ? 'on' : ''}">${k ? STATUS_LABELS[k] : 'الكل'} <small>${k ? s.byStatus[k] : s.count}</small></button>`).join('')}</div>
      <div class="order-list">${list.map((o) => `<div class="dash-order">${orderCard(o, true)}
        <div class="do-actions">${nextStatuses(o.status, 'shop').map((to) => `<button type="button" class="btn ${to === 'cancelled' ? 'ghost' : 'primary'} small" data-id="${esc(o.id)}" data-to="${to}">${ACTION_LABELS[to]}</button>`).join('')}
          <button type="button" class="btn secondary small" data-chat="${esc(o.id)}">💬 رسائل</button>
          <span class="muted small">عمولة: ${fmtDzd(o.commissionDzd)}</span></div></div>`).join('') || '<p class="muted">لا توجد طلبات هنا بعد. اطلب قطعة من هذا المحل (بإيقاف وضع المحل) لتجربة اللوحة.</p>'}</div>`;
    page.querySelectorAll('#ordFilter button').forEach((b) => (b.onclick = () => { ordersFilter = b.dataset.k; renderOrders(); }));
    page.querySelectorAll('[data-to]').forEach((b) => (b.onclick = () => changeStatus(b.dataset.id, b.dataset.to, 'shop')));
    page.querySelectorAll('[data-chat]').forEach((b) => (b.onclick = () => openOrder(b.dataset.chat, { focusChat: true })));
    page.querySelectorAll('.order-card').forEach((el) => (el.onclick = () => openOrder(el.dataset.id)));
  }

  async function changeStatus(id, to, by) {
    if (to === 'cancelled' && !confirm('إلغاء هذا الطلب؟')) return;
    try {
      const o = await store.setStatus(id, to, by);
      toast(`الطلب ${o.id}: ${STATUS_LABELS[o.status]}`);
      if ($('orderSheet').open) openOrder(id);
      renderOrders(); refreshOrdersBadge();
    } catch { toast('لا يمكن تغيير حالة هذا الطلب.'); }
  }

  // ---------------- order sheet (details + status + messages) ----------------
  async function openOrder(id, { focusChat = false } = {}) {
    await loadMode();
    const o = await store.getOrder(id); if (!o) return;
    const role = mode.on && mode.shopId === o.shopId ? 'shop' : 'customer';
    const msgs = await store.messages(id);
    const idx = o.status === 'cancelled' ? -1 : STEPS.indexOf(o.status);
    $('osBody').innerHTML = `
      <div class="os-head"><div><h2>طلب <span dir="ltr">${esc(o.id)}</span></h2><p class="muted small">${timeAr(o.createdAt)} · ${role === 'shop' ? 'أنت: المحل' : 'أنت: الزبون'}</p></div>${statusChip(o.status)}</div>
      <div class="os-item"><img src="${esc(o.itemImage)}" alt="" /><div><b>${esc(o.itemName)}</b><p class="muted small">🏬 ${esc(o.shopName)}</p></div></div>
      <ol class="timeline ${o.status === 'cancelled' ? 'cancelled' : ''}">${STEPS.map((st, i) => `<li class="${i <= idx ? 'done' : ''}">${STATUS_LABELS[st]}</li>`).join('')}${o.status === 'cancelled' ? '<li class="x">ملغى</li>' : ''}</ol>
      <dl class="bs-sum">
        ${o.color ? `<dt>اللون</dt><dd><i class="dot" style="background:${esc(o.color.hex)}"></i>${esc(o.color.name)}</dd>` : ''}
        <dt>الكمية</dt><dd>${o.qty}</dd>
        <dt>السعر</dt><dd>${fmtDzd(o.subtotalDzd)}</dd>
        <dt>التوصيل</dt><dd>${fmtDzd(o.deliveryFeeDzd)} · ${esc(o.deliveryDays)}</dd>
        <dt class="total">المجموع</dt><dd class="total">${fmtDzd(o.totalDzd)}</dd>
        <dt>الدفع</dt><dd>${esc(o.paymentLabel)}</dd>
        <dt>التسليم</dt><dd>${esc(o.customer.name)} · ${esc(o.customer.wilaya)} · ${esc(o.customer.address)}${role === 'shop' ? ` · <span dir="ltr">${esc(o.customer.phone)}</span>` : ''}</dd>
        ${role === 'shop' ? `<dt>عمولة دارنا</dt><dd>${fmtDzd(o.commissionDzd)} (${Math.round(o.commissionRate * 1000) / 10}%)</dd>` : ''}
      </dl>
      <div class="actions os-actions">${nextStatuses(o.status, role).map((to) => `<button type="button" class="btn ${to === 'cancelled' ? 'ghost' : 'primary'} small" data-to="${to}">${role === 'customer' && to === 'cancelled' ? '✖ إلغاء طلبي' : ACTION_LABELS[to]}</button>`).join('')}</div>
      <h3 class="os-chat-title">💬 الرسائل مع ${role === 'shop' ? 'الزبون' : 'المحل'}</h3>
      <div class="chat" id="osChat">${msgs.map((m) => `<div class="msg ${m.from === role ? 'me' : 'them'}"><p>${esc(m.text)}</p><span>${m.from === 'shop' ? 'المحل' : 'الزبون'} · ${timeAr(m.at)}</span></div>`).join('') || '<p class="muted small center">لا رسائل بعد. اسأل عن اللون، المقاس أو موعد التوصيل.</p>'}</div>
      <div class="chat-row"><input type="text" id="osMsg" placeholder="اكتب رسالة…" maxlength="600" /><button type="button" class="btn primary small" id="osSend">إرسال</button></div>
      <p class="muted small">🔒 أرقام الهواتف والروابط الخارجية تُخفى تلقائياً في الرسائل — الطلب يبقى داخل دارنا.</p>`;
    $('osBody').querySelectorAll('.os-actions [data-to]').forEach((b) => (b.onclick = () => changeStatus(o.id, b.dataset.to, role)));
    const send = async () => {
      const t = $('osMsg').value; if (!t.trim()) return;
      const m = await store.sendMessage(o.id, role, t);
      if (m.masked) toast('🔒 أُخفي رقم هاتف أو رابط من رسالتك — التواصل يبقى داخل دارنا.', 4000);
      openOrder(o.id, { focusChat: true });
    };
    $('osSend').onclick = send;
    $('osMsg').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } };
    if (!$('orderSheet').open) $('orderSheet').showModal();
    const chat = $('osChat'); chat.scrollTop = chat.scrollHeight;
    if (focusChat) setTimeout(() => { chat.scrollIntoView({ block: 'nearest' }); $('osMsg').focus(); }, 60);
  }

  async function refreshOrdersBadge() {
    await loadMode();
    const list = await store.listOrders(mode.on ? { shopId: mode.shopId } : {});
    const n = mode.on ? list.filter((o) => o.status === 'new').length : list.filter((o) => o.status === 'new' || o.status === 'confirmed').length;
    const b = $('ordersCount'); b.textContent = n; b.classList.toggle('hidden', !n);
    $('ordersTabLabel').textContent = mode.on ? 'لوحة المحل' : 'طلباتي';
    $('shopModeBadge').classList.toggle('hidden', !mode.on);
  }

  return { renderShops, openShop, openBuy, bindBuy, renderOrders, openOrder, refreshOrdersBadge, loadMode, get mode() { return mode; } };
}
