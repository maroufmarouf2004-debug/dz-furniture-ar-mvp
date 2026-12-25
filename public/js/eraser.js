// «إفراغ الغرفة» UI: the customer paints over their old furniture (brush), corrects with the eraser,
// then fills locally (inpaint.js, offline) or with AI (erase-ai.js, own key). Undo, reset, before/after.
// The emptied photo is handed back (onUse) and becomes the room used for placement.
import { inpaint, paintLine, maskCount, featherMask, blendByAlpha, markedImage } from './inpaint.js';

const MAX_W = 1280, HISTORY = 10;

export class RoomEraser {
  constructor({ canvas, onChange } = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d', { willReadFrequently: true });
    this.onChange = onChange || (() => {});
    this.tool = 'brush'; this.brush = 28; // brush radius in image px
    this.original = null; this.image = null; this.mask = null; this.history = [];
    this._bind();
  }

  get w() { return this.canvas.width; } get h() { return this.canvas.height; }
  get ready() { return !!this.image; }
  get edited() { return this.history.some((s) => s.kind === 'fill'); }
  get hasMask() { return !!this.mask && maskCount(this.mask) > 0; }

  async load(src) {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('تعذّر فتح الصورة')); i.src = src; });
    const s = Math.min(1, MAX_W / img.naturalWidth);
    this.canvas.width = Math.max(1, Math.round(img.naturalWidth * s)); this.canvas.height = Math.max(1, Math.round(img.naturalHeight * s));
    this.ctx.drawImage(img, 0, 0, this.w, this.h);
    this.original = this.ctx.getImageData(0, 0, this.w, this.h);
    this.image = new ImageData(new Uint8ClampedArray(this.original.data), this.w, this.h);
    this.mask = new Uint8Array(this.w * this.h); this.history = [];
    this.draw(); this.onChange();
  }

  setTool(t) { this.tool = t === 'eraser' ? 'eraser' : 'brush'; }
  /** slider value in screen px → image px */
  setBrush(screenPx) { const b = this.canvas.getBoundingClientRect(); this.brush = Math.max(3, Number(screenPx) * (this.w / Math.max(1, b.width || this.w))); }

  draw() {
    if (!this.image) return;
    this.ctx.putImageData(this.image, 0, 0);
    if (!this.hasMask) return;
    const ov = this.ctx.getImageData(0, 0, this.w, this.h), d = ov.data;
    for (let i = 0; i < this.mask.length; i++) if (this.mask[i]) { d[i * 4] = d[i * 4] * 0.45 + 255 * 0.55; d[i * 4 + 1] *= 0.45; d[i * 4 + 2] = d[i * 4 + 2] * 0.45 + 60 * 0.55; }
    this.ctx.putImageData(ov, 0, 0);
  }

  _push(kind) {
    this.history.push({ kind, image: new Uint8ClampedArray(this.image.data), mask: new Uint8Array(this.mask) });
    if (this.history.length > HISTORY) this.history.shift();
  }
  undo() {
    const s = this.history.pop(); if (!s) return false;
    this.image = new ImageData(s.image, this.w, this.h); this.mask = s.mask; this.draw(); this.onChange(); return true;
  }
  clearMask() { if (!this.hasMask) return; this._push('mask'); this.mask.fill(0); this.draw(); this.onChange(); }
  reset() {
    if (!this.original) return;
    this.image = new ImageData(new Uint8ClampedArray(this.original.data), this.w, this.h);
    this.mask = new Uint8Array(this.w * this.h); this.history = []; this.draw(); this.onChange();
  }

  /** Offline fill of the painted area. Yields to the UI first so the spinner shows. */
  async fillLocal() {
    if (!this.hasMask) throw new Error('NO_MASK');
    await new Promise((r) => setTimeout(r, 30));
    this._push('fill');
    const out = inpaint(this.image.data, this.w, this.h, this.mask);
    this.image = new ImageData(out, this.w, this.h); this.mask.fill(0); this.draw(); this.onChange();
  }

  /** AI fill: run(markedDataUrl, roomDataUrl) → AI image data URL; only the painted area (feathered) is kept. */
  async fillAI(run) {
    if (!this.hasMask) throw new Error('NO_MASK');
    const room = this._toDataUrl(this.image.data);
    const marked = this._toDataUrl(markedImage(this.image.data, this.mask));
    const aiUrl = await run({ markedDataUrl: marked, roomDataUrl: room, canvas: { width: this.w, height: this.h } });
    const ai = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('INVALID_RESPONSE')); i.src = aiUrl; });
    const c = document.createElement('canvas'); c.width = this.w; c.height = this.h;
    const cx = c.getContext('2d', { willReadFrequently: true }); cx.drawImage(ai, 0, 0, this.w, this.h);
    const aiPx = cx.getImageData(0, 0, this.w, this.h).data;
    this._push('fill');
    const grow = Math.round(Math.max(4, this.w / 160)), feather = Math.round(Math.max(3, this.w / 200));
    const out = blendByAlpha(this.image.data, aiPx, featherMask(this.mask, this.w, this.h, grow, feather));
    this.image = new ImageData(out, this.w, this.h); this.mask.fill(0); this.draw(); this.onChange();
  }

  _toDataUrl(px, q = 0.9) {
    const c = document.createElement('canvas'); c.width = this.w; c.height = this.h;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), this.w, this.h), 0, 0);
    return c.toDataURL('image/jpeg', q);
  }
  originalDataUrl() { return this.original ? this._toDataUrl(this.original.data) : ''; }
  resultDataUrl() { return this.image ? this._toDataUrl(this.image.data, 0.92) : ''; }

  _bind() {
    let last = null;
    const pt = (e) => { const b = this.canvas.getBoundingClientRect(); return { x: (e.clientX - b.left) / b.width * this.w, y: (e.clientY - b.top) / b.height * this.h }; };
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.image) return;
      e.preventDefault(); this.canvas.setPointerCapture(e.pointerId);
      this._push('mask'); last = pt(e);
      paintLine(this.mask, this.w, this.h, last, last, this.brush, this.tool === 'brush' ? 1 : 0); this._sched();
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!last) return; const p = pt(e);
      paintLine(this.mask, this.w, this.h, last, p, this.brush, this.tool === 'brush' ? 1 : 0); last = p; this._sched();
    });
    const end = () => { if (last) { last = null; this.draw(); this.onChange(); } };
    this.canvas.addEventListener('pointerup', end); this.canvas.addEventListener('pointercancel', end);
  }
  _sched() { if (this._raf) return; this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); }); }
}
