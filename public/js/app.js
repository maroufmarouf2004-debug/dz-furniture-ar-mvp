import { api, getApiBase, setApiBase, getPhotoroomKey, setPhotoroomKey, clearPhotoroomKey, testPhotoroomKey, photoroomErrorAr, isSandboxKey, getMode,
  getGeminiKey, setGeminiKey, clearGeminiKey, testGeminiKeyNow, geminiErrorAr, enhanceMaxRealism,
  getMaxRealismProvider, setMaxRealismProvider, getProductLock, setProductLock, maxRealismAvailable, maxRealismErrorAr } from './api.js';
import { Viewer3D } from './viewer3d.js';
import { RoomStager } from './staging.js';
import { CameraMode } from './camera.js';
import { evaluateFit, FIT_LABELS, FloorPlan, loadRoom, saveRoom, roomWallWidth } from './roomfit.js';
import { PiecePicker } from './picker.js';
import { tagAnchor, coveredByBefore, bakePriceTag } from './pricetag.js';
import { createStore } from './store.js';
import { createMarket } from './market.js';
import { RoomEraser } from './eraser.js';
import { eraseWithPhotoroom, eraseWithGemini, eraseErrorAr } from './erase-ai.js';

const $ = (id) => document.getElementById(id);
const fmtDzd = (n) => new Intl.NumberFormat('fr-DZ').format(n) + ' دج';
const SAMPLE_ROOM_WALL_CM = 480;
const ICONS = { sofa: '🛋️', table: '☕', wardrobe: '🚪', bedroom: '🛏️', desk: '🖥️', storage: '📺' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { catalog: null, items: [], selected: null, config: null, quota: null, room: loadRoom(), thumbs: {}, view: 'catalog' };
let viewer, stager, camera, plan, picker, store, market, eraser;

async function init() {
  viewer = new Viewer3D($('threeContainer'));
  stager = new RoomStager($('placementCanvas'));
  if (/[?&]e2e\b/.test(location.search)) window.__dariStager = stager; // test hook (UI smoke tests only)
  camera = new CameraMode({ stage: $('camStage'), video: $('camVideo'), photo: $('camPhoto'), overlay: $('camOverlay'), onStatus: camStatus });
  plan = new FloorPlan($('floorPlan'), { onChange: planInfo });

  [state.config, state.catalog, state.quota] = await Promise.all([api.config(), api.catalog(), api.quota()]);
  state.items = state.catalog.items;
  store = createStore({ catalog: state.catalog });
  market = createMarket({ store, $, esc, fmtDzd, toast, showView, previewInRoom, items: () => state.items });
  market.bindBuy();
  eraser = new RoomEraser({ canvas: $('eraseCanvas'), onChange: syncEraser });
  if (/[?&]e2e\b/.test(location.search)) Object.assign(window, { __darnaStore: store, __darnaMarket: market, __darnaEraser: eraser });

  renderMode();
  renderQuota();
  $('catalogNote').textContent = state.catalog.note;
  fillFilters();
  fillItemSelects();
  makeThumbs();
  fillRoomForm();
  applyRoom();
  picker = new PiecePicker({
    root: $('pkSheet'), strip: $('pkStrip'), items: state.items,
    onPick: (it) => { if (state.selected?.id !== it.id) selectItem(it.id); },
    onPlace: (it) => { if (state.selected?.id !== it.id) selectItem(it.id); fitFloorLine(); camera.resetPlacement(); toast(`✅ ${it.name} في الغرفة`, 1600); },
  });
  if (localStorage.getItem('dari-ar-picker-seen')) $('pkSheet').querySelector('.pk-hand')?.remove();
  selectItem(state.items[0].id, { quiet: true });
  bindEvents();
  await market.refreshOrdersBadge();
  const start = (location.hash || '').replace('#', '');
  if (start === 'viewer') setStageMode('3d');
  if (['catalog', 'viewer', 'camera', 'room', 'shops', 'orders'].includes(start)) showView(start);
}

// ---------------- navigation ----------------
// keep the dropped piece above the picker sheet (its base sits just over the sheet's top edge)
function fitFloorLine() {
  const st = $('camStage').getBoundingClientRect(), sh = $('pkSheet').getBoundingClientRect();
  if (!st.height) return;
  const top = $('pkSheet').classList.contains('closed') ? st.bottom - 150 : sh.top;
  camera.floorLine = Math.min(0.86, Math.max(0.45, (top - st.top - 14) / st.height));
}

function showView(view) {
  if (state.view === 'camera' && view !== 'camera') camera.stop();
  state.view = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === (view === 'shop' ? 'shops' : view)));
  document.body.classList.toggle('cam-on', view === 'camera');
  history.replaceState(null, '', `#${view}`);
  if (view === 'camera') { fitFloorLine(); startCamera(); requestAnimationFrame(() => picker.sync(state.selected?.id)); }
  if (view === 'room') requestAnimationFrame(() => plan.draw());
  if (view === 'shops') market.renderShops();
  if (view === 'orders') market.renderOrders();
  if (view !== 'camera') window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
}

function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------------- header ----------------
function renderMode() {
  const b = $('modeBadge');
  if (state.config.mockMode) { b.textContent = state.config.staticDemo ? 'وضع العرض التجريبي' : 'وضع المحاكاة'; b.className = 'badge mock'; }
  else if (state.config.direct) { b.textContent = `AI · Photoroom${state.config.sandbox ? ' (sandbox)' : ''}`; b.className = 'badge live'; }
  else { b.textContent = `AI مفعّل · ${state.config.aiProvider}`; b.className = 'badge live'; }
}

