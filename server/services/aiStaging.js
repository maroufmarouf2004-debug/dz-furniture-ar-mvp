// AI Room Staging service — routes to the configured provider.
// - mock:      no network call; returns the client's rough composite (works with zero keys).
// - photoroom: Photoroom v2/edit — furniture sprite placed on the room photo with an AI shadow.
// - openai:    image edit model refines the rough composite (lighting, shadows, perspective).
// Keys are read from .env on the server and never sent to the browser.
const { dataUrlToBuffer } = require('./imageUtils');
const { stageWithPhotoroom } = require('./providers/photoroom');

function buildPrompt(item) {
  const d = item.dimensionsCm;
  return [
    `Photorealistic interior photo. A ${item.nameFr} (${item.material}) has been roughly placed in this room.`,
    `Make the inserted furniture look naturally part of the room: match lighting, add soft contact shadows, fix perspective.`,
    `Keep its real proportions: ${d.length} x ${d.width} x ${d.height} cm (L x W x H). Keep its color close to ${item.color}.`,
    `Do NOT change walls, floor, windows, or any other object in the room. Do not add text.`,
  ].join(' ');
}

async function stageWithOpenAI({ compositeDataUrl, item, config }) {
  const { mime, buffer } = dataUrlToBuffer(compositeDataUrl);
  const form = new FormData();
  form.append('model', config.openaiImageModel);
  form.append('prompt', buildPrompt(item));
  form.append('image', new Blob([buffer], { type: mime }), mime === 'image/png' ? 'room.png' : 'room.jpg');
  form.append('size', 'auto');

  const res = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.openaiApiKey}` },
    body: form,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`AI_PROVIDER_ERROR: ${json?.error?.message || `HTTP ${res.status}`}`);
  const b64 = json?.data?.[0]?.b64_json;
  if (!b64) throw new Error('AI_PROVIDER_ERROR: empty response');
  return `data:image/png;base64,${b64}`;
}

/**
 * @param {object} p
 * @param {string} p.compositeDataUrl  rough composite (room + furniture), used by mock/openai
 * @param {string} p.roomDataUrl       room photo only, used by photoroom
 * @param {string} p.spriteDataUrl     transparent furniture image, used by photoroom
 * @param {{x:number,y:number,w:number,h:number}} p.placement  furniture rect in room pixels
 * @param {{width:number,height:number}} p.canvas             room image size in pixels
 */
async function stageRoom({ compositeDataUrl, roomDataUrl, spriteDataUrl, placement, canvas, item, config }) {
  if (!compositeDataUrl) throw new Error('INVALID_IMAGE');
  dataUrlToBuffer(compositeDataUrl); // validates format

  if (config.mockMode) {
    await new Promise((r) => setTimeout(r, 600)); // simulate latency
    return { mode: 'mock', provider: 'mock', resultDataUrl: compositeDataUrl, prompt: buildPrompt(item) };
  }
  switch (config.aiProvider) {
    case 'photoroom':
      if (!roomDataUrl || !spriteDataUrl || !placement || !canvas) throw new Error('INVALID_IMAGE');
      return {
        mode: 'live', provider: 'photoroom',
        resultDataUrl: await stageWithPhotoroom({ roomDataUrl, spriteDataUrl, placement, canvas, config }),
      };
    case 'openai':
      return { mode: 'live', provider: 'openai', resultDataUrl: await stageWithOpenAI({ compositeDataUrl, item, config }) };
    default:
      throw new Error(`UNSUPPORTED_PROVIDER: ${config.aiProvider}`);
  }
}

module.exports = { stageRoom, buildPrompt, dataUrlToBuffer };
