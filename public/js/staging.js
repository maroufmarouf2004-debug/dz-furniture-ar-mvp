// Room staging: places a true-to-scale furniture photo cutout on a room photo (canvas) with
// contact/drop shadows and light matching, then asks the backend to refine the composite.
// In MOCK_MODE / static demo the composite itself is the result, so no key is needed.
// Items without a cutout photo fall back to a procedural 3D render.
import { Viewer3D } from './viewer3d.js';
import { loadCutout, cutoutSpanM, analyzeLight, drawFurniture, matchCutout, loadImage } from './realism.js';
import { freshCorners, isIdentityCorners, quadFromRect, quadBBox, cornerOffsetFor, isConvexQuad, warpImageData } from './warp.js';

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
    this.corners = freshCorners(); // corner pin (perspective) offsets, fractions of the rect
    this.onCornersChange = null;
    this._warp = null;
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
    this.resetCorners();
  }

  /** Corner pin back to the plain rectangle (button «إعادة ضبط المنظور»). */
  resetCorners() { this.corners = freshCorners(); this._warp = null; this.draw(); this.onCornersChange?.(false); }
  hasPerspective() { return !isIdentityCorners(this.corners); }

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
    this.resetCorners();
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

  /**
   * The sprite as placed: corner-pinned (perspective-warped canvas + its bbox) when the user moved a
   * corner, else the plain image and rect. Cached per size/corners.
   */
  placedSprite() {
    const r = this.spriteRect();
    if (!r) return null;
    const quad = quadFromRect(r, this.corners);
    if (isIdentityCorners(this.corners) || !isConvexQuad(quad)) return { img: this.sprite.img, rect: r, quad: quadFromRect(r) };
    const bb = quadBBox(quad);
    const key = [Math.round(r.w), Math.round(r.h), bb.x - Math.round(r.x), bb.y - Math.round(r.y), ...this.corners.flatMap((c) => [c.dx.toFixed(4), c.dy.toFixed(4)])].join('|');
    if (this._warp?.key !== key || this._warp.img !== this.sprite.img) {
      const sw = Math.max(1, Math.round(r.w)), sh = Math.max(1, Math.round(r.h));
      const sc = document.createElement('canvas'); sc.width = sw; sc.height = sh;
      const sx = sc.getContext('2d', { willReadFrequently: true }); sx.drawImage(this.sprite.img, 0, 0, sw, sh);
      const src = sx.getImageData(0, 0, sw, sh).data;
      const local = quad.map(([x, y]) => [x - bb.x, y - bb.y]);
      const out = document.createElement('canvas'); out.width = bb.w; out.height = bb.h;
      const ox = out.getContext('2d'); const id = ox.createImageData(bb.w, bb.h);
      id.data.set(warpImageData(src, sw, sh, local, bb.w, bb.h)); ox.putImageData(id, 0, 0);
      this._warp = { key, img: this.sprite.img, canvas: out, off: { x: bb.x - r.x, y: bb.y - r.y } };
    }
    const off = this._warp.off;
    return { img: this._warp.canvas, rect: { x: r.x + off.x, y: r.y + off.y, w: this._warp.canvas.width, h: this._warp.canvas.height }, quad };
  }

  handleRadius() { const b = this.canvas.getBoundingClientRect(); return 24 * (this.canvas.width / Math.max(1, b.width || this.canvas.width)); }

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
    const placed = this.room && this.placedSprite();
    if (placed) {
      drawFurniture(ctx, placed.img, placed.rect, this.light);
      if (guides) {
        const q = placed.quad;
        ctx.strokeStyle = 'rgba(201,169,110,.9)'; ctx.setLineDash([6, 4]); ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(q[0][0], q[0][1]); for (let i = 1; i < 4; i++) ctx.lineTo(q[i][0], q[i][1]); ctx.closePath(); ctx.stroke();
        ctx.setLineDash([]);
        const hr = Math.max(7, this.handleRadius() * 0.45); // corner-pin handles (touch target = handleRadius)
        for (const [x, y] of q) {
          ctx.beginPath(); ctx.arc(x, y, hr, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(201,169,110,.95)'; ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(18,17,19,.85)'; ctx.stroke();
        }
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
    const { img, rect: r, quad } = this.placedSprite();
    const matched = matchCutout(img, this.light, r.w, r.h);
    return {
      quad: quad.map(([x, y]) => [Math.round(x), Math.round(y)]),
      perspective: this.hasPerspective(),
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
    let dragging = false, corner = -1;
    const toCanvas = (e) => {
      const b = this.canvas.getBoundingClientRect();
      return { x: (e.clientX - b.left) / b.width * this.canvas.width, y: (e.clientY - b.top) / b.height * this.canvas.height, rx: (e.clientX - b.left) / b.width, ry: (e.clientY - b.top) / b.height };
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      const p = toCanvas(e);
      corner = -1;
      const placed = this.room && this.sprite ? this.placedSprite() : null;
      if (placed) { // grab the nearest corner-pin handle when the finger is on it
        const R = this.handleRadius();
        let best = R * R;
        placed.quad.forEach(([x, y], i) => { const d = (x - p.x) ** 2 + (y - p.y) ** 2; if (d <= best) { best = d; corner = i; } });
      }
      dragging = true; this.canvas.setPointerCapture(e.pointerId); this.canvas.style.cursor = 'grabbing';
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const p = toCanvas(e);
      const r = this.spriteRect();
      if (corner >= 0 && r) {
        const next = this.corners.map((c) => ({ ...c }));
        next[corner] = cornerOffsetFor(r, corner, p.x, p.y);
        if (isConvexQuad(quadFromRect(r, next))) { this.corners = next; this.onCornersChange?.(this.hasPerspective()); }
        this._schedule();
        return;
      }
      const halfH = r ? r.h / this.canvas.height / 2 : 0;
      this.pos = { x: clamp(p.rx, 0, 1), y: clamp(p.ry + halfH, 0.05, 1) };
      this._schedule();
    });
    const end = () => { dragging = false; corner = -1; this.canvas.style.cursor = 'grab'; };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
  }

  _schedule() { // one redraw per frame while dragging (the perspective warp is per-pixel)
    if (this._raf) return;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(f, 16);
    this._raf = raf(() => { this._raf = 0; this.draw(); });
  }
}

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
