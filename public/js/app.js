import { api } from './api.js';
import { Viewer3D } from './viewer3d.js';
import { RoomStager } from './staging.js';

const $ = (id) => document.getElementById(id);
const fmtDzd = (n) => new Intl.NumberFormat('fr-DZ').format(n) + ' دج';
const ICONS = { sofa: '🛋️', table: '☕', wardrobe: '🚪', bedroom: '🛏️', desk: '🖥️', storage: '📺' };

const state = { catalog: null, items: [], selected: null, config: null, quota: null };
let viewer, stager;

async function init() {
  viewer = new Viewer3D($('threeContainer'));
  stager = new RoomStager($('placementCanvas'));

  [state.config, state.catalog, state.quota] = await Promise.all([api.config(), api.catalog(), api.quota()]);
  state.items = state.catalog.items;

  renderMode();
  renderQuota();
  $('catalogNote').textContent = state.catalog.note;
  fillFilters();
  renderCatalog();
  fillStagingSelect();
  selectItem(state.items[0].id);
  bindEvents();
}

function renderMode() {
  const b = $('modeBadge');
  if (state.config.mockMode) { b.textContent = '🧪 وضع المحاكاة (MOCK)'; b.className = 'badge mock'; }
  else { b.textContent = `🤖 AI مفعّل: ${state.config.aiProvider}`; b.className = 'badge live'; }
}

function renderQuota() {
  const q = state.quota, b = $('quotaBadge');
  b.textContent = `المعاينات المجانية: ${q.remaining} / ${q.limit}`;
  b.classList.toggle('empty', q.remaining === 0);
  $('generateBtn').disabled = q.remaining === 0;
  if (q.remaining === 0) {
    $('stagingStatus').innerHTML = state.config.mockMode
      ? 'انتهت المعاينات المجانية. <a href="#" id="resetQuota">إعادة ضبط (وضع المحاكاة فقط)</a>'
      : 'انتهت المعاينات المجانية. المعاينة ثلاثية الأبعاد ما زالت مجانية.';
    const r = $('resetQuota');
    if (r) r.onclick = async (e) => { e.preventDefault(); state.quota = await api.resetQuota(); $('stagingStatus').textContent = ''; renderQuota(); };
  }
}

function fillFilters() {
  const cats = [...new Map(state.items.map((i) => [i.category, i.categoryLabel]))];
  for (const [v, l] of cats) $('filterCategory').add(new Option(l, v));
  for (const w of [...new Set(state.items.map((i) => i.wilaya))]) $('filterWilaya').add(new Option(w, w));
}

function renderCatalog() {
  const c = $('filterCategory').value, w = $('filterWilaya').value;
  const grid = $('catalogGrid');
  grid.innerHTML = '';
  for (const it of state.items.filter((i) => (!c || i.category === c) && (!w || i.wilaya === w))) {
    const d = it.dimensionsCm;
    const el = document.createElement('div');
    el.className = 'item' + (state.selected?.id === it.id ? ' selected' : '');
    el.innerHTML = `
      <div class="swatch" style="background:${it.color}22;border:1px solid ${it.color}55">${ICONS[it.category] || '🪑'}</div>
      <h3>${it.name}</h3>
      <div class="price">${fmtDzd(it.priceDzd)}</div>
      <div class="muted small">${d.length}×${d.width}×${d.height} سم · ${it.wilaya}</div>
      <div class="tags">${it.paymentMethods.map((p) => `<span>${state.catalog.paymentMethodsLabels[p]}</span>`).join('')}</div>`;
    el.onclick = () => selectItem(it.id);
    grid.appendChild(el);
  }
}

