// 3D viewer: procedural, true-to-scale furniture built from catalog dimensions.
// Runs fully in the browser — no AI credits used. When an item has a real GLB/USDZ
// file, app.js switches to <model-viewer> instead (with AR on supported phones).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const CM = 0.01; // 1 cm in meters

function mat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.05, ...opts });
}
function box(w, h, d, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
function legs(g, L, W, h, r, material, inset = 0.04) {
  const geo = new THREE.CylinderGeometry(r, r, h, 12);
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const leg = new THREE.Mesh(geo, material);
    leg.position.set(sx * (L / 2 - inset), h / 2, sz * (W / 2 - inset));
    leg.castShadow = true;
    g.add(leg);
  }
}

// Build a simple, recognisable shape for each furniture type. All sizes in meters.
export function buildFurniture(item) {
  const { length, width, height } = item.dimensionsCm;
  const L = length * CM, W = width * CM, H = height * CM;
  const main = mat(item.color);
  const dark = mat('#3b2a1e');
  const metal = mat('#222', { metalness: 0.6, roughness: 0.4 });
  const g = new THREE.Group();

  switch (item.model?.shape) {
    case 'sofa': {
      const legH = 0.08, seatH = 0.42;
      legs(g, L, W, legH, 0.02, dark);
      g.add(box(L, seatH - legH, W, main, 0, legH + (seatH - legH) / 2, 0));
      g.add(box(L, H - seatH, 0.18, main, 0, seatH + (H - seatH) / 2, -W / 2 + 0.09));
      g.add(box(0.16, 0.22, W, main, L / 2 - 0.08, seatH + 0.11, 0));
      g.add(box(0.16, 0.22, W, main, -L / 2 + 0.08, seatH + 0.11, 0));
      for (let i = 0; i < 3; i++) {
        g.add(box(L / 3 - 0.08, 0.1, W - 0.25, mat(item.color, { roughness: 0.9 }), -L / 3 + i * (L / 3), seatH + 0.05, 0.05));
      }
      break;
    }
    case 'sofaL': {
      const seatH = 0.42, depth = 0.9;
      g.add(box(L, seatH, depth, main, 0, seatH / 2, -W / 2 + depth / 2));
      g.add(box(depth, seatH, W - depth, main, L / 2 - depth / 2, seatH / 2, depth / 2));
      g.add(box(L, H - seatH, 0.16, main, 0, seatH + (H - seatH) / 2, -W / 2 + 0.08));
      g.add(box(0.16, H - seatH, W, main, L / 2 - 0.08, seatH + (H - seatH) / 2, 0));
      break;
    }
    case 'table': {
      const top = 0.04;
      g.add(box(L, top, W, main, 0, H - top / 2, 0));
      g.add(box(L - 0.1, 0.02, W - 0.1, main, 0, H * 0.35, 0));
      legs(g, L, W, H - top, 0.022, dark, 0.06);
      break;
    }
    case 'roundTable': {
      const top = new THREE.Mesh(new THREE.CylinderGeometry(L / 2, L / 2, 0.05, 48), main);
      top.position.y = H - 0.025; top.castShadow = true; g.add(top);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(L / 2 - 0.02, 0.015, 8, 48), dark);
      ring.rotation.x = Math.PI / 2; ring.position.y = H - 0.05; g.add(ring);
      legs(g, L * 0.75, W * 0.75, H - 0.05, 0.03, dark, 0.04);
      break;
    }
    case 'wardrobe': {
      g.add(box(L, H, W, main, 0, H / 2, 0));
      const doorW = L / 3;
      for (let i = 0; i < 3; i++) {
        const x = -L / 2 + doorW / 2 + i * doorW;
        const isMirror = i === 1;
        g.add(box(doorW - 0.01, H - 0.06, 0.01,
          isMirror ? mat('#cfe3ea', { metalness: 0.9, roughness: 0.05 }) : mat(item.color, { roughness: 0.5 }),
          x, H / 2, W / 2 + 0.005));
        g.add(box(0.015, 0.25, 0.02, metal, x + (i === 2 ? -doorW / 2 + 0.06 : doorW / 2 - 0.06), H / 2, W / 2 + 0.02));
      }
      break;
    }
    case 'bed': {
      // length = bed length incl. headboard, width = mattress width
      const frameH = 0.35;
      g.add(box(W, frameH, L, main, 0, frameH / 2, 0));
      g.add(box(W - 0.06, 0.22, L - 0.12, mat('#f4f1ea'), 0, frameH + 0.11, 0.03));
      g.add(box(W + 0.04, H, 0.08, main, 0, H / 2, -L / 2));
      for (const s of [-1, 1]) { // nightstands
        const nx = s * (W / 2 + 0.3);
        g.add(box(0.45, 0.5, 0.4, main, nx, 0.25, -L / 2 + 0.25));
        g.add(box(0.2, 0.02, 0.02, metal, nx, 0.38, -L / 2 + 0.46));
      }
      g.add(box(W * 0.35, 0.1, 0.35, mat('#ffffff'), -W * 0.22, frameH + 0.27, -L / 2 + 0.3));
      g.add(box(W * 0.35, 0.1, 0.35, mat('#ffffff'), W * 0.22, frameH + 0.27, -L / 2 + 0.3));
      break;
    }
    case 'desk': {
      g.add(box(L, 0.03, W, main, 0, H - 0.015, 0));
      for (const s of [-1, 1]) g.add(box(0.03, H - 0.03, W - 0.04, metal, s * (L / 2 - 0.03), (H - 0.03) / 2, 0));
      g.add(box(L * 0.35, 0.02, W - 0.1, main, L * 0.28, H + 0.3, -0.03));
      g.add(box(0.02, 0.3, W - 0.1, metal, L * 0.11, H + 0.15, -0.03));
      g.add(box(L * 0.3, 0.5, W - 0.06, main, -L * 0.3, 0.3, 0));
      break;
    }
    case 'tvUnit': {
      g.add(box(L, H - 0.06, W, main, 0, 0.06 + (H - 0.06) / 2, 0));
      g.add(box(L - 0.04, 0.01, W - 0.02, mat('#e8e4dc', { roughness: 0.2 }), 0, H + 0.005, 0));
      for (let i = 0; i < 3; i++) g.add(box(L / 3 - 0.02, H - 0.12, 0.01, mat('#3d3d42'), -L / 3 + i * (L / 3), 0.06 + (H - 0.06) / 2, W / 2 + 0.005));
      legs(g, L, W, 0.06, 0.015, metal, 0.05);
      break;
    }
    default:
      g.add(box(L, H, W, main, 0, H / 2, 0));
  }
  return g;
}