function renderQuota() {
  const q = state.quota, b = $('quotaBadge');
  b.textContent = `معاينات: ${q.remaining} / ${q.limit}`;
  b.classList.toggle('empty', q.remaining === 0);
  $('generateBtn').disabled = q.remaining === 0;
  $('camCapture').disabled = q.remaining === 0;
  if (q.remaining === 0) {
    $('stagingStatus').innerHTML = state.config.mockMode || state.config.localQuota
      ? `انتهت المعاينات المجانية. <a href="#" id="resetQuota">إعادة ضبط العداد (${state.config.localQuota ? 'عدّاد محلي على هذا الهاتف' : 'وضع المحاكاة فقط'})</a>`
      : 'انتهت المعاينات المجانية. المعاينة ثلاثية الأبعاد ما زالت مجانية.';
    const r = $('resetQuota');
    if (r) r.onclick = async (e) => { e.preventDefault(); state.quota = await api.resetQuota(); $('stagingStatus').textContent = ''; renderQuota(); };
  }
}

// ---------------- catalog ----------------
function fillFilters() {
  const cats = [...new Map(state.items.map((i) => [i.category, i.categoryLabel]))];
  for (const [v, l] of cats) $('filterCategory').add(new Option(l, v));
  for (const w of [...new Set(state.items.map((i) => i.wilaya))]) $('filterWilaya').add(new Option(w, w));
}

function makeThumbs() {
  // Product photos (transparent cutouts) for the cards; procedural renders only as a fallback.
  for (const it of state.items) {
    if (it.cutout || it.image) { state.thumbs[it.id] = it.cutout || it.image; continue; }
    try { state.thumbs[it.id] = Viewer3D.snapshot(it, 260).dataUrl; } catch (e) { console.warn('thumb', it.id, e); }
  }
}

const fitOf = (it) => (state.room ? evaluateFit(it, state.room) : null);

function renderCatalog() {
  const c = $('filterCategory').value, w = $('filterWilaya').value, onlyFit = state.room && $('fitOnly').checked;
  const grid = $('catalogGrid');
  grid.innerHTML = '';
  let i = 0;
  for (const it of state.items) {
    if ((c && it.category !== c) || (w && it.wilaya !== w)) continue;
    const fit = fitOf(it);
    if (onlyFit && fit && fit.status === 'no') continue;
    const d = it.dimensionsCm;
    const el = document.createElement('article');
    el.className = 'product' + (state.selected?.id === it.id ? ' selected' : '');
    el.style.setProperty('--i', i++);
    el.style.setProperty('--tint', hexA(it.color, 0.35));
    el.innerHTML = `
      <div class="product-visual${it.cutout || it.image ? ' photo' : ''}">
        ${state.thumbs[it.id] ? `<img src="${state.thumbs[it.id]}" alt="${esc(it.name)}" loading="lazy" />` : `<span class="ph">${ICONS[it.category] || '🪑'}</span>`}
        ${fit ? `<span class="fit-chip ${fit.status}">${FIT_LABELS[fit.status]}</span>` : ''}
      </div>
      <div class="product-body">
        <div class="product-meta">${esc(it.categoryLabel)} · ${esc(it.wilaya)}</div>
        <h3>${esc(it.name)}</h3>
        <div class="dims">${d.length}×${d.width}×${d.height} سم</div>
        <span class="price">${fmtDzd(it.priceDzd)}</span>
      </div>`;
    el.onclick = () => { selectItem(it.id); setStageMode('photo'); showView('viewer'); };
    grid.appendChild(el);
  }
  if (!grid.children.length) grid.innerHTML = '<p class="muted">لا توجد قطع مطابقة.</p>';
}

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return `rgba(201,169,110,${a})`;
  const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// ---------------- selection (single source of truth) ----------------
function fillItemSelects() {
  for (const sel of ['stagingFurniture', 'camFurniture', 'planFurniture']) {
    for (const it of state.items) $(sel).add(new Option(`${it.name} · ${it.dimensionsCm.length} سم`, it.id));
  }
}

function selectItem(id) {
  const it = state.items.find((i) => i.id === id);
  if (!it) return;
  state.selected = it;
  for (const sel of ['stagingFurniture', 'camFurniture', 'planFurniture']) $(sel).value = it.id;
  renderCatalog();
  const d = it.dimensionsCm;

  // Real GLB/USDZ? -> model-viewer (AR on phones). Otherwise procedural three.js model.
  const mv = $('modelViewer');
  if (it.model?.glb) {
    mv.src = it.model.glb; if (it.model.usdz) mv.setAttribute('ios-src', it.model.usdz);
    mv.classList.remove('hidden'); $('threeContainer').classList.add('hidden');
  } else {
    mv.classList.add('hidden'); $('threeContainer').classList.remove('hidden');
    viewer.show(it);
  }
  $('productPhotoImg').src = it.image || it.cutout || state.thumbs[it.id] || '';
  $('productPhotoImg').alt = it.name;
  if (!it.image && !it.cutout) setStageMode('3d');
  $('dimOverlay').textContent = `الطول ${d.length} · العمق ${d.width} · الارتفاع ${d.height} سم`;
  renderDetails(it);

  stager.setItem(it);
  camera.setItem(it);
  plan.setItem(it);
  if (state.view === 'camera') picker?.sync(it.id);
}