function selectItem(id) {
  const it = state.items.find((i) => i.id === id);
  state.selected = it;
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
  $('dimOverlay').textContent = `الطول ${d.length} · العمق ${d.width} · الارتفاع ${d.height} سم`;

  $('itemDetails').innerHTML = `
    <h3>${it.name}</h3>
    <p class="muted small">${it.nameFr}</p>
    <dl>
      <dt>السعر</dt><dd class="price">${fmtDzd(it.priceDzd)}</dd>
      <dt>الفئة</dt><dd>${it.categoryLabel}</dd>
      <dt>الأبعاد</dt><dd>${d.length} × ${d.width} × ${d.height} سم (ط×ع×ا)</dd>
      <dt>المادة</dt><dd>${it.material}</dd>
      <dt>المحل / الورشة</dt><dd>${it.shop}</dd>
      <dt>الولاية</dt><dd>${it.wilaya}</dd>
      <dt>الدفع</dt><dd>${it.paymentMethods.map((p) => state.catalog.paymentMethodsLabels[p]).join(' · ')}</dd>
      <dt>التوصيل</dt><dd>${it.delivery.days} · ${fmtDzd(it.delivery.feeDzd)}</dd>
      <dt>التركيب</dt><dd>${it.delivery.assembly}</dd>
      <dt>نموذج 3D</dt><dd>${it.model.glb ? 'ملف GLB حقيقي + AR' : 'نموذج إجرائي بالمقاسات الحقيقية'}</dd>
    </dl>
    <button class="btn primary" id="toStaging" style="margin-top:12px">ضعها في غرفتي ↓</button>`;
  $('toStaging').onclick = () => {
    $('stagingFurniture').value = it.id;
    stager.setItem(it);
    $('staging').scrollIntoView({ behavior: 'smooth' });
  };
}

function fillStagingSelect() {
  for (const it of state.items) $('stagingFurniture').add(new Option(`${it.name} (${it.dimensionsCm.length} سم)`, it.id));
}

function bindEvents() {
  $('filterCategory').onchange = renderCatalog;
  $('filterWilaya').onchange = renderCatalog;

  $('roomUpload').onchange = (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 8 * 1024 * 1024) return alert('الحد الأقصى 8 ميغابايت');
    const reader = new FileReader();
    reader.onload = async () => { await stager.setRoom(reader.result); await ensureSprite(); };
    reader.readAsDataURL(f);
  };
  $('useSampleRoom').onclick = async () => { await stager.setRoom('/assets/rooms/sample-room.svg'); await ensureSprite(); };
  $('stagingFurniture').onchange = (e) => stager.setItem(state.items.find((i) => i.id === e.target.value));
  $('wallWidth').oninput = (e) => stager.setWallWidth(e.target.value);
  $('scaleTweak').oninput = (e) => stager.setTweak(e.target.value);
  $('generateBtn').onclick = generate;
  $('compareSlider').oninput = (e) => setCompare(e.target.value);
}

async function ensureSprite() {
  if (!stager.sprite) await stager.setItem(state.items.find((i) => i.id === $('stagingFurniture').value));
}

async function generate() {
  if (!stager.room) return alert('ارفع صورة غرفة أو استخدم الغرفة التجريبية أولاً.');
  await ensureSprite();
  const btn = $('generateBtn'), status = $('stagingStatus');
  btn.disabled = true; status.textContent = '⏳ جارٍ توليد المعاينة...';
  try {
    const before = stager.exportRoomOnly();
    const composite = stager.exportComposite();
    const res = await api.stage({
      furnitureId: $('stagingFurniture').value,
      compositeImage: composite,
      roomImage: before,
      ...stager.exportSprite(),
    });
    state.quota = res.quota;
    $('beforeImg').src = before;
    $('afterImg').src = res.resultDataUrl;
    $('downloadResult').href = res.resultDataUrl;
    $('resultNote').textContent = (res.mode === 'mock'
      ? '🧪 وضع المحاكاة: الصورة "بعد" هي دمج تقريبي محلي بالمقاس الحقيقي (بدون AI). فعّل مفتاح API للحصول على دمج واقعي. '
      : `🤖 تم الدمج بالذكاء الاصطناعي (${res.provider}). `) + res.disclaimer;
    $('compareWrap').classList.remove('hidden');
    setCompare(50);
    status.textContent = '✅ تمت المعاينة';
  } catch (e) {
    if (e.body?.quota) state.quota = e.body.quota;
    status.textContent = e.message === 'QUOTA_EXCEEDED' ? 'انتهت المعاينات المجانية.' : `❌ خطأ: ${e.message}`;
  } finally {
    renderQuota();
  }
}

function setCompare(v) {
  $('compareSlider').value = v;
  $('beforeImg').style.clipPath = `inset(0 ${100 - v}% 0 0)`;
}

init().catch((e) => { console.error(e); document.body.insertAdjacentHTML('afterbegin', `<p style="color:red;padding:10px">تعذّر تشغيل التطبيق: ${e.message}</p>`); });
