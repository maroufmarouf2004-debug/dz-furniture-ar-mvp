// Room fit: does a catalog item fit a room of L × W cm (optional ceiling height and free wall width)?
// Pure functions (evaluateFit, footprint, loadRoom/saveRoom) + a small top-down floor-plan canvas.
// Rule of thumb used here (approximate, for guidance only):
//   - the item stands against a wall; its length runs along the wall, its depth into the room
//   - walkway left in front of it  >= 90 cm -> "fits",  >= 60 cm -> "tight",  < 60 cm -> "doesn't fit"
//   - height: above the ceiling -> "doesn't fit", less than 10 cm under it -> at best "tight"

export const CLEARANCE = { fits: 90, tight: 60, ceilingGap: 10 };
export const FIT_LABELS = { fits: 'مناسبة', tight: 'ضيّقة', no: 'لا تناسب' };
const RANK = { fits: 2, tight: 1, no: 0 };
const ROOM_KEY = 'dari-ar-room';

// along = side placed against the wall, depth = how far it comes into the room.
// Beds: headboard against the wall, so the mattress width runs along it.
export function footprint(item) {
  const d = item.dimensionsCm;
  return item.model?.shape === 'bed'
    ? { along: d.width, depth: d.length, height: d.height }
    : { along: d.length, depth: d.width, height: d.height };
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

export function normalizeRoom(r) {
  if (!r) return null;
  const length = num(r.length), width = num(r.width);
  if (!length || !width) return null;
  return { length, width, ceiling: num(r.ceiling), wall: num(r.wall) };
}

/**
 * @returns {{status:'fits'|'tight'|'no', walkway:number, side:number, rotation:0|90, wallCm:number, reasons:string[]}}
 */
export function evaluateFit(item, roomIn) {
  const room = normalizeRoom(roomIn);
  if (!room) throw new Error('INVALID_ROOM');
  const f = footprint(item);
  const options = [
    { rotation: 0, wallCm: room.length, other: room.width },   // against a "length" wall
    { rotation: 90, wallCm: room.width, other: room.length },  // against a "width" wall
  ].map((o) => {
    const wallCm = room.wall ? Math.min(room.wall, o.wallCm) : o.wallCm;
    const walkway = o.other - f.depth;
    const side = wallCm - f.along;
    let status;
    if (side < 0 || walkway < 0) status = 'no';
    else status = walkway >= CLEARANCE.fits ? 'fits' : walkway >= CLEARANCE.tight ? 'tight' : 'no';
    return { ...o, wallCm, walkway, side, status };
  });
  options.sort((a, b) => RANK[b.status] - RANK[a.status] || b.walkway - a.walkway);
  const best = options[0];
  const reasons = [];
  let status = best.status;
  if (best.side < 0) reasons.push(`أطول من الجدار المتاح بـ ${Math.abs(Math.round(best.side))} سم`);
  else if (best.walkway < 0) reasons.push('أعمق من الغرفة');
  else if (best.walkway < CLEARANCE.tight) reasons.push(`الممر أمامها ${Math.round(best.walkway)} سم فقط (أقل من ${CLEARANCE.tight})`);
  else if (best.walkway < CLEARANCE.fits) reasons.push(`ممر ${Math.round(best.walkway)} سم (المريح ${CLEARANCE.fits}+)`);
  else reasons.push(`ممر مريح ${Math.round(best.walkway)} سم`);
  if (room.ceiling) {
    const gap = room.ceiling - f.height;
    if (gap < 0) { status = 'no'; reasons.push(`أعلى من السقف بـ ${Math.abs(Math.round(gap))} سم`); }
    else if (gap < CLEARANCE.ceilingGap) {
      if (status === 'fits') status = 'tight';
      reasons.push(`${Math.round(gap)} سم فقط تحت السقف`);
    }
  }
  return { status, walkway: best.walkway, side: best.side, rotation: best.rotation, wallCm: best.wallCm, reasons };
}

export function loadRoom(storage = globalThis.localStorage) {
  try { return normalizeRoom(JSON.parse(storage.getItem(ROOM_KEY) || 'null')); } catch { return null; }
}
export function saveRoom(room, storage = globalThis.localStorage) {
  const r = normalizeRoom(room);
  if (r) storage.setItem(ROOM_KEY, JSON.stringify(r)); else storage.removeItem(ROOM_KEY);
  return r;
}
// Width (cm) of the wall used to auto-size furniture in the photo / camera overlay.
export const roomWallWidth = (room) => (room ? room.wall || room.length : null);

// ---------- Top-down floor plan ----------
export class FloorPlan {
  constructor(canvas, { onChange } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.room = null; this.item = null;
    this.pos = null;   // item centre in cm
    this.rot = 0;      // 0 or 90
    this.onChange = onChange;
    this._bind();
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  setRoom(room) { this.room = normalizeRoom(room); this._reset(); }
  setItem(item) { this.item = item; this._reset(); }
  rotate() { this.rot = this.rot ? 0 : 90; this._clamp(); this.draw(); }

  size() { // footprint in plan axes (x = room length, y = room width)
    const f = footprint(this.item);
    return this.rot ? { w: f.depth, h: f.along } : { w: f.along, h: f.depth };
  }

  _reset() {
    if (!this.room || !this.item) { this.draw(); return; }
    const fit = evaluateFit(this.item, this.room);
    this.rot = fit.rotation;
    const s = this.size();
    // Start against the top wall (rot 0) or the right wall (rot 90), centred.
    this.pos = this.rot ? { x: this.room.length - s.w / 2, y: this.room.width / 2 } : { x: this.room.length / 2, y: s.h / 2 };
    this._clamp();
    this.draw();
  }

  _clamp() {
    if (!this.pos) return;
    const s = this.size(), R = this.room;
    const cl = (v, half, max) => (half * 2 > max ? max / 2 : Math.min(max - half, Math.max(half, v)));
    this.pos = { x: cl(this.pos.x, s.w / 2, R.length), y: cl(this.pos.y, s.h / 2, R.width) };
  }

  // Free space between the item and each wall + the walkway in front (the larger gap on its depth axis).
  metrics() {
    const s = this.size(), R = this.room, p = this.pos;
    const gaps = { left: p.x - s.w / 2, right: R.length - (p.x + s.w / 2), top: p.y - s.h / 2, bottom: R.width - (p.y + s.h / 2) };
    const walkway = this.rot ? Math.max(gaps.left, gaps.right) : Math.max(gaps.top, gaps.bottom);
    const outside = s.w > R.length + 0.5 || s.h > R.width + 0.5;
    const status = outside || walkway < CLEARANCE.tight ? 'no' : walkway < CLEARANCE.fits ? 'tight' : 'fits';
    return { gaps, walkway, status, outside };
  }

  _layout() {
    const b = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(200, Math.round(b.width)), H = Math.max(160, Math.round(b.height));
    if (this.canvas.width !== W * dpr || this.canvas.height !== H * dpr) { this.canvas.width = W * dpr; this.canvas.height = H * dpr; }
    const pad = 34;
    const k = this.room ? Math.min((W - pad * 2) / this.room.length, (H - pad * 2) / this.room.width) : 1;
    const ox = (W - (this.room ? this.room.length * k : 0)) / 2, oy = (H - (this.room ? this.room.width * k : 0)) / 2;
    return { W, H, dpr, k, ox, oy };
  }

  draw() {
    const { ctx } = this;
    const L = this._layout(); this.L = L;
    ctx.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    ctx.clearRect(0, 0, L.W, L.H);
    ctx.font = '500 12px Tajawal, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (!this.room) {
      ctx.fillStyle = 'rgba(240,233,220,.55)';
      ctx.fillText('أدخل مقاسات غرفتك لعرض المخطط', L.W / 2, L.H / 2);
      return;
    }
    const R = this.room, { k, ox, oy } = L;
    // floor + 50 cm grid
    ctx.fillStyle = 'rgba(255,255,255,.03)'; ctx.fillRect(ox, oy, R.length * k, R.width * k);
    ctx.strokeStyle = 'rgba(201,169,110,.12)'; ctx.lineWidth = 1;
    for (let x = 50; x < R.length; x += 50) { ctx.beginPath(); ctx.moveTo(ox + x * k, oy); ctx.lineTo(ox + x * k, oy + R.width * k); ctx.stroke(); }
    for (let y = 50; y < R.width; y += 50) { ctx.beginPath(); ctx.moveTo(ox, oy + y * k); ctx.lineTo(ox + R.length * k, oy + y * k); ctx.stroke(); }
    ctx.strokeStyle = '#c9a96e'; ctx.lineWidth = 3; ctx.strokeRect(ox, oy, R.length * k, R.width * k);
    ctx.fillStyle = 'rgba(240,233,220,.75)';
    ctx.fillText(`${R.length} سم`, ox + (R.length * k) / 2, oy - 14);
    ctx.save(); ctx.translate(ox - 14, oy + (R.width * k) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(`${R.width} سم`, 0, 0); ctx.restore();
    if (!this.item || !this.pos) return;

    const s = this.size(), m = this.metrics();
    const x = ox + (this.pos.x - s.w / 2) * k, y = oy + (this.pos.y - s.h / 2) * k;
    const col = { fits: '#7fbf8e', tight: '#e0b45a', no: '#e06c5f' }[m.status];
    // walkway band in front of the item
    ctx.fillStyle = col + '22';
    if (this.rot) {
      const front = m.gaps.left >= m.gaps.right ? 'left' : 'right';
      const bx = front === 'left' ? ox : x + s.w * k;
      ctx.fillRect(bx, y, m.gaps[front] * k, s.h * k);
    } else {
      const front = m.gaps.top >= m.gaps.bottom ? 'top' : 'bottom';
      const by = front === 'top' ? oy : y + s.h * k;
      ctx.fillRect(x, by, s.w * k, m.gaps[front] * k);
    }
    ctx.fillStyle = col + '55'; ctx.strokeStyle = col; ctx.lineWidth = 2;
    roundRect(ctx, x, y, s.w * k, s.h * k, 6); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#f3ece0'; ctx.font = '700 12px Tajawal, system-ui, sans-serif';
    ctx.fillText(`${s.w}×${s.h}`, x + (s.w * k) / 2, y + (s.h * k) / 2);
    ctx.font = '500 12px Tajawal, system-ui, sans-serif'; ctx.fillStyle = col;
    ctx.fillText(`ممر ${Math.max(0, Math.round(m.walkway))} سم`, ox + (R.length * k) / 2, oy + R.width * k + 16);
    this.onChange?.(m);
  }

  _bind() {
    let drag = null;
    const toCm = (e) => {
      const b = this.canvas.getBoundingClientRect(), L = this.L;
      return { x: (e.clientX - b.left - L.ox) / L.k, y: (e.clientY - b.top - L.oy) / L.k };
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.pos) return;
      const p = toCm(e);
      drag = { dx: this.pos.x - p.x, dy: this.pos.y - p.y };
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const p = toCm(e);
      this.pos = { x: p.x + drag.dx, y: p.y + drag.dy };
      this._clamp(); this.draw();
    });
    const end = () => { drag = null; };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
    this.canvas.addEventListener('dblclick', () => this.rotate());
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
