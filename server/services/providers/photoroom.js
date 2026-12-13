// Photoroom Image Editing API v2 provider.
// Sends the furniture sprite as the subject and the user's room photo as the background,
// placed exactly where the user dragged it (margins), with an AI-generated contact shadow.
// Docs: https://docs.photoroom.com  — endpoint POST https://image-api.photoroom.com/v2/edit
const { dataUrlToBuffer } = require('../imageUtils');

const ENDPOINT = 'https://image-api.photoroom.com/v2/edit';

function marginsFor(placement, canvas) {
  const W = Math.round(canvas.width), H = Math.round(canvas.height);
  const x = Math.max(0, Math.round(placement.x));
  const y = Math.max(0, Math.round(placement.y));
  const r = Math.min(W, Math.round(placement.x + placement.w));
  const b = Math.min(H, Math.round(placement.y + placement.h));
  if (r - x < 10 || b - y < 10) throw new Error('INVALID_PLACEMENT');
  return { W, H, left: x, top: y, right: W - r, bottom: H - b };
}

async function stageWithPhotoroom({ roomDataUrl, spriteDataUrl, placement, canvas, config }) {
  const room = dataUrlToBuffer(roomDataUrl);
  const sprite = dataUrlToBuffer(spriteDataUrl);
  const m = marginsFor(placement, canvas);

  const form = new FormData();
  form.append('imageFile', new Blob([sprite.buffer], { type: sprite.mime }), 'furniture.png');
  form.append('background.imageFile', new Blob([room.buffer], { type: room.mime }), 'room.jpg');
  form.append('outputSize', `${m.W}x${m.H}`);
  form.append('padding', '0');
  form.append('marginLeft', `${m.left}px`);
  form.append('marginRight', `${m.right}px`);
  form.append('marginTop', `${m.top}px`);
  form.append('marginBottom', `${m.bottom}px`);
  form.append('verticalAlignment', 'bottom');
  form.append('shadow.mode', config.photoroomShadow);

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'x-api-key': config.photoroomApiKey,
      'pr-ai-shadows-model-version': '2026-04-15',
      Accept: 'image/png, application/json',
    },
    body: form,
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(`AI_PROVIDER_ERROR: ${j?.error?.message || j?.detail || 'HTTP ' + res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return `data:image/png;base64,${buf.toString('base64')}`;
}

module.exports = { stageWithPhotoroom, marginsFor };
