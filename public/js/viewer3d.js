// 3D viewer: procedural, true-to-scale furniture built from catalog dimensions.
// Physically based look: rounded edges, canvas-generated fabric / wood / marble textures
// (colour + normal + roughness), RoomEnvironment image-based lighting, ACES tone mapping,
// soft shadows on a shadow-catcher floor. Tuned for low-end Android (pixel ratio cap, 1024 shadows).
// When an item has a real GLB/USDZ file, app.js switches to <model-viewer> instead (AR on phones).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const CM = 0.01; // 1 cm in meters
export const MAX_PIXEL_RATIO = 1.75;

// ---------------------------------------------------------------- textures
const texCache = new Map();
function rand(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function hexRgb(hex) { const n = parseInt(String(hex || '#888888').replace('#', ''), 16) || 0x888888; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

// Height field (0..1 Float32Array) -> { map, normalMap, roughnessMap } canvases.
function bakeMaps(size, height, colorAt, roughAt, strength) {
  const mk = () => { const c = document.createElement('canvas'); c.width = c.height = size; return c; };
  const cC = mk(), cN = mk(), cR = mk();
  const dC = cC.getContext('2d').createImageData(size, size);
  const dN = cN.getContext('2d').createImageData(size, size);
  const dR = cR.getContext('2d').createImageData(size, size);
  const h = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4, v = h(x, y);
      const [r, g, b] = colorAt(v, x, y);
      dC.data[i] = r; dC.data[i + 1] = g; dC.data[i + 2] = b; dC.data[i + 3] = 255;
      const dx = (h(x + 1, y) - h(x - 1, y)) * strength, dy = (h(x, y + 1) - h(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      dN.data[i] = (-dx / len * 0.5 + 0.5) * 255; dN.data[i + 1] = (dy / len * 0.5 + 0.5) * 255; dN.data[i + 2] = (1 / len * 0.5 + 0.5) * 255; dN.data[i + 3] = 255;
      const rr = roughAt(v) * 255; dR.data[i] = dR.data[i + 1] = dR.data[i + 2] = rr; dR.data[i + 3] = 255;
    }
  }
  cC.getContext('2d').putImageData(dC, 0, 0); cN.getContext('2d').putImageData(dN, 0, 0); cR.getContext('2d').putImageData(dR, 0, 0);
  const tex = (c, srgb) => {
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t;
  };
  return { map: tex(cC, true), normalMap: tex(cN), roughnessMap: tex(cR) };
}

function fabricMaps(color) {
  const key = 'fabric' + color; if (texCache.has(key)) return texCache.get(key);
  const S = 128, H = new Float32Array(S * S), rnd = rand(7), [cr, cg, cb] = hexRgb(color);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    // basket weave: alternating warp/weft threads + fibre noise
    const warp = Math.sin((x / S) * Math.PI * 2 * 32) * 0.5 + 0.5, weft = Math.sin((y / S) * Math.PI * 2 * 32) * 0.5 + 0.5;
    const cell = ((Math.floor(x / 4) + Math.floor(y / 4)) & 1) ? warp : weft;
    H[y * S + x] = cell * 0.45 + rnd() * 0.55;
  }
  const m = bakeMaps(S, H, (v) => { const k = 0.9 + v * 0.14; return [cr * k, cg * k, cb * k].map((c) => Math.min(255, c)); }, (v) => 0.85 + v * 0.12, 1.4);
  texCache.set(key, m); return m;
}

function woodMaps(color) {
  const key = 'wood' + color; if (texCache.has(key)) return texCache.get(key);
  const S = 256, H = new Float32Array(S * S), rnd = rand(11), [cr, cg, cb] = hexRgb(color);
  const knots = Array.from({ length: 3 }, () => [rnd() * S, rnd() * S]);
  for (let y = 0; y < S; y++) {
    const wob = Math.sin(y * 0.031) * 6 + Math.sin(y * 0.11) * 1.5;
    for (let x = 0; x < S; x++) {
      let d = x + wob;
      for (const [kx, ky] of knots) { const r = Math.hypot(x - kx, (y - ky) * 0.35); d += 10 * Math.exp(-r * r / 300); }
      const ring = Math.sin(d * 0.9 + Math.sin(d * 0.07) * 2.5) * 0.5 + 0.5;
      H[y * S + x] = Math.pow(ring, 3) * 0.75 + rnd() * 0.08 + Math.sin(y * 1.7 + x * 0.05) * 0.02;
    }
  }
  const m = bakeMaps(S, H, (v) => { const k = 1.0 - v * 0.2; return [cr * k, cg * k, cb * k].map((c) => Math.min(255, c)); }, (v) => 0.45 + v * 0.25, 1.2);
  texCache.set(key, m); return m;
}

function marbleMaps() {
  if (texCache.has('marble')) return texCache.get('marble');
  const S = 256, H = new Float32Array(S * S), rnd = rand(3);
  const noise = new Float32Array(S * S).map(() => rnd());
  const sm = (x, y) => { // cheap value noise
    const xi = Math.floor(x) & (S - 1), yi = Math.floor(y) & (S - 1), xf = x - Math.floor(x), yf = y - Math.floor(y);
    const a = noise[yi * S + xi], b = noise[yi * S + ((xi + 1) & (S - 1))], c = noise[((yi + 1) & (S - 1)) * S + xi], d = noise[((yi + 1) & (S - 1)) * S + ((xi + 1) & (S - 1))];
    return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let t = 0, f = 1 / 32, amp = 1; for (let o = 0; o < 4; o++) { t += sm(x * f * 8, y * f * 8) * amp; f *= 2; amp *= 0.5; }
    H[y * S + x] = Math.pow(1 - Math.abs(Math.sin((x + y * 0.6) * 0.04 + t * 4)), 12);
  }
  const m = bakeMaps(S, H, (v) => { const k = 222 - v * 110; return [k, k, k + 2]; }, (v) => 0.18 + v * 0.1, 0.4);
  texCache.set('marble', m); return m;
}

function repeatOf(m, rx, ry) {
  const out = {};
  for (const k of ['map', 'normalMap', 'roughnessMap']) { out[k] = m[k].clone(); out[k].repeat.set(rx, ry); out[k].needsUpdate = true; }
  return out;
}

// ---------------------------------------------------------------- materials
const materials = {
  fabric: (color, velvet) => new THREE.MeshPhysicalMaterial({
    ...repeatOf(fabricMaps(color), 10, 10), color: 0xffffff, roughness: 1, metalness: 0,
    normalScale: new THREE.Vector2(0.45, 0.45),
    sheen: velvet ? 0.35 : 0.15, sheenRoughness: velvet ? 0.5 : 0.8, envMapIntensity: 0.55, sheenColor: new THREE.Color(color).lerp(new THREE.Color('#ffffff'), 0.12),
  }),
  wood: (color, rx = 1, ry = 1) => new THREE.MeshStandardMaterial({
    ...repeatOf(woodMaps(color), rx * 2, ry * 2), color: 0xffffff, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 0.7,
  }),
  marble: () => new THREE.MeshPhysicalMaterial({ ...repeatOf(marbleMaps(), 1, 1), color: 0xffffff, roughness: 1, clearcoat: 0.6, clearcoatRoughness: 0.15 }),
  matte: (color, roughness = 0.6) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, envMapIntensity: 0.7 }),
  metal: (color = '#1d1d1f') => new THREE.MeshStandardMaterial({ color, metalness: 0.85, roughness: 0.35 }),
  mirror: () => new THREE.MeshStandardMaterial({ color: '#dfe7ea', metalness: 1, roughness: 0.04 }),
  linen: () => new THREE.MeshPhysicalMaterial({ ...repeatOf(fabricMaps('#f3f0ea'), 6, 6), color: 0xffffff, roughness: 1, envMapIntensity: 0.6, sheen: 0.3, sheenRoughness: 0.9, sheenColor: new THREE.Color('#ffffff') }),
};