function renderDetails(it) {
  const d = it.dimensionsCm, fit = fitOf(it), labels = state.catalog.paymentMethodsLabels;
  $('itemDetails').innerHTML = `
    <h3>${esc(it.name)}</h3>
    <p class="fr">${esc(it.nameFr)}</p>
    <div class="big-price">${fmtDzd(it.priceDzd)}</div>
    ${fit ? `<p class="fit-line"><span class="fit ${fit.status}">${FIT_LABELS[fit.status]} لغرفتك</span><span class="muted">${esc(fit.reasons.join(' · '))}</span></p>`
      : '<p class="fit-line muted small">أدخل مقاسات غرفتك في «غرفتي» لمعرفة إن كانت تناسب.</p>'}
    <dl>
      <dt>الأبعاد</dt><dd>${d.length} × ${d.width} × ${d.height} سم (ط×ع×ا)</dd>
      <dt>الفئة</dt><dd>${esc(it.categoryLabel)}</dd>
      <dt>المادة</dt><dd>${esc(it.material)}</dd>
      ${it.colors?.length ? `<dt>الألوان المتوفرة</dt><dd class="color-list">${it.colors.map((c) => `<span><i style="background:${c.hex}"></i>${esc(c.name)}</span>`).join('')}</dd>` : ''}
      <dt>المحل / الورشة</dt><dd><button type="button" class="link-btn" id="toShop">🏬 ${esc(it.shop)} ›</button></dd>
      <dt>الولاية</dt><dd>${esc(it.wilaya)}</dd>
      <dt>الدفع</dt><dd>${it.paymentMethods.map((p) => esc(labels[p])).join(' · ')}</dd>
      <dt>التوصيل</dt><dd>${esc(it.delivery.days)} · ${fmtDzd(it.delivery.feeDzd)}</dd>
      <dt>التركيب</dt><dd>${esc(it.delivery.assembly)}</dd>
      <dt>نموذج 3D</dt><dd>${it.model.glb ? 'ملف GLB حقيقي + AR' : 'نموذج إجرائي بالمقاسات الحقيقية'}</dd>
      ${it.image ? `<dt>الصورة</dt><dd class="muted">${esc(it.imageCredit || 'صورة توضيحية')}</dd>` : ''}
    </dl>
    <div class="detail-actions">
      <button class="btn primary" id="toCamera">📷 جرّبها بالكاميرا</button>
      <button class="btn secondary" id="toStaging">ضعها في صورة غرفتي</button>
      <button class="btn ghost" id="toPlan">مخطط الغرفة</button>
      <button class="btn secondary" id="toBuy">🛒 شراء</button>
    </div>`;
  $('toCamera').onclick = () => showView('camera');
  $('toStaging').onclick = () => { showView('room'); $('staging').scrollIntoView({ behavior: 'smooth' }); };
  $('toPlan').onclick = () => showView('room');
  $('toBuy').onclick = () => market.openBuy(it);
  $('toShop').onclick = () => market.openShop(it.shopId);
}

function setStageMode(mode) {
  const stage = $('viewerStage');
  stage.dataset.mode = mode;
  stage.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  if (mode === '3d') requestAnimationFrame(() => viewer.resize());
}

// ---------------- room fit ----------------
function fillRoomForm() {
  const r = state.room; if (!r) return;
  $('roomLength').value = r.length; $('roomWidth').value = r.width;
  $('roomCeiling').value = r.ceiling || ''; $('roomWall').value = r.wall || '';
}

function applyRoom() {
  const r = state.room;
  $('fitOnlyWrap').classList.toggle('hidden', !r);
  const sum = $('roomSummary');
  if (r) {
    const counts = { fits: 0, tight: 0, no: 0 };
    for (const it of state.items) counts[evaluateFit(it, r).status]++;
    sum.innerHTML = `<span>غرفتك: <b>${r.length}×${r.width} سم</b>${r.ceiling ? ` · سقف ${r.ceiling}` : ''}${r.wall ? ` · حائط ${r.wall}` : ''}</span>
      <span><span class="fit fits">${counts.fits} مناسبة</span> <span class="fit tight">${counts.tight} ضيّقة</span> <span class="fit no">${counts.no} لا تناسب</span></span>`;
    sum.classList.remove('hidden');
    // auto-size: furniture in the photo / camera overlay is scaled from the wall width
    const wall = roomWallWidth(r);
    $('wallWidth').value = wall; stager.setWallWidth(wall);
    $('camWall').value = wall; camera.setViewWidth(wall);
    $('wallHint').textContent = `الحجم محسوب تلقائياً من عرض الحائط (${wall} سم) في «ملاءمة حسب الغرفة». صوّر الحائط كاملاً بعرض الصورة، ثم اسحب القطعة.`;
  } else sum.classList.add('hidden');
  renderFitList();
  plan.setRoom(r);
  if (state.selected) { plan.setItem(state.selected); renderDetails(state.selected); }
  renderCatalog();
}

function renderFitList() {
  const box = $('fitList');
  if (!state.room) { box.innerHTML = '<p class="muted small">أدخل طول وعرض الغرفة لمعرفة القطع المناسبة. تُحفظ المقاسات على هذا الجهاز.</p>'; return; }
  const rows = state.items.map((it) => ({ it, fit: evaluateFit(it, state.room) }))
    .sort((a, b) => ({ fits: 0, tight: 1, no: 2 }[a.fit.status] - { fits: 0, tight: 1, no: 2 }[b.fit.status]));
  box.innerHTML = '';
  for (const { it, fit } of rows) {
    const row = document.createElement('div');
    row.className = 'fit-row';
    row.innerHTML = `<div><b>${esc(it.name)}</b><span class="why">${esc(fit.reasons.join(' · '))}</span></div><span class="fit ${fit.status}">${FIT_LABELS[fit.status]}</span>`;
    row.onclick = () => { selectItem(it.id); $('floorPlan').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    box.appendChild(row);
  }
}

function planInfo(m) {
  $('planInfo').innerHTML = m.outside
    ? '<span class="fit no">لا تناسب</span> القطعة أكبر من الغرفة في هذا الاتجاه — جرّب التدوير.'
    : `<span class="fit ${m.status}">${FIT_LABELS[m.status]}</span> الممر أمام القطعة ${Math.round(m.walkway)} سم · اسحب لتحريكها، نقرتان أو الزر للتدوير 90°.`;
}

// ---------------- camera ----------------
async function startCamera() {
  $('camFallback').classList.add('hidden');
  if (camera.source === 'photo') { camera.active = true; return; }
  const ok = await camera.start();
  if (!ok) $('camFallback').classList.remove('hidden');
  setTimeout(() => $('camHint').classList.add('fade'), 6000);
}

function camStatus(s) {
  const msg = {
    live: 'الكاميرا تعمل', photo: 'صورة ثابتة',
    denied: 'تم رفض إذن الكاميرا. اسمح بالكاميرا من إعدادات التطبيق/المتصفح أو التقط صورة بدلاً من ذلك.',
    unavailable: 'تعذّر تشغيل الكاميرا على هذا الجهاز. التقط صورة لغرفتك بدلاً من ذلك.',
    unsupported: 'هذا المتصفح لا يدعم الكاميرا المباشرة. التقط صورة لغرفتك بدلاً من ذلك.',
  }[s] || '';
  $('camStatus').textContent = ['live', 'photo'].includes(s) ? msg : '';
  if (!['live', 'photo'].includes(s)) $('camFallbackMsg').textContent = msg;
}

function readFile(file) {
  return new Promise((res, rej) => {
    if (file.size > 12 * 1024 * 1024) return rej(new Error('الحد الأقصى 12 ميغابايت'));
    const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file);
  });
}

