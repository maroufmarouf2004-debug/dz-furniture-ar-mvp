// «واقعية قصوى» (max realism, experimental) — Gemini image-editing provider (server side, for the
// future AWS proxy that keeps the key off the phones and counts each user's images).
// The request itself is built by public/js/gemini.js — the same builder the Android app uses in
// direct mode with the user's own key — so server and app send exactly the same request and prompt.
// The server only adds the product's shop photo from its own catalogue assets; the "room lock"
// (copying the untouched room back around the product) is applied by the app on the returned image.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const PUBLIC_DIR = path.join(__dirname, '..', '..', '..', 'public');
const CORE_URL = pathToFileURL(path.join(PUBLIC_DIR, 'js', 'gemini.js')).href;
const loadCore = () => import(CORE_URL);
const MIME = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

/** Shop photo of a catalogue item as a data URL (full photo, else cutout), read from public/. */
function referenceDataUrl(item, publicDir = PUBLIC_DIR) {
  for (const rel of [item?.image, item?.cutout]) {
    if (!rel) continue;
    const file = path.normalize(path.join(publicDir, rel));
    if (!file.startsWith(publicDir) || !fs.existsSync(file)) continue;
    const mime = MIME[path.extname(file).toLowerCase()];
    if (!mime) continue;
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  }
  return null;
}

/** Builds the request exactly as it will be sent (for tests / logging without the key). */
async function buildServerRequest({ guideDataUrl, item, canvas, config }) {
  const core = await loadCore();
  const ref = referenceDataUrl(item);
  if (!ref) throw Object.assign(new Error('INVALID_IMAGE'), { code: 'INVALID_IMAGE' });
  return core.buildGeminiRequest({
    apiKey: config.geminiApiKey, guide: core.splitDataUrl(guideDataUrl), reference: core.splitDataUrl(ref),
    item, canvas, model: config.geminiModel || core.DEFAULT_GEMINI_MODEL,
  });
}

/** → { aiImage (data URL), model } or throws GeminiError (code, status). */
async function stageWithGemini({ guideDataUrl, item, canvas, config, fetchImpl = fetch }) {
  const core = await loadCore();
  const ref = referenceDataUrl(item);
  if (!ref) throw new core.GeminiError('INVALID_IMAGE');
  const { dataUrl, model } = await core.stageMaxRealism({
    apiKey: config.geminiApiKey, guideDataUrl, referenceDataUrl: ref, item, canvas,
    model: config.geminiModel || core.DEFAULT_GEMINI_MODEL, native: null, fetchImpl,
  });
  return { aiImage: dataUrl, model };
}

module.exports = { stageWithGemini, buildServerRequest, referenceDataUrl };
