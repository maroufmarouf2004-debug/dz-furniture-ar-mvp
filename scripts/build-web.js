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
for (const f of ['vendor/three/three.module.js', 'vendor/three/addons/controls/OrbitControls.js', 'vendor/model-viewer/model-viewer.min.js', 'data/catalog.json']) {
  if (!fs.existsSync(path.join(OUT, f))) { console.error('Missing', f); process.exit(1); }
}
console.log('Web root ready:', path.relative(ROOT, OUT));
