// Adds camera permission/feature to the generated Capacitor Android project.
// Capacitor's BridgeWebChromeClient asks for the CAMERA runtime permission itself when the page
// calls getUserMedia (onPermissionRequest) or opens <input capture>, then grants it to the WebView;
// it only needs the permission to be declared in the manifest.
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
let xml = fs.readFileSync(file, 'utf8');
const lines = [
  '<uses-permission android:name="android.permission.CAMERA" />',
  '<uses-feature android:name="android.hardware.camera" android:required="false" />',
  '<uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />',
];
const missing = lines.filter((l) => !xml.includes(l.split(' />')[0]));
if (missing.length) xml = xml.replace('</manifest>', missing.map((l) => `    ${l}`).join('\n') + '\n</manifest>');
fs.writeFileSync(file, xml);
console.log(missing.length ? `Patched AndroidManifest.xml (+${missing.length})` : 'AndroidManifest.xml already patched');