async function onCamFile(e) {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { await camera.usePhoto(await readFile(f)); $('camFallback').classList.add('hidden'); }
  catch (err) { toast(err.message || 'تعذّر فتح الصورة'); }
}

async function captureCamera() {
  let shot;
  try { shot = camera.capture(); } catch { return toast('شغّل الكاميرا أو اختر صورة أولاً'); }
  $('camStage').classList.remove('flash'); void $('camStage').offsetWidth; $('camStage').classList.add('flash');
  $('camCapture').disabled = true;
  toast('⏳ جارٍ تجهيز المعاينة…', 4000);
  await runStage(shot, 'camera');
  $('camCapture').disabled = state.quota.remaining === 0;
}

// ---------------- staging ----------------
async function generate() {
  if (!stager.room) return toast('ارفع صورة غرفة أو استخدم الغرفة التجريبية أولاً.');
  if (!stager.sprite) await stager.setItem(state.selected);
  const shot = { roomImage: stager.exportRoomOnly(), compositeImage: stager.exportComposite(), ...stager.exportSprite() };
  await runStage(shot, 'photo');
}

async function runStage(shot, from) {
  const btn = $('generateBtn'), status = $('stagingStatus');
  btn.disabled = true; status.textContent = '⏳ جارٍ توليد المعاينة...';
  try {
    const res = await api.stage({ furnitureId: state.selected.id, ...shot });
    state.quota = res.quota;
    $('beforeImg').src = shot.roomImage;
    $('afterImg').src = res.resultDataUrl;
    $('downloadResult').href = res.resultDataUrl;
    const ai = res.mode !== 'mock';
    $('afterTag').textContent = ai ? 'بعد · نتيجة AI' : 'بعد · دمج تقريبي';
    $('afterTag').classList.toggle('ai', ai);
    $('afterTag').classList.remove('max');
    $('downloadResult').setAttribute('download', 'dari-ar-preview.png');
    let note;
    if (res.fallback) note = `⚠️ تعذّر الدمج بالذكاء الاصطناعي: ${res.notice} عُرض بدلاً منه دمج تقريبي محلي (لم تُحتسب معاينة). `;
    else if (!ai) note = 'وضع العرض: الصورة «بعد» دمج تقريبي محلي بالمقاس (بدون AI). ';
    else if (res.direct) note = `نتيجة AI: دمج Photoroom مباشرة بمفتاحك${res.sandbox ? ' — مفتاح sandbox: الصورة تحمل علامة Photoroom المائية' : ''}. `;
    else note = `تم الدمج بالذكاء الاصطناعي (${res.provider}). `;
    $('resultNote').textContent = note + res.disclaimer;
    $('compareWrap').classList.remove('hidden');
    setResultTag(shot, state.selected, res.resultDataUrl, 'dari-ar-preview');
    setCompare(50);
    status.textContent = res.fallback ? '⚠️ معاينة تقريبية (فشل الذكاء الاصطناعي)' : '✅ تمت المعاينة';
    if (res.fallback) toast(res.notice, 6000); else $('toast').classList.remove('show');
    if (from === 'camera') showView('room');
    requestAnimationFrame(() => $('compareWrap').scrollIntoView({ behavior: 'smooth', block: 'start' }));
    if ($('maxRealism').checked) await runMaxRealism(shot, res, note);
  } catch (e) {
    if (e.body?.quota) state.quota = e.body.quota;
    const msg = e.message === 'QUOTA_EXCEEDED' ? 'انتهت المعاينات المجانية.' : `❌ خطأ: ${e.message}`;
    status.textContent = msg; toast(msg);
  } finally {
    renderQuota();
  }
}