// ---------------------------------------------------------------- geometry helpers
function box(w, h, d, material, x = 0, y = 0, z = 0, radius) {
  const r = Math.min(radius ?? 0.012, Math.min(w, h, d) / 2.2);
  const geo = r > 0.002 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d);
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
function legs(g, L, W, h, r, material, inset = 0.04, taper = 0.75) {
  const geo = new THREE.CylinderGeometry(r * taper, r, h, 16);
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const leg = new THREE.Mesh(geo, material);
    leg.position.set(sx * (L / 2 - inset), h / 2, sz * (W / 2 - inset));
    leg.castShadow = true;
    g.add(leg);
  }
}

// Build a recognisable, PBR-textured shape for each furniture type. All sizes in meters.
export function buildFurniture(item) {
  const { length, width, height } = item.dimensionsCm;
  const L = length * CM, W = width * CM, H = height * CM;
  const shape = item.model?.shape;
  const isFabric = shape === 'sofa' || shape === 'sofaL';
  const main = isFabric ? materials.fabric(item.color, shape === 'sofa')
    : shape === 'desk' ? materials.matte(item.color, 0.45)
    : shape === 'tvUnit' ? materials.matte(item.color, 0.55)
    : materials.wood(item.color, 1, 1);
  const wood = materials.wood(shape === 'sofa' ? '#8a5a32' : '#4a3222', 1, 2);
  const metal = materials.metal();
  const g = new THREE.Group();

  switch (shape) {
    case 'sofa': {
      const legH = 0.1, seatH = 0.44;
      legs(g, L - 0.06, W - 0.06, legH, 0.025, wood, 0.05, 0.6);
      g.add(box(L, 0.2, W, main, 0, legH + 0.1, 0, 0.03));
      g.add(box(L + 0.02, 0.04, W + 0.02, wood, 0, legH + 0.02, 0, 0.01)); // carved wood base rail
      g.add(box(L - 0.1, H - seatH + 0.12, 0.2, main, 0, seatH + (H - seatH) / 2 - 0.02, -W / 2 + 0.12, 0.06));
      g.add(box(L - 0.06, 0.05, 0.08, wood, 0, H + 0.005, -W / 2 + 0.06, 0.02)); // top rail
      for (const s of [-1, 1]) g.add(box(0.17, 0.28, W, main, s * (L / 2 - 0.085), seatH + 0.06, 0, 0.07));
      for (let i = 0; i < 3; i++) {
        const cw = (L - 0.34) / 3;
        g.add(box(cw - 0.012, 0.13, W - 0.28, main, -cw + i * cw, legH + 0.265, 0.06, 0.05));
        g.add(box(cw - 0.03, 0.34, 0.14, main, -cw + i * cw, seatH + 0.2, -W / 2 + 0.27, 0.06));
      }
      break;
    }
    case 'sofaL': {
      const legH = 0.07, seatH = 0.44, depth = 0.95;
      const base = (w, d, x, z) => g.add(box(w, seatH - legH - 0.12, d, main, x, legH + (seatH - legH - 0.12) / 2, z, 0.03));
      base(L - depth, depth, -depth / 2, -W / 2 + depth / 2);
      base(depth, W, L / 2 - depth / 2, 0);
      legs(g, L - 0.08, W - 0.08, legH, 0.012, metal, 0.04, 1);
      g.add(box(L, H - seatH + 0.14, 0.18, main, 0, seatH + (H - seatH) / 2 - 0.05, -W / 2 + 0.09, 0.05));
      g.add(box(0.18, 0.62, depth, main, -L / 2 + 0.09, 0.62 / 2 + legH - 0.04, -W / 2 + depth / 2, 0.06));
      const n = 3, cw = (L - depth - 0.18) / n;
      for (let i = 0; i < n; i++) {
        const x = -L / 2 + 0.18 + cw / 2 + i * cw;
        g.add(box(cw - 0.01, 0.12, depth - 0.2, main, x, seatH - 0.06, -W / 2 + depth / 2 + 0.08, 0.05));
        g.add(box(cw - 0.04, 0.4, 0.16, main, x, seatH + 0.2, -W / 2 + 0.24, 0.07));
      }
      g.add(box(depth - 0.02, 0.12, W - 0.2, main, L / 2 - depth / 2, seatH - 0.06, 0.08, 0.05)); // chaise cushion
      g.add(box(depth - 0.06, 0.4, 0.16, main, L / 2 - depth / 2, seatH + 0.2, -W / 2 + 0.24, 0.07));
      break;
    }
    case 'table': {
      const top = 0.035;
      g.add(box(L, top, W, materials.wood(item.color, 1, 1), 0, H - top / 2, 0, 0.008));
      g.add(box(L - 0.12, 0.022, W - 0.1, main, 0, H * 0.3, 0, 0.006));
      g.add(box(L - 0.1, 0.06, W - 0.1, main, 0, H - top - 0.03, 0, 0.005)); // apron
      legs(g, L, W, H - top, 0.024, materials.wood(item.color, 1, 3), 0.05, 0.6);
      break;
    }
    case 'roundTable': {
      const topM = materials.wood(item.color, 1.5, 1.5);
      const top = new THREE.Mesh(new THREE.CylinderGeometry(L / 2, L / 2 - 0.01, 0.04, 64), topM);
      top.position.y = H - 0.02; top.castShadow = true; top.receiveShadow = true; g.add(top);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(L / 2 - 0.012, 0.016, 12, 64), topM);
      rim.rotation.x = Math.PI / 2; rim.position.y = H + 0.004; rim.castShadow = true; g.add(rim);
      const apron = new THREE.Mesh(new THREE.CylinderGeometry(L * 0.36, L * 0.36, 0.09, 8, 1, true), materials.wood(item.color, 3, 1));
      apron.position.y = H - 0.085; apron.castShadow = true; g.add(apron);
      const legGeo = new RoundedBoxGeometry(0.06, H - 0.04, 0.06, 2, 0.012);
      for (let i = 0; i < 4; i++) {
        const a = Math.PI / 4 + i * Math.PI / 2, leg = new THREE.Mesh(legGeo, topM);
        leg.position.set(Math.cos(a) * L * 0.33, (H - 0.04) / 2, Math.sin(a) * L * 0.33); leg.castShadow = true; g.add(leg);
      }
      break;
    }
    case 'wardrobe': {
      g.add(box(L, H - 0.06, W, main, 0, 0.06 + (H - 0.06) / 2, 0, 0.01));
      g.add(box(L - 0.04, 0.06, W - 0.04, materials.matte('#6b604f', 0.7), 0, 0.03, 0, 0.004)); // plinth
      const doorW = L / 3;
      for (let i = 0; i < 3; i++) {
        const x = -L / 2 + doorW / 2 + i * doorW;
        const isMirror = i === 1;
        g.add(box(doorW - 0.008, H - 0.1, 0.018, materials.wood(item.color, 0.6, 1.6), x, 0.06 + (H - 0.06) / 2, W / 2 + 0.009, 0.004));
        if (isMirror) g.add(box(doorW - 0.09, H - 0.3, 0.004, materials.mirror(), x, 0.06 + (H - 0.06) / 2, W / 2 + 0.02, 0.001));
        else g.add(box(0.012, 0.3, 0.025, materials.metal('#b9b4aa'), x + (i === 2 ? -doorW / 2 + 0.05 : doorW / 2 - 0.05), H / 2 + 0.05, W / 2 + 0.03, 0.005));
      }
      break;
    }
    case 'bed': {
      // length = bed length incl. headboard, width = mattress width
      const frameH = 0.3, frame = materials.wood(item.color, 1, 1);
      g.add(box(W, 0.2, L, frame, 0, 0.1 + 0.1, 0, 0.015));
      legs(g, W - 0.04, L - 0.04, 0.1, 0.03, frame, 0.03, 0.8);
      g.add(box(W - 0.06, 0.24, L - 0.12, materials.linen(), 0, frameH + 0.12, 0.03, 0.06)); // mattress + duvet
      g.add(box(W + 0.04, H, 0.07, frame, 0, H / 2, -L / 2, 0.012));
      g.add(box(W - 0.14, H - 0.48, 0.03, materials.fabric('#e6dccb', false), 0, H - (H - 0.48) / 2 - 0.08, -L / 2 + 0.045, 0.012)); // upholstered panel
      for (const s of [-1, 1]) { // nightstands
        const nx = s * (W / 2 + 0.3);
        g.add(box(0.45, 0.04, 0.4, frame, nx, 0.52, -L / 2 + 0.25, 0.008));
        g.add(box(0.43, 0.16, 0.38, frame, nx, 0.42, -L / 2 + 0.25, 0.006));
        g.add(box(0.41, 0.025, 0.36, frame, nx, 0.12, -L / 2 + 0.25, 0.004));
        legs(g, 0.42, 0.37, 0.5, 0.014, frame, 0.02, 1);
        g.children.slice(-4).forEach((leg) => { leg.position.x += nx; leg.position.z += -L / 2 + 0.25; });
        g.add(box(0.12, 0.015, 0.015, materials.metal('#b9b4aa'), nx, 0.42, -L / 2 + 0.45, 0.005));
      }
      for (const s of [-1, 1]) g.add(box(W * 0.4, 0.12, 0.38, materials.linen(), s * W * 0.22, frameH + 0.3, -L / 2 + 0.3, 0.06));
      break;
    }
    case 'desk': {
      const shelfW = L * 0.32;
      g.add(box(L, 0.025, W, main, 0, H - 0.0125, 0, 0.006));
      const frameGeo = (h) => new RoundedBoxGeometry(0.022, h, 0.022, 2, 0.004);
      for (const [x, z] of [[-L / 2 + 0.02, W / 2 - 0.02], [-L / 2 + 0.02, -W / 2 + 0.02]]) {
        const leg = new THREE.Mesh(frameGeo(H - 0.025), metal); leg.position.set(x, (H - 0.025) / 2, z); leg.castShadow = true; g.add(leg);
      }
      g.add(box(L - 0.02, 0.02, 0.02, metal, 0, H - 0.035, W / 2 - 0.02, 0.004));
      // shelf unit under + above the top on the right
      const sx = L / 2 - shelfW / 2;
      g.add(box(shelfW, H - 0.025, W - 0.02, main, sx, (H - 0.025) / 2, 0, 0.006));
      g.add(box(shelfW - 0.04, 0.018, W - 0.06, materials.matte('#dcdcdc', 0.5), sx, H * 0.45, 0.012, 0.003));
      g.add(box(shelfW, 0.62, 0.3, main, sx, H + 0.31, -W / 2 + 0.15, 0.006));
      g.add(box(shelfW - 0.04, 0.018, 0.27, materials.matte('#dcdcdc', 0.5), sx, H + 0.31, -W / 2 + 0.165, 0.003));
      break;
    }
    case 'tvUnit': {
      g.add(box(L, H - 0.12, W, main, 0, 0.12 + (H - 0.12) / 2, 0, 0.008));
      g.add(box(L + 0.01, 0.018, W + 0.01, materials.marble(), 0, H + 0.009, 0, 0.004));
      for (const s of [-1, 1]) g.add(box(L / 3 - 0.02, H - 0.15, 0.012, materials.marble(), s * L / 3, 0.12 + (H - 0.12) / 2, W / 2 + 0.006, 0.003));
      g.add(box(L / 3 - 0.04, 0.012, W - 0.06, materials.matte('#1e1e21', 0.5), 0, 0.12 + (H - 0.12) / 2, 0.02, 0.002));
      legs(g, L - 0.1, W - 0.06, 0.12, 0.012, metal, 0.04, 1);
      break;
    }
    default:
      g.add(box(L, H, W, main, 0, H / 2, 0));
  }
  return g;
}

