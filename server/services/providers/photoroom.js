// Photoroom Image Editing API v2 provider (server side).
// The request itself is built by public/js/photoroom.js — the same builder the Android app uses in
// "direct" mode with the user's own key — so server and app send exactly the same multipart request.
// Docs: https://docs.photoroom.com  — endpoint POST https://image-api.photoroom.com/v2/edit
const path = require('path');
const { pathToFileURL } = require('url');

const CORE_URL = pathToFileURL(path.join(__dirname, '..', '..', '..', 'public', 'js', 'photoroom.js')).href;
const loadCore = () => import(CORE_URL);

/** Builds the request object (url, headers, parts) exactly as it will be sent. */
async function buildServerRequest({ roomDataUrl, spriteDataUrl, placement, canvas, config, legacy = false }) {
  const core = await loadCore();
  return core.buildPhotoroomRequest({
    apiKey: config.photoroomApiKey,
    room: core.dataUrlToBytes(roomDataUrl),
    sprite: core.dataUrlToBytes(spriteDataUrl),
    placement, canvas,
    shadowMode: config.photoroomShadow,
    legacy,
  });
}

async function stageWithPhotoroom({ roomDataUrl, spriteDataUrl, placement, canvas, config, fetchImpl = fetch }) {
  const core = await loadCore();
  const send = (req) => fetchImpl(req.url, { method: req.method, headers: req.headers, body: core.toFormData(req.parts) });
  const req = await buildServerRequest({ roomDataUrl, spriteDataUrl, placement, canvas, config });
  let res = await send(req);
  if (!res.ok && core.shouldRetryLegacy(req, res.status)) {
    // new AI Shadows model refused → retry once with the legacy ai.soft shadow (same as the app)
    res = await send(await buildServerRequest({ roomDataUrl, spriteDataUrl, placement, canvas, config, legacy: true }));
  }
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(`AI_PROVIDER_ERROR: ${j?.error?.message || j?.detail || 'HTTP ' + res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return `data:image/png;base64,${buf.toString('base64')}`;
}

async function marginsFor(placement, canvas) {
  return (await loadCore()).marginsFor(placement, canvas);
}

module.exports = { stageWithPhotoroom, buildServerRequest, marginsFor };