export class Viewer3D {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    container.appendChild(this.renderer.domElement);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8d7c6a, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(3, 5, 4); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
    this.scene.add(sun);

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.ShadowMaterial({ opacity: 0.45 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
    this.floor = floor;
    this.grid = new THREE.GridHelper(6, 12, 0x8a7550, 0x3a332a); // 50 cm squares
    this.grid.material.transparent = true; this.grid.material.opacity = 0.55;
    this.scene.add(floor, this.grid);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.02;

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    // Render only while visible (saves battery when another tab is shown).
    const loop = () => {
      if (container.offsetParent !== null && container.clientWidth > 0) { this.controls.update(); this.renderer.render(this.scene, this.camera); }
      requestAnimationFrame(loop);
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth || 600, h = this.container.clientHeight || 380;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%'; this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  show(item) {
    if (this.object) this.scene.remove(this.object);
    this.object = buildFurniture(item);
    this.scene.add(this.object);
    const size = new THREE.Box3().setFromObject(this.object).getSize(new THREE.Vector3());
    const r = Math.max(size.x, size.y, size.z);
    this.camera.position.set(r * 1.3, r * 1.0, r * 1.7);
    this.controls.target.set(0, size.y / 2, 0);
    this.controls.update();
  }

  // Transparent front-3/4 render of an item, used as the sprite for room staging.
  // Returns { dataUrl, widthPx, heightPx, metersPerPx }.
  static snapshot(item, pxPerMeter = 400) {
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8d7c6a, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(2, 4, 5); scene.add(sun);
    const obj = buildFurniture(item);
    scene.add(obj);
    const bb = new THREE.Box3().setFromObject(obj);
    const size = bb.getSize(new THREE.Vector3());
    const center = bb.getCenter(new THREE.Vector3());

    // Slight elevated front view, orthographic so the width maps linearly to real cm.
    const pad = 1.08;
    const viewW = Math.max(size.x, size.z * 0.3 + size.x) * pad;
    const viewH = (size.y + size.z * 0.35) * pad;
    const cam = new THREE.OrthographicCamera(-viewW / 2, viewW / 2, viewH / 2, -viewH / 2, 0.01, 50);
    cam.position.set(center.x + size.x * 0.12, center.y + size.y * 0.9 + 1.2, center.z + 5);
    cam.lookAt(center);

    const wPx = Math.round(viewW * pxPerMeter), hPx = Math.round(viewH * pxPerMeter);
    // One shared offscreen renderer: browsers cap the number of live WebGL contexts.
    const r = Viewer3D._snapRenderer || (Viewer3D._snapRenderer =
      new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }));
    r.setPixelRatio(1);
    r.setSize(wPx, hPx, false);
    r.setClearColor(0x000000, 0);
    r.render(scene, cam);
    const dataUrl = r.domElement.toDataURL('image/png');
    obj.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    return { dataUrl, widthPx: wPx, heightPx: hPx, metersPerPx: viewW / wPx, realWidthM: viewW };
  }
}