// ---------------------------------------------------------------- shared look
export function setupRenderer(renderer) {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.72;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  return renderer;
}
const envCache = new WeakMap();
export function roomEnvironment(renderer) {
  if (envCache.has(renderer)) return envCache.get(renderer);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  pmrem.dispose();
  envCache.set(renderer, env);
  return env;
}
export function keyLight(intensity = 1.6) {
  const sun = new THREE.DirectionalLight(0xfff4e6, intensity);
  sun.position.set(2.5, 5, 3.5); sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024); sun.shadow.radius = 6; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 0.5, far: 20 });
  return sun;
}

export class Viewer3D {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
    this.renderer = setupRenderer(new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }));
    container.appendChild(this.renderer.domElement);

    this.scene.environment = roomEnvironment(this.renderer);
    this.scene.add(new THREE.HemisphereLight(0xfff8ee, 0x3a3027, 0.25));
    this.sun = keyLight(1.8);
    this.scene.add(this.sun, this.sun.target);

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.ShadowMaterial({ opacity: 0.5 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
    this.floor = floor;
    this.grid = new THREE.GridHelper(6, 12, 0x8a7550, 0x3a332a); // 50 cm squares
    this.grid.material.transparent = true; this.grid.material.opacity = 0.22; this.grid.position.y = 0.001;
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
    if (this.object) { this.scene.remove(this.object); disposeObject(this.object); }
    this.object = buildFurniture(item);
    this.scene.add(this.object);
    const size = new THREE.Box3().setFromObject(this.object).getSize(new THREE.Vector3());
    const r = Math.max(size.x, size.y, size.z);
    this.camera.position.set(r * 1.45, r * 1.0, r * 2.05);
    this.controls.target.set(0, size.y * 0.42, 0);
    const s = Math.max(2, r * 1.2);
    Object.assign(this.sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.controls.update();
  }

  // Transparent front-3/4 render of an item (fallback sprite when an item has no cutout photo).
  // Returns { dataUrl, widthPx, heightPx, metersPerPx, realWidthM }.
  static snapshot(item, pxPerMeter = 400) {
    const r = Viewer3D._snapRenderer || (Viewer3D._snapRenderer =
      setupRenderer(new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })));
    const scene = new THREE.Scene();
    scene.environment = roomEnvironment(r);
    const sun = keyLight(1.3); scene.add(sun, sun.target);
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
    r.setPixelRatio(1);
    r.setSize(wPx, hPx, false);
    r.setClearColor(0x000000, 0);
    r.render(scene, cam);
    const dataUrl = r.domElement.toDataURL('image/png');
    disposeObject(obj);
    return { dataUrl, widthPx: wPx, heightPx: hPx, metersPerPx: viewW / wPx, realWidthM: viewW };
  }
}

export function disposeObject(obj) {
  obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) for (const m of [].concat(o.material)) {
      for (const k of ['map', 'normalMap', 'roughnessMap']) if (m[k]) m[k].dispose();
      m.dispose();
    }
  });
}