// «واقعية قصوى» (opt-in, experimental): the standard result is already on screen and stays the fallback.
async function runMaxRealism(shot, standard, standardNote) {
  const status = $('stagingStatus');
  const provider = getMaxRealismProvider();
  const pr = provider === 'photoroom';
  status.textContent = pr ? '⏳ واقعية قصوى: Photoroom يضيف الظل ويطابق الإضاءة حول القطعة (≈ 10 ثوانٍ)…' : '⏳ واقعية قصوى: الذكاء الاصطناعي يعيد رسم القطعة (30–90 ثانية)…';
  toast('⏳ واقعية قصوى قيد التنفيذ — النتيجة العادية معروضة الآن.', 5000);
  try {
    const mr = await enhanceMaxRealism({ shot, standard, item: state.selected });
    $('afterImg').src = mr.resultDataUrl;
    setResultTag(shot, state.selected, mr.resultDataUrl, 'dari-ar-max-realism');
    $('afterTag').textContent = 'بعد · واقعية قصوى';
    $('afterTag').classList.add('ai', 'max');
    const who = mr.provider === 'photoroom'
      ? `Photoroom Edit with AI${mr.via === 'server' ? ' عبر الخادم' : ' بمفتاحك'}`
      : `Gemini${mr.via === 'server' ? ' عبر الخادم' : ' بمفتاحك'}`;
    const how = mr.provider === 'photoroom'
      ? `أُضيف ظلّ التلامس وطوبقت الإضاءة حول القطعة فقط${mr.productLocked ? '، مع «قفل المنتج» (بكسلات القطعة الأصلية)' : ''}، وبقيت الغرفة كما هي خارج منطقة القطعة`
      : `أُعيد رسم القطعة بمنظور الغرفة وإضاءتها${mr.roomLocked ? '، وبقيت الغرفة كما هي خارج منطقة القطعة' : ''}`;
    const sandbox = mr.provider === 'photoroom' && mr.via === 'direct' && isSandboxKey(getPhotoroomKey()) ? ' — مفتاح sandbox: تظهر علامة Photoroom المائية حول القطعة' : '';
    $('resultNote').textContent = `واقعية قصوى (تجريبي، ${who}): ${how}${sandbox}. ⚠️ معاينة تقريبية: قد يغيّر الذكاء الاصطناعي بعض التفاصيل قليلاً — قارن مع صورة المنتج الأصلية. ${standard.disclaimer}`;
    status.textContent = '✅ تمت المعاينة (واقعية قصوى)';
    $('toast').classList.remove('show');
  } catch (e) {
    console.warn('[max-realism]', provider, e.code || e.message, e.status || '', e.detail || '');
    const msg = maxRealismErrorAr(e);
    $('resultNote').textContent = `⚠️ تعذّرت «الواقعية القصوى»: ${msg} عُرضت النتيجة العادية. ${standardNote || ''}${standard.disclaimer}`;
    status.textContent = '⚠️ النتيجة العادية (فشلت الواقعية القصوى)';
    toast(msg, 7000);
  }
}

function setCompare(v) {
  $('compareSlider').value = v;
  $('beforeImg').style.clipPath = `inset(0 ${100 - v}% 0 0)`;
  syncPriceTag();
}

// ---------------- ملصق السعر + شراء ----------------
const TAG_KEY = 'dari-ar-price-tag';
const result = { anchor: null, item: null, src: '', base: 'dari-ar-preview', bakeToken: 0 };

function setResultTag(shot, item, src, base) {
  result.anchor = tagAnchor(shot.placement, shot.canvas);
  result.item = item; result.src = src; result.base = base;
  $('ptName').textContent = item.name;
  const shop = state.catalog.shops?.find((x) => x.id === item.shopId);
  $('ptShop').textContent = shop?.logo?.letter || '🏬'; $('ptShop').style.setProperty('--c', shop?.logo?.color || '#c9a96e');
  $('ptShop').title = shop?.name || item.shop;
  $('ptPrice').textContent = fmtDzd(item.priceDzd);
  const t = $('priceTag');
  t.style.left = `${result.anchor.x * 100}%`; t.style.top = `${result.anchor.y * 100}%`;
  t.classList.toggle('below', result.anchor.below);
  syncPriceTag();
  requestAnimationFrame(() => fitPriceTag());
  updateDownload();
}

// Keep the card clear of the «قبل/بعد» badges and inside the image on small screens.
function fitPriceTag() {
  const t = $('priceTag'), box = $('compareBox'), card = t.querySelector('.pt-card');
  if (!result.anchor || t.classList.contains('hidden')) return;
  const bh = box.clientHeight, bw = box.clientWidth, ch = card.offsetHeight, cw = card.offsetWidth;
  const pinY = result.anchor.y * bh;
  const below = result.anchor.below || pinY - ch - 14 < 44;
  t.classList.toggle('below', below && pinY + ch + 14 < bh - 40 ? true : below && !(pinY - ch - 14 >= 0));
  const pinX = result.anchor.x * bw, half = cw / 2 + 6;
  card.style.marginLeft = `${Math.round(Math.min(Math.max(pinX, half), bw - half) - pinX)}px`;
}
window.addEventListener('resize', () => fitPriceTag());

function syncPriceTag() {
  const t = $('priceTag'); if (!t || !result.anchor) return;
  t.classList.toggle('hidden', !$('showPriceTag').checked);
  t.classList.toggle('off', coveredByBefore(result.anchor, $('compareSlider').value));
}

async function updateDownload() {
  const a = $('downloadResult'), token = ++result.bakeToken;
  a.href = result.src; a.setAttribute('download', `${result.base}.jpg`);
  if (!$('showPriceTag').checked || !result.anchor) return;
  try {
    const baked = await bakePriceTag(result.src, result.anchor, { name: result.item.name, priceDzd: result.item.priceDzd });
    if (token === result.bakeToken) { a.href = baked; a.setAttribute('download', `${result.base}-price.jpg`); }
  } catch (e) { console.warn('[price-tag] bake', e); }
}

