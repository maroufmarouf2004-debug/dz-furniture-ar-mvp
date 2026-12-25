// Prepares the static web root for the Android app (Capacitor webDir = www/):
// copies public/ and bundles data/catalog.json as www/data/catalog.json (read by the demo mode).
// Zero dependencies. Usage: node scripts/build-web.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'www');

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'public'), OUT, { recursive: true });
fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'data', 'catalog.json'), path.join(OUT, 'data', 'catalog.json'));

// Sanity checks: the APK must work offline, so nothing may load from a CDN.
const html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
const remote = html.match(/(src|href)="https?:\/\/[^"]+"|"https?:\/\/unpkg[^"]*"/g);
if (remote) { console.error('Remote assets found in index.html:', remote); process.exit(1); }
for (const f of ['vendor/three/three.module.js', 'vendor/three/addons/controls/OrbitControls.js', 'vendor/model-viewer/model-viewer.min.js', 'data/catalog.json',
  'vendor/three/addons/environments/RoomEnvironment.js', 'vendor/three/addons/geometries/RoundedBoxGeometry.js', 'js/realism.js', 'assets/rooms/sample-room.jpg']) {
  if (!fs.existsSync(path.join(OUT, f))) { console.error('Missing', f); process.exit(1); }
}
// every catalog photo must be bundled (offline APK)
const cat = JSON.parse(fs.readFileSync(path.join(OUT, 'data', 'catalog.json'), 'utf8'));
for (const it of cat.items) for (const k of ['image', 'cutout']) {
  if (it[k] && !fs.existsSync(path.join(OUT, it[k]))) { console.error('Missing catalog asset', it.id, k, it[k]); process.exit(1); }
}
for (const sh of cat.shops || []) for (const f of [sh.cover, ...(sh.posts || []).map((p) => p.image)]) {
  if (f && !fs.existsSync(path.join(OUT, f))) { console.error('Missing shop asset', sh.id, f); process.exit(1); }
}
console.log('Web root ready:', path.relative(ROOT, OUT));
