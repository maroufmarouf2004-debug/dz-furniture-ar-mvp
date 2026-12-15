// Patches the generated Capacitor Android project (android/ is generated in CI, never committed):
// 1. AndroidManifest.xml: camera permission/feature. Capacitor's BridgeWebChromeClient asks for the
//    CAMERA runtime permission itself when the page calls getUserMedia or opens <input capture>;
//    it only needs the permission to be declared in the manifest.
// 2. app/build.gradle: a fixed release signing config read from environment variables at build time
//    (ANDROID_KEYSTORE_FILE, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD), so
//    every published APK carries the same signature and installs as an update. The keystore itself is
//    never in the repo: CI decodes it from the ANDROID_KEYSTORE_BASE64 secret into a temp file.
// 3. app/build.gradle: versionCode/versionName from APP_VERSION_CODE / APP_VERSION_NAME (Android refuses
//    to "update" to a lower versionCode).
const fs = require('fs');
const path = require('path');

const ANDROID = process.argv[2] || path.join(__dirname, '..', 'android');

// ---- 1. manifest ----
const manifest = path.join(ANDROID, 'app', 'src', 'main', 'AndroidManifest.xml');
let xml = fs.readFileSync(manifest, 'utf8');
const lines = [
  '<uses-permission android:name="android.permission.CAMERA" />',
  '<uses-feature android:name="android.hardware.camera" android:required="false" />',
  '<uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />',
];
const missing = lines.filter((l) => !xml.includes(l.split(' />')[0]));
if (missing.length) xml = xml.replace('</manifest>', missing.map((l) => `    ${l}`).join('\n') + '\n</manifest>');
fs.writeFileSync(manifest, xml);
console.log(missing.length ? `Patched AndroidManifest.xml (+${missing.length})` : 'AndroidManifest.xml already patched');

// ---- 2 + 3. build.gradle ----
const gradleFile = path.join(ANDROID, 'app', 'build.gradle');
let g = fs.readFileSync(gradleFile, 'utf8');
const MARK = '// dari-ar: release signing';
if (!g.includes(MARK)) {
  const signing = `
    ${MARK} (values from env at build time; keystore never committed)
    signingConfigs {
        release {
            def ks = System.getenv('ANDROID_KEYSTORE_FILE')
            if (ks) {
                storeFile file(ks)
                storePassword System.getenv('ANDROID_KEYSTORE_PASSWORD')
                keyAlias System.getenv('ANDROID_KEY_ALIAS')
                keyPassword System.getenv('ANDROID_KEY_PASSWORD')
            }
        }
    }
`;
  if (!/\nandroid \{\n/.test(g)) throw new Error('build.gradle: android { block not found');
  g = g.replace(/\nandroid \{\n/, `\nandroid {\n${signing}`);
  const rel = /buildTypes \{\s*\n(\s*)release \{\n/;
  if (!rel.test(g)) throw new Error('build.gradle: buildTypes.release not found');
  g = g.replace(rel, (m, ind) => `${m}${ind}    if (System.getenv('ANDROID_KEYSTORE_FILE')) { signingConfig signingConfigs.release }\n`);
}
const code = parseInt(process.env.APP_VERSION_CODE || '', 10);
if (code > 0) g = g.replace(/versionCode \d+/, `versionCode ${code}`);
if (process.env.APP_VERSION_NAME) g = g.replace(/versionName "[^"]*"/, `versionName "${process.env.APP_VERSION_NAME.replace(/[^\w.+-]/g, '')}"`);
fs.writeFileSync(gradleFile, g);
console.log(`Patched app/build.gradle (signing from env${code > 0 ? `, versionCode ${code}` : ''}${process.env.APP_VERSION_NAME ? `, versionName ${process.env.APP_VERSION_NAME}` : ''})`);