// tap a shop's product → put it in the room photo (sample room when none is loaded yet)
async function previewInRoom(it) {
  if (!it) return;
  selectItem(it.id);
  showView('room');
  if (!stager.room) await useSampleRoom();
  requestAnimationFrame(() => $('staging').scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

async function useSampleRoom() {
  await stager.setRoom('assets/rooms/sample-room.jpg');
  $('wallWidth').value = SAMPLE_ROOM_WALL_CM; stager.setWallWidth(SAMPLE_ROOM_WALL_CM);
  $('wallHint').textContent = `الغرفة التجريبية: عرض الحائط الظاهر ≈ ${SAMPLE_ROOM_WALL_CM} سم. اسحب القطعة لتغيير مكانها.`;
  $('openEraser').disabled = false;
}

// ---------------- «إفراغ الغرفة» (remove the customer's old furniture) ----------------
async function openEraser() {
  if (!stager.room) return toast('ارفع صورة غرفتك أولاً.');
  $('erasePanel').classList.remove('hidden');
  $('erCompare').classList.add('hidden'); $('erUse').classList.add('hidden'); $('erStatus').textContent = '';
  await eraser.load(stager.exportRoomOnly());
  requestAnimationFrame(() => { eraser.setBrush($('erSize').value); $('erasePanel').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
}
function syncEraser() {
  if (!eraser) return;
  const busy = !!syncEraser.busy;
  $('erFill').disabled = busy || !eraser.hasMask; $('erAI').disabled = busy || !eraser.hasMask;
  $('erUndo').disabled = busy || !eraser.history.length; $('erReset').disabled = busy || !eraser.history.length;
  const edited = eraser.edited;
  $('erUse').classList.toggle('hidden', !edited);
  $('erCompare').classList.toggle('hidden', !edited);
  if (edited && !busy) { $('erBefore').src = eraser.originalDataUrl(); $('erAfter').src = eraser.resultDataUrl(); setEraseCompare($('erSlider').value); }
}
function setEraseCompare(v) { $('erSlider').value = v; $('erBefore').style.clipPath = `inset(0 ${100 - v}% 0 0)`; }
function eraseProvider() {
  const pr = getPhotoroomKey(), gm = getGeminiKey();
  if (pr && (getMaxRealismProvider() !== 'gemini' || !gm)) return { provider: 'photoroom', key: pr };
  if (gm) return { provider: 'gemini', key: gm };
  return null;
}
async function eraseRun(kind) {
  const status = $('erStatus');
  syncEraser.busy = true; syncEraser();
  try {
    if (kind === 'local') {
      status.textContent = '⏳ جارٍ الإفراغ على الهاتف…';
      const t0 = performance.now(); await eraser.fillLocal();
      status.textContent = `✅ تم الإفراغ محلياً (${((performance.now() - t0) / 1000).toFixed(1)} ث). لوّن مرة أخرى لتحسين الجزء المتبقي، أو جرّب الذكاء الاصطناعي.`;
    } else {
      const p = eraseProvider();
      if (!p) { status.textContent = '⚠️ أضف مفتاح Photoroom أو Gemini في الإعدادات ⚙️ — أو استخدم الإفراغ المحلي.'; return; }
      status.textContent = p.provider === 'photoroom' ? '⏳ Photoroom يزيل الأثاث الملوّن (≈ 10–20 ثانية)…' : '⏳ Gemini يزيل الأثاث الملوّن (30–90 ثانية)…';
      await eraser.fillAI(({ markedDataUrl, roomDataUrl, canvas }) => (p.provider === 'photoroom'
        ? eraseWithPhotoroom({ apiKey: p.key, markedDataUrl })
        : eraseWithGemini({ apiKey: p.key, roomDataUrl, markedDataUrl, canvas })));
      status.textContent = `✅ أُزيل الأثاث بالذكاء الاصطناعي (${p.provider === 'photoroom' ? 'Photoroom Edit with AI' : 'Gemini'}) داخل المنطقة الملوّنة فقط${p.provider === 'photoroom' && isSandboxKey(p.key) ? ' — مفتاح sandbox: قد تظهر علامة Photoroom المائية' : ''}.`;
    }
  } catch (e) {
    console.warn('[erase]', kind, e.code || e.message);
    const p = eraseProvider();
    status.textContent = e.message === 'NO_MASK' ? 'لوّن فوق الأثاث أولاً.' : `⚠️ ${kind === 'ai' ? eraseErrorAr(e, p?.provider) + ' جرّب «إفراغ (محلي)».' : 'تعذّر الإفراغ: ' + e.message}`;
  } finally { syncEraser.busy = false; syncEraser(); }
}
async function useEmptiedRoom() {
  const url = eraser.resultDataUrl(); if (!url) return;
  await stager.setRoom(url);
  $('erasePanel').classList.add('hidden');
  toast('✅ الغرفة الفارغة جاهزة — ضع القطعة الجديدة فوقها.', 3500);
  requestAnimationFrame(() => $('staging').scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

// ---------------- events ----------------
function bindEvents() {
  document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => { if (t.dataset.view === 'viewer') setStageMode('3d'); showView(t.dataset.view); }));
  document.querySelectorAll('#viewerStage .seg-btn').forEach((b) => (b.onclick = () => setStageMode(b.dataset.mode)));
  $('camMode').onclick = () => { const m = camera.setMode(camera.mode === '3d' ? 'photo' : '3d'); $('camMode').textContent = m === '3d' ? 'صورة' : '3D'; };
  $('filterCategory').onchange = renderCatalog;
  $('filterWilaya').onchange = renderCatalog;
  $('fitOnly').onchange = renderCatalog;

  for (const sel of ['stagingFurniture', 'camFurniture', 'planFurniture']) $(sel).onchange = (e) => selectItem(e.target.value);

  $('roomForm').onsubmit = (e) => {
    e.preventDefault();
    const r = saveRoom({ length: $('roomLength').value, width: $('roomWidth').value, ceiling: $('roomCeiling').value, wall: $('roomWall').value });
    if (!r) return toast('أدخل طول وعرض صحيحين بالسنتيمتر');
    state.room = r; applyRoom(); toast('تم حفظ مقاسات الغرفة');
  };
  $('planRotate').onclick = () => plan.rotate();

  $('roomUpload').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { await stager.setRoom(await readFile(f)); $('openEraser').disabled = false; } catch (err) { toast(err.message || 'تعذّر فتح الصورة'); }
  };
  // The sample photo shows a ~4.8 m wall; use that instead of the user's own wall width.
  $('useSampleRoom').onclick = useSampleRoom;
  $('openEraser').onclick = openEraser;
  $('erClose').onclick = () => $('erasePanel').classList.add('hidden');
  document.querySelectorAll('.er-seg .seg-btn').forEach((b) => (b.onclick = () => {
    eraser.setTool(b.dataset.tool); document.querySelectorAll('.er-seg .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
  }));
  $('erSize').oninput = (e) => eraser.setBrush(e.target.value);
  $('erFill').onclick = () => eraseRun('local');
  $('erAI').onclick = () => eraseRun('ai');
  $('erUndo').onclick = () => eraser.undo();
  $('erReset').onclick = () => { eraser.reset(); $('erStatus').textContent = ''; };
  $('erSlider').oninput = (e) => setEraseCompare(e.target.value);
  $('erUse').onclick = useEmptiedRoom;
  $('shopSearch').oninput = () => market.renderShops();
  $('wallWidth').oninput = (e) => stager.setWallWidth(e.target.value);
  $('scaleTweak').oninput = (e) => stager.setTweak(e.target.value);
  stager.onCornersChange = (on) => { $('resetCorners').disabled = !on; };
  $('resetCorners').onclick = () => stager.resetCorners();
  $('generateBtn').onclick = generate;
  $('compareSlider').oninput = (e) => setCompare(e.target.value);
  $('showPriceTag').checked = localStorage.getItem(TAG_KEY) !== '0';
  $('showPriceTag').onchange = (e) => { localStorage.setItem(TAG_KEY, e.target.checked ? '1' : '0'); syncPriceTag(); updateDownload(); };
  $('ptBuy').onclick = (e) => { e.stopPropagation(); market.openBuy(result.item || state.selected); };
  $('ptShop').onclick = (e) => { e.stopPropagation(); const it = result.item || state.selected; if (it?.shopId) market.openShop(it.shopId); };

  $('camWall').oninput = (e) => camera.setViewWidth(e.target.value);
  $('camFile').onchange = onCamFile;
  $('camFile2').onchange = onCamFile;
  $('camRetry').onclick = startCamera;
  $('camCapture').onclick = captureCamera;
  $('camRotL').onclick = () => camera.rotateBy(-15);
  $('camRotR').onclick = () => camera.rotateBy(15);
  $('camReset').onclick = () => { fitFloorLine(); camera.resetPlacement(); };
  const soundIcon = () => ($('pkSound').textContent = picker.sound ? '🔊' : '🔇');
  soundIcon();
  $('pkSound').onclick = () => { picker.setSound(!picker.sound); soundIcon(); };
  $('pkHandle').onclick = () => { $('pkSheet').classList.toggle('closed'); setTimeout(() => { fitFloorLine(); camera.resetPlacement(); }, 380); };

  $('openSettings').onclick = () => {
    $('apiBase').value = getApiBase();
    $('prKey').value = getPhotoroomKey();
    setKeyVisible(false); keyStatus(getPhotoroomKey() ? 'مفتاح محفوظ على هذا الهاتف.' : 'لا يوجد مفتاح محفوظ.');
    syncSandboxNote();
    $('gmKey').value = getGeminiKey();
    setGmVisible(false); gmStatus(getGeminiKey() ? 'مفتاح Gemini محفوظ على هذا الهاتف.' : 'لا يوجد مفتاح Gemini محفوظ.');
    $('mrProvider').value = getMaxRealismProvider(); $('mrProductLock').checked = getProductLock(); mrProviderStatus();
    store.getShopMode().then((m) => { $('shopModeOn').checked = m.on; $('shopModeShop').value = m.shopId; });
    $('settings').showModal();
  };
  $('saveSettings').onclick = () => { setApiBase($('apiBase').value); setTimeout(() => location.reload(), 50); };
  bindKeySettings();
  bindGeminiSettings();
  for (const sh of state.catalog.shops || []) $('shopModeShop').add(new Option(sh.name, sh.id));
  const onShopMode = async () => {
    await store.setShopMode({ on: $('shopModeOn').checked, shopId: $('shopModeShop').value });
    await market.refreshOrdersBadge();
    if (state.view === 'orders') market.renderOrders();
    toast($('shopModeOn').checked ? '🏬 وضع المحل مفعّل — افتح «لوحة المحل».' : 'وضع الزبون');
  };
  $('shopModeOn').onchange = onShopMode; $('shopModeShop').onchange = onShopMode;
  const MR_KEY = 'dari-ar-max-realism';
  $('maxRealism').checked = localStorage.getItem(MR_KEY) === '1';
  $('maxRealism').onchange = (e) => {
    localStorage.setItem(MR_KEY, e.target.checked ? '1' : '0');
    if (e.target.checked && !maxRealismAvailable()) toast(getMaxRealismProvider() === 'gemini' ? 'أضف مفتاح Gemini في الإعدادات ⚙️ أو اختر Photoroom كمزوّد.' : 'أضف مفتاح Photoroom في الإعدادات ⚙️ لتفعيل الواقعية القصوى.', 5000);
  };
  $('mrProvider').onchange = (e) => { setMaxRealismProvider(e.target.value); mrProviderStatus(); };
  $('mrProductLock').onchange = (e) => setProductLock(e.target.checked);
  document.addEventListener('visibilitychange', () => { if (document.hidden && state.view === 'camera') camera.stop(); else if (!document.hidden && state.view === 'camera') startCamera(); });
}

// ---------------- settings: user's Photoroom key (stored on this device only) ----------------
function keyStatus(msg, kind = '') { const el = $('prKeyStatus'); el.textContent = msg; el.className = 'small' + (kind ? ` ${kind}` : ''); }
function setKeyVisible(on) { $('prKey').type = on ? 'text' : 'password'; $('prKeyToggle').textContent = on ? 'إخفاء' : 'إظهار'; $('prKeyToggle').setAttribute('aria-pressed', String(on)); }
function syncSandboxNote() { $('prSandboxNote').classList.toggle('hidden', !isSandboxKey($('prKey').value)); }
async function refreshModeAfterKeyChange() {
  state.config = await api.config(); state.quota = await api.quota();
  renderMode(); renderQuota();
  return getMode();
}
function bindKeySettings() {
  $('prKeyToggle').onclick = () => setKeyVisible($('prKey').type === 'password');
  $('prKey').oninput = syncSandboxNote;
  $('prKeySave').onclick = async () => {
    const k = $('prKey').value.trim();
    if (!k) return keyStatus('أدخل المفتاح أولاً.', 'err');
    if (/\s/.test(k) || k.length < 10) return keyStatus('المفتاح يبدو غير صحيح (قصير أو يحتوي مسافات).', 'err');
    setPhotoroomKey(k);
    const mode = await refreshModeAfterKeyChange();
    mrProviderStatus();
    keyStatus(mode === 'server' ? 'تم الحفظ. ملاحظة: الخادم المضبوط له الأولوية حالياً.' : 'تم حفظ المفتاح على هذا الهاتف. الدمج سيتم بالذكاء الاصطناعي عبر Photoroom.', 'ok');
  };
  $('prKeyDelete').onclick = async () => {
    clearPhotoroomKey(); $('prKey').value = ''; syncSandboxNote();
    await refreshModeAfterKeyChange();
    keyStatus('تم حذف المفتاح من هذا الهاتف.', 'ok'); mrProviderStatus();
  };
  $('prKeyTest').onclick = async () => {
    const k = $('prKey').value.trim();
    if (!k) return keyStatus('أدخل المفتاح أولاً.', 'err');
    const btn = $('prKeyTest'); btn.disabled = true; keyStatus('⏳ جارٍ اختبار المفتاح…');
    try {
      const r = await testPhotoroomKey(k);
      let msg = '✅ المفتاح صالح';
      if (r.available !== undefined) msg += ` — الرصيد المتبقي: ${r.available}${r.subscription !== undefined ? ` / ${r.subscription}` : ''}${r.plan ? ` (${r.plan})` : ''}`;
      if (r.unverified) msg = '✅ مفتاح sandbox مقبول (Photoroom لا يعرض رصيد مفاتيح sandbox).';
      if (r.sandbox) msg += ' · الصور ستحمل علامة مائية.';
      if (k !== getPhotoroomKey()) msg += ' — اضغط «حفظ المفتاح» لاستخدامه.';
      keyStatus(msg, 'ok');
    } catch (e) {
      keyStatus(`❌ ${photoroomErrorAr(e)}`, 'err');
    } finally { btn.disabled = false; }
  };
}

function mrProviderStatus() {
  const p = $('mrProvider').value, el = $('mrProviderStatus');
  const ok = maxRealismAvailable(p);
  el.textContent = ok ? (p === 'photoroom' ? '✅ سيُستخدم مفتاح Photoroom المحفوظ (لا حاجة لفوترة Gemini).' : '✅ سيُستخدم مفتاح Gemini.')
    : (p === 'photoroom' ? '⚠️ لا يوجد مفتاح Photoroom محفوظ بعد — أضفه في الأعلى.' : '⚠️ لا يوجد مفتاح Gemini محفوظ بعد — أضفه في الأسفل.');
  el.className = 'small' + (ok ? ' ok' : ' err');
}

// ---------------- settings: user's Gemini key for «واقعية قصوى» (this device only) ----------------
function gmStatus(msg, kind = '') { const el = $('gmKeyStatus'); el.textContent = msg; el.className = 'small' + (kind ? ` ${kind}` : ''); }
function setGmVisible(on) { $('gmKey').type = on ? 'text' : 'password'; $('gmKeyToggle').textContent = on ? 'إخفاء' : 'إظهار'; $('gmKeyToggle').setAttribute('aria-pressed', String(on)); }
function bindGeminiSettings() {
  $('gmKeyToggle').onclick = () => setGmVisible($('gmKey').type === 'password');
  $('gmKeySave').onclick = () => {
    const k = $('gmKey').value.trim();
    if (!k) return gmStatus('أدخل المفتاح أولاً.', 'err');
    if (/\s/.test(k) || k.length < 20) return gmStatus('المفتاح يبدو غير صحيح (قصير أو يحتوي مسافات).', 'err');
    setGeminiKey(k); mrProviderStatus();
    gmStatus('تم حفظ مفتاح Gemini على هذا الهاتف. فعّل «واقعية قصوى» تحت صورة الغرفة.', 'ok');
  };
  $('gmKeyDelete').onclick = () => { clearGeminiKey(); $('gmKey').value = ''; gmStatus('تم حذف مفتاح Gemini من هذا الهاتف.', 'ok'); };
  $('gmKeyTest').onclick = async () => {
    const k = $('gmKey').value.trim();
    if (!k) return gmStatus('أدخل المفتاح أولاً.', 'err');
    const btn = $('gmKeyTest'); btn.disabled = true; gmStatus('⏳ جارٍ اختبار المفتاح…');
    try {
      const r = await testGeminiKeyNow(k);
      let msg = r.modelMissing ? '✅ المفتاح مقبول، لكن نموذج الصور الأحدث غير ظاهر له — سيُجرَّب نموذج بديل.' : `✅ المفتاح صالح (${r.model}).`;
      msg += ' ملاحظة: توليد الصور يتطلب تفعيل الفوترة.';
      if (k !== getGeminiKey()) msg += ' — اضغط «حفظ المفتاح» لاستخدامه.';
      gmStatus(msg, 'ok');
    } catch (e) {
      gmStatus(`❌ ${geminiErrorAr(e)}`, 'err');
    } finally { btn.disabled = false; }
  };
}

init().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('afterbegin', `<p style="color:#e06c5f;padding:10px">تعذّر تشغيل التطبيق: ${esc(e.message)}</p>`);
});
