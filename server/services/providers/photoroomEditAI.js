// «واقعية قصوى» with Photoroom "Edit with AI" (server side, PHOTOROOM_API_KEY from the environment).
// The request is built by public/js/editai.js — the same builder the Android app uses in direct mode
// with the user's own key — so server and app send exactly the same multipart request and prompt.
// The app sends only the guide CROP around the product (crop-edit-paste); the server returns the AI
// crop and the app does the checks (aspect, scale guard), tone match, product lock and feathered paste.
// The key is only ever placed in the x-api-key header; it is never logged or returned.
const path = require('path');
const { pathToFileURL } = require('url');
const { referenceDataUrl } = require('./gemini');

const CORE_URL = pathToFileURL(path.join(__dirname, '..', '..', '..', 'public', 'js', 'editai.js')).href;
const loadCore = () => import(CORE_URL);
const MAX_REF_BYTES = 4 * 1024 * 1024;

/** Client reference (cut-out on white) when valid, else the catalogue photo from public/. */
function pickReference(clientRef, item) {
  if (typeof clientRef === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(clientRef) && clientRef.length < MAX_REF_BYTES * 1.4) return clientRef;
  return referenceDataUrl({ image: item?.cutout || item?.image, cutout: item?.image });
}

/** Builds the request exactly as it will be sent (tests / dry runs). */
async function buildServerRequest({ guideDataUrl, referenceImage, item, config }) {
  const core = await loadCore();
  const pr = await import(pathToFileURL(path.join(__dirname, '..', '..', '..', 'public', 'js', 'photoroom.js')).href);
  const ref = pickReference(referenceImage, item);
  if (!ref) throw Object.assign(new Error('INVALID_IMAGE'), { code: 'INVALID_IMAGE' });
  return core.buildEditAIRequest({ apiKey: config.photoroomApiKey, guide: pr.dataUrlToBytes(guideDataUrl), reference: pr.dataUrlToBytes(ref), item });
}

/** → { aiImage (data URL of the AI crop), model, provider } or throws PhotoroomError (code, status). */
async function stageWithPhotoroomEditAI({ guideDataUrl, referenceImage, item, config, fetchImpl = fetch }) {
  const core = await loadCore();
  const ref = pickReference(referenceImage, item);
  if (!ref) { const e = new Error('INVALID_IMAGE'); e.code = 'INVALID_IMAGE'; throw e; }
  const aiImage = await core.stageEditAI({ apiKey: config.photoroomApiKey, guideDataUrl, referenceDataUrl: ref, item, native: null, fetchImpl });
  return { aiImage, model: core.EDITAI_MODEL, provider: core.EDITAI_PROVIDER };
}

module.exports = { stageWithPhotoroomEditAI, buildServerRequest, pickReference };
