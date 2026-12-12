// AI Room Staging service.
// - Mock mode: no network call. Returns the client's rough composite (canvas overlay)
//   so the whole flow (quota, before/after) works with zero API keys.
// - Real mode: sends the rough composite to an image-edit model which blends the
//   furniture realistically (lighting, shadows, perspective). Keys never leave the server.

function dataUrlToBuffer(dataUrl) {
  const m = /^data:(image\/[a-zA-Z+]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('INVALID_IMAGE');
  return { mime: m[1], buffer: Buffer.from(m[2], 'base64') };
}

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
  if (!res.ok) {
    const msg = json?.error?.message || `HTTP ${res.status}`;
    throw new Error(`AI_PROVIDER_ERROR: ${msg}`);
  }
  const b64 = json?.data?.[0]?.b64_json;
  if (!b64) throw new Error('AI_PROVIDER_ERROR: empty response');
  return `data:image/png;base64,${b64}`;
}

async function stageRoom({ compositeDataUrl, item, config }) {
  if (!compositeDataUrl) throw new Error('INVALID_IMAGE');
  dataUrlToBuffer(compositeDataUrl); // validates format
  if (config.mockMode) {
    await new Promise((r) => setTimeout(r, 600)); // simulate latency
    return { mode: 'mock', resultDataUrl: compositeDataUrl, prompt: buildPrompt(item) };
  }
  if (config.aiProvider !== 'openai') throw new Error(`UNSUPPORTED_PROVIDER: ${config.aiProvider}`);
  const resultDataUrl = await stageWithOpenAI({ compositeDataUrl, item, config });
  return { mode: 'live', resultDataUrl };
}

module.exports = { stageRoom, buildPrompt, dataUrlToBuffer };
