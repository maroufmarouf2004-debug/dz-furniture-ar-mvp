// Camera mode: live rear camera as background + the furniture on top. Default is the photographic
// cutout (product photo with contact/drop shadow and light matching, drawn on a 2D canvas); a 3D toggle
// switches to the PBR procedural model (true 3D rotation). Both share one floor anchor, so one finger
// drags, two fingers pinch-scale (and rotate in 3D); the rotate buttons mirror the photo.
// capture() flattens camera frame + furniture into images for the staging (before/after) flow.
// When getUserMedia is missing or denied, a photo picked with <input capture="environment"> is used instead.
import * as THREE from 'three';
import { buildFurniture, setupRenderer, roomEnvironment, keyLight, disposeObject } from './viewer3d.js';
import { loadCutout, cutoutSpanM, analyzeLight, drawFurniture, matchCutout } from './realism.js';

const TILT = THREE.MathUtils.degToRad(16);
const FLOOR_LINE = 0.86; // default base position, fraction of the frame height // camera looks slightly down at the floor

export class CameraMode {
  constructor({ stage, video, photo, overlay, onStatus }) {
    this.stage = stage; this.video = video; this.photo = photo; this.overlay = overlay;
    this.onStatus = onStatus || (() => {});
    this.stream = null; this.source = null; // 'video' | 'photo' | null
    this.viewWidthCm = 300;                  // real width that the screen width represents
    this.userScale = 1; this.userRot = 0; this.flip = false;
    this.mode = 'photo';                     // 'photo' (cutout) | '3d'
    this.cutout = null; this.light = null;

    this.renderer = setupRenderer(new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }));
    this.renderer.setClearColor(0x000000, 0);
    overlay.appendChild(this.renderer.domElement);
    this.photoCanvas = document.createElement('canvas');
    this.photoCanvas.className = 'cam-photo-layer';
    overlay.appendChild(this.photoCanvas);

    this.scene = new THREE.Scene();
    this.scene.environment = roomEnvironment(this.renderer);
    const sun = keyLight(1.4);
    Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.5, far: 30 });
    this.sun = sun; this.scene.add(sun, sun.target);
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.ShadowMaterial({ opacity: 0.35 }));
    this.shadow.rotation.x = -Math.PI / 2; this.shadow.receiveShadow = true;
    this.anchor = new THREE.Group(); // position on the floor + user rotation/scale
    this.anchor.add(this.shadow);
    this.scene.add(this.anchor);

    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
    this.ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.ray = new THREE.Raycaster();

    this._bindGestures();
    new ResizeObserver(() => this.resize()).observe(stage);
    this.resize();
    const loop = () => { if (this.active) this.render(); requestAnimationFrame(loop); };
    loop();
  }

  async setItem(item) {
    if (this.object) { this.anchor.remove(this.object); disposeObject(this.object); }
    this.item = item;
    this.object = buildFurniture(item);
    this.object.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this.anchor.add(this.object);
    this.cutout = null;
    this.resetPlacement();
    const cut = await loadCutout(item);
    if (this.item === item) { this.cutout = cut; this._syncMode(); this.render(); }
  }

  setMode(mode) { this.mode = mode === '3d' ? '3d' : 'photo'; this._syncMode(); this.render(); return this.mode; }
  usingPhoto() { return this.mode === 'photo' && !!this.cutout; }
  _syncMode() {
    const photo = this.usingPhoto();
    this.object.visible = !photo; this.shadow.visible = !photo;
    this.photoCanvas.style.display = photo ? 'block' : 'none';
  }

  setViewWidth(cm) { this.viewWidthCm = Math.max(80, Number(cm) || 300); this.resize(); }
  // Default: base centred, on the floor line in the lower third of the frame.
  resetPlacement() {
    this.userScale = 1; this.userRot = 0; this.flip = false;
    const p = this.camera && this._floorAtNdc(0, -((this.floorLine || FLOOR_LINE) * 2 - 1));
    if (p) this.anchor.position.set(0, 0, THREE.MathUtils.clamp(p.z, -20, 4)); else this.anchor.position.set(0, 0, 0.6);
    this._apply();
  }
  _floorAtNdc(x, y) {
    this.camera.updateMatrixWorld();
    this.ray.setFromCamera(new THREE.Vector2(x, y), this.camera);
    const p = new THREE.Vector3();
    return this.ray.ray.intersectPlane(this.ground, p) ? p : null;
  }
  rotateBy(deg) {
    if (this.usingPhoto()) { this.flip = !this.flip; this.render(); return; } // a photo can only be mirrored
    this.userRot += THREE.MathUtils.degToRad(deg); this._apply();
  }
  scaleBy(f) { this.userScale = THREE.MathUtils.clamp(this.userScale * f, 0.3, 3); this._apply(); }
  _apply() { this.anchor.rotation.y = this.userRot; this.anchor.scale.setScalar(this.userScale); this.render?.(); }

  resize() {
    const w = this.stage.clientWidth || 360, h = this.stage.clientHeight || 640;
    this.renderer.setSize(w, h, false);
    Object.assign(this.renderer.domElement.style, { width: '100%', height: '100%' });
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    this.photoCanvas.width = Math.round(w * pr); this.photoCanvas.height = Math.round(h * pr);
    // Orthographic: the screen width always maps to viewWidthCm, so the furniture is true-to-scale
    // relative to a wall that fills the screen width.
    const vw = this.viewWidthCm / 100, vh = vw * (h / w);
    Object.assign(this.camera, { left: -vw / 2, right: vw / 2, top: vh / 2, bottom: -vh / 2 });
    const dist = 12;
    // Floor origin sits ~72% down the screen.
    this.camera.position.set(0, Math.sin(TILT) * dist, Math.cos(TILT) * dist);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    const shift = vh * 0.22; // move the view up so y=0 lands in the lower part of the frame
    this.camera.top += shift; this.camera.bottom += shift;
    this.camera.updateProjectionMatrix();
    if (!this._placed && this.object) { this._placed = true; this.resetPlacement(); }
    this.render();
  }

  render() {
    if (!this.camera || !this.photoCanvas) return;
    this.renderer.render(this.scene, this.camera);
    if (this.usingPhoto()) {
      const c = this.photoCanvas, ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      const src = this._sourceEl();
      if (src && !this.light) this._refreshLight();
      drawFurniture(ctx, this.cutout, this.photoRect(c.width, c.height), this.light, { flip: this.flip });
    }
  }

  // Screen rect of the cutout in a W×H frame: base centre = projected floor anchor, width = real span.
  photoRect(W, H) {
    const p = this.anchor.position.clone().project(this.camera);
    const bx = (p.x * 0.5 + 0.5) * W, by = (-p.y * 0.5 + 0.5) * H;
    const pxPerM = W / (this.viewWidthCm / 100);
    const w = cutoutSpanM(this.item) * pxPerM * this.userScale;
    const h = w * (this.cutout.naturalHeight / this.cutout.naturalWidth);
    return { x: bx - w / 2, y: by - h, w, h };
  }

  _sourceEl() {
    if (this.source === 'video' && this.video.videoWidth) return { el: this.video, w: this.video.videoWidth, h: this.video.videoHeight };
    if (this.source === 'photo' && this.photo.naturalWidth) return { el: this.photo, w: this.photo.naturalWidth, h: this.photo.naturalHeight };
    return null;
  }
  _refreshLight() {
    const s = this._sourceEl();
    if (s) this.light = analyzeLight(s.el, s.w, s.h);
  }

  // ---- sources ----
  async start() {
    this.active = true;
    if (this.stream) return 'video';
    if (!navigator.mediaDevices?.getUserMedia) { this.onStatus('unsupported'); return null; }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      this.video.srcObject = this.stream;
      this.video.setAttribute('playsinline', ''); this.video.muted = true;
      await this.video.play();
      this.source = 'video';
      this.video.classList.remove('hidden'); this.photo.classList.add('hidden');
      this.onStatus('live');
      this.light = null;
      clearInterval(this._lightTimer);
      this._lightTimer = setInterval(() => { if (this.active && this.source === 'video') this._refreshLight(); }, 1500);
      return 'video';
    } catch (e) {
      console.warn('getUserMedia failed', e);
      this.stream = null;
      this.onStatus(e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'denied' : 'unavailable');
      return null;
    }
  }

  stop() {
    this.active = false;
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    this.video.srcObject = null;
    if (this.source === 'video') this.source = null;
  }

  async usePhoto(dataUrl) {
    this.stop(); this.active = true;
    await new Promise((res, rej) => { this.photo.onload = res; this.photo.onerror = rej; this.photo.src = dataUrl; });
    this.source = 'photo';
    this.photo.classList.remove('hidden'); this.video.classList.add('hidden');
    this.light = null; this._refreshLight();
    this.onStatus('photo');
    this.render();
  }

  // ---- capture ----
  capture() {
    if (!this.source || !this.object) throw new Error('NO_SOURCE');
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    const s = Math.min(2, 1600 / Math.max(w, h)) || 1;
    const W = Math.round(w * s), H = Math.round(h * s);
    const out = document.createElement('canvas'); out.width = W; out.height = H;
    const ctx = out.getContext('2d');
    const src = this.source === 'video' ? this.video : this.photo;
    const sw = this.source === 'video' ? src.videoWidth : src.naturalWidth;
    const sh = this.source === 'video' ? src.videoHeight : src.naturalHeight;
    const k = Math.max(W / sw, H / sh); // object-fit: cover
    ctx.drawImage(src, (W - sw * k) / 2, (H - sh * k) / 2, sw * k, sh * k);
    const roomImage = out.toDataURL('image/jpeg', 0.9);

    if (this.usingPhoto()) {
      // photographic cutout, light-matched to this exact frame
      const light = analyzeLight(out, W, H);
      const r = this.photoRect(W, H);
      drawFurniture(ctx, this.cutout, r, light, { flip: this.flip });
      const sprite = matchCutout(this.cutout, light, r.w, r.h, { flip: this.flip });
      const rect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
      return { roomImage, compositeImage: out.toDataURL('image/jpeg', 0.9), spriteImage: sprite.toDataURL('image/png'), placement: rect, canvas: { width: W, height: H } };
    }

    // 3D: furniture alone (no shadow plane) -> sprite + its rect, for providers that place it exactly
    this.shadow.visible = false; this.render();
    const sprite = trimAlpha(this.renderer.domElement, W, H);
    this.shadow.visible = true; this.render();
    ctx.drawImage(this.renderer.domElement, 0, 0, W, H);
    const compositeImage = out.toDataURL('image/jpeg', 0.9);
    return { roomImage, compositeImage, spriteImage: sprite?.dataUrl, placement: sprite?.rect, canvas: { width: W, height: H } };
  }

  // ---- gestures ----
  _floorPoint(clientX, clientY) {
    const b = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - b.left) / b.width) * 2 - 1, -((clientY - b.top) / b.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const p = new THREE.Vector3();
    return this.ray.ray.intersectPlane(this.ground, p) ? p : null;
  }

  _bindGestures() {
    const el = this.overlay;
    const pts = new Map();
    let g = null;
    const two = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(b.x - a.x, b.y - a.y), a: Math.atan2(b.y - a.y, b.x - a.x) }; };
    const startGesture = () => {
      if (pts.size === 1) {
        const [p] = [...pts.values()];
        const f = this._floorPoint(p.x, p.y);
        g = f ? { type: 'drag', off: this.anchor.position.clone().sub(f) } : null;
      } else if (pts.size >= 2) {
        const t = two();
        g = { type: 'pinch', d0: t.d, a0: t.a, s0: this.userScale, r0: this.userRot };
      }
    };
    el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); startGesture(); });
    el.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!g) return;
      if (g.type === 'drag' && pts.size === 1) {
        const f = this._floorPoint(e.clientX, e.clientY);
        if (f) {
          const p = f.add(g.off);
          this.anchor.position.set(THREE.MathUtils.clamp(p.x, -6, 6), 0, THREE.MathUtils.clamp(p.z, -20, 4));
          this.render();
        }
      } else if (g.type === 'pinch' && pts.size >= 2) {
        const t = two();
        this.userScale = THREE.MathUtils.clamp(g.s0 * (t.d / Math.max(1, g.d0)), 0.3, 3);
        if (!this.usingPhoto()) this.userRot = g.r0 - (t.a - g.a0);
        this._apply();
      }
    });
    const up = (e) => { pts.delete(e.pointerId); startGesture(); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => { e.preventDefault(); this.scaleBy(e.deltaY < 0 ? 1.05 : 1 / 1.05); }, { passive: false });
  }
}

// Crop a canvas to its non-transparent pixels. Returns { dataUrl, rect } in a W×H frame, or null.
function trimAlpha(srcCanvas, W, H) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.drawImage(srcCanvas, 0, 0, W, H);
  const { data } = ctx.getImageData(0, 0, W, H);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (data[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) return null;
  const rect = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  const t = document.createElement('canvas'); t.width = rect.w; t.height = rect.h;
  t.getContext('2d').drawImage(c, x0, y0, rect.w, rect.h, 0, 0, rect.w, rect.h);
  return { dataUrl: t.toDataURL('image/png'), rect };
}
