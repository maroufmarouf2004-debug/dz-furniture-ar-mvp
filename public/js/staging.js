// Room staging: places a true-to-scale furniture photo cutout on a room photo (canvas) with
// contact/drop shadows and light matching, then asks the backend to refine the composite.
// In MOCK_MODE / static demo the composite itself is the result, so no key is needed.
// Items without a cutout photo fall back to a procedural 3D render.
import { Viewer3D } from './viewer3d.js';
import { loadCutout, cutoutSpanM, analyzeLight, drawFurniture, matchCutout, loadImage } from './realism.js';

export const DEFAULT_FLOOR_Y = 0.9; // furniture base sits in the lower third (on the floor, in front of the wall)

export class RoomStager {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.room = null;           // HTMLImageElement
    this.sprite = null;         // { img, realWidthM, widthPx, heightPx }
    this.pos = { x: 0.5, y: DEFAULT_FLOOR_Y }; // bottom-center of furniture, relative to canvas
    this.light = null;
    this.wallWidthCm = 400;
    this.tweak = 1;
    this._bindDrag();
    this.draw();
  }

  async setRoom(src) {
    this.room = await loadImage(src);
    const maxW = 1280;
    const scale = Math.min(1, maxW / this.room.naturalWidth);
    this.canvas.width = Math.round(this.room.naturalWidth * scale);
    this.canvas.height = Math.round(this.room.naturalHeight * scale);
    this.light = analyzeLight(this.room, this.room.naturalWidth, this.room.naturalHeight);
    this.pos = { x: 0.5, y: DEFAULT_FLOOR_Y };
    this.draw();
  }

  async setItem(item) {
    const token = (this._token = (this._token || 0) + 1);
    const cut = await loadCutout(item);
    let sprite;
    if (cut) {
      sprite = { img: cut, photo: true, widthPx: cut.naturalWidth, heightPx: cut.naturalHeight, realWidthM: cutoutSpanM(item) };
    } else {
      const snap = Viewer3D.snapshot(item);
      sprite = { ...snap, img: await loadImage(snap.dataUrl) };
    }
    if (token !== this._token) return; // a newer selection won
    this.sprite = sprite;
    this.draw();
  }

  setWallWidth(cm) { this.wallWidthCm = Math.max(50, Number(cm) || 400); this.draw(); }
  setTweak(pct) { this.tweak = (Number(pct) || 100) / 100; this.draw(); }

  spriteRect() {
    if (!this.sprite) return null;
    const pxPerCm = this.canvas.width / this.wallWidthCm;
    const w = this.sprite.realWidthM * 100 * pxPerCm * this.tweak;
    const h = w * (this.sprite.heightPx / this.sprite.widthPx);
    const cx = this.pos.x * this.canvas.width, by = this.pos.y * this.canvas.height;
    return { x: cx - w / 2, y: by - h, w, h };
  }

  draw({ guides = true } = {}) {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (this.room) ctx.drawImage(this.room, 0, 0, canvas.width, canvas.height);
    else {
      const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
      g.addColorStop(0, '#1a1814'); g.addColorStop(1, '#121113');
      ctx.fillStyle = g; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(240,233,220,.55)'; ctx.font = '500 28px Tajawal, system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('ارفع صورة غرفتك أو استخدم الغرفة التجريبية', canvas.width / 2, canvas.height / 2);
    }
    const r = this.spriteRect();
    if (r && this.room) {
      drawFurniture(ctx, this.sprite.img, r, this.light);
      if (guides) {
        ctx.strokeStyle = 'rgba(201,169,110,.9)'; ctx.setLineDash([6, 4]); ctx.lineWidth = 2;
        ctx.strokeRect(r.x, r.y, r.w, r.h); ctx.setLineDash([]);
      }
    }
  }

  // Clean composite (no guides) as a JPEG data URL for the backend.
  exportComposite() {
    this.draw({ guides: false });
    const url = this.canvas.toDataURL('image/jpeg', 0.9);
    this.draw();
    return url;
  }

  // Transparent furniture image + its rect in room pixels (for Photoroom placement).
  exportSprite() {
    const r = this.spriteRect();
    const matched = matchCutout(this.sprite.img, this.light, r.w, r.h);
    return {
      spriteImage: matched.toDataURL('image/png'),
      placement: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) },
      canvas: { width: this.canvas.width, height: this.canvas.height },
    };
  }

  exportRoomOnly() {
    const c = document.createElement('canvas');
    c.width = this.canvas.width; c.height = this.canvas.height;
    c.getContext('2d').drawImage(this.room, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  }

  _bindDrag() {
    let dragging = false;
    const toRel = (e) => {
      const b = this.canvas.getBoundingClientRect();
      return { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height };
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      dragging = true; this.canvas.setPointerCapture(e.pointerId); this.canvas.style.cursor = 'grabbing';
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const p = toRel(e);
      const r = this.spriteRect();
      const halfH = r ? r.h / this.canvas.height / 2 : 0;
      this.pos = { x: clamp(p.x, 0, 1), y: clamp(p.y + halfH, 0.05, 1) };
      this.draw();
    });
    const end = () => { dragging = false; this.canvas.style.cursor = 'grab'; };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
  }
}

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
