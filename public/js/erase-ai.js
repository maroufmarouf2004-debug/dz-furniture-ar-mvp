// «إفراغ الغرفة» with AI (optional — the local fill in inpaint.js works offline without any key).
//
// Photoroom (checked Dec 2026): the public API has NO mask-based object removal. Photoroom's own answer
// on its API forum (Feb 2026): "Photoroom does not currently have a public API or SDK that accept
// mask + image + prompt inputs" — removal is only possible through "Edit with AI" (editWithAI.prompt,
// formerly Describe Any Change), described in words. So the app sends the room photo with the painted
// area tinted red and a prompt to remove what is under the red, then keeps the AI pixels ONLY inside
// the painted area (feathered) — the rest of the room stays the original photo (room lock).
// Gemini (optional, needs Google billing): original photo + the red-marked copy + the same instruction.
import { PHOTOROOM_EDIT_URL, dataUrlToBytes, sendPhotoroomRequest, PhotoroomError, photoroomErrorAr } from './photoroom.js';
import { geminiImageEdit, splitDataUrl, geminiErrorAr } from './gemini.js';

export const ERASE_PROMPT = [
  'Remove the furniture and objects covered by the translucent red highlight from this room photo, and remove the red highlight itself.',
  'Fill that area with what is behind them: continue the walls, floor, tiles, skirting boards, corners, windows, curtains and the existing lighting and shadows naturally, as an empty part of the same room.',
  'Keep everything outside the red area exactly unchanged: same camera, framing, perspective and colours. Do not add any new furniture, objects, text, logos or watermarks. Photorealistic interior photo.',
].join(' ');

export const ERASE_PROMPT_GEMINI = [
  'Image 1 is a real room photo. Image 2 is the same photo where the furniture to remove is marked in translucent red.',
  'Edit image 1: remove the marked furniture and objects completely and fill the area with the empty room behind them - continue the walls, floor, tiles, skirting boards, corners and the existing lighting and shadows naturally.',
  'Keep walls, floor, lighting, camera, framing, perspective and everything outside the marked area exactly as in image 1. Do not add new objects, text, logos or watermarks. Output one photorealistic image with the same composition and aspect ratio as image 1.',
].join(' ');

export function buildEraseRequest({ apiKey, marked, prompt = ERASE_PROMPT, seed = 11 }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('MISSING_KEY');
  if (!marked?.bytes?.length) throw new Error('INVALID_IMAGE');
  return {
    url: PHOTOROOM_EDIT_URL, method: 'POST', headers: { 'x-api-key': key, Accept: 'image/png, application/json' },
    parts: [
      { name: 'imageFile', bytes: marked.bytes, contentType: marked.mime, fileName: 'room-marked.jpg' },
      { name: 'removeBackground', value: 'false' },
      { name: 'referenceBox', value: 'originalImage' },
      { name: 'editWithAI.mode', value: 'ai.auto' },
      { name: 'editWithAI.prompt', value: prompt },
      { name: 'editWithAI.seed', value: String(seed) },
    ],
  };
}

/** → data URL of the AI image (any size; the caller resizes it to the room and pastes the masked area). */
export async function eraseWithPhotoroom({ apiKey, markedDataUrl, native, fetchImpl, timeoutMs = 120000 }) {
  let req;
  try { req = buildEraseRequest({ apiKey, marked: dataUrlToBytes(markedDataUrl) }); } catch (e) { throw new PhotoroomError(e.message); }
  const opts = { timeoutMs };
  if (native !== undefined) opts.native = native;
  if (fetchImpl !== undefined) opts.fetchImpl = fetchImpl;
  return sendPhotoroomRequest(req, opts);
}

export async function eraseWithGemini({ apiKey, roomDataUrl, markedDataUrl, canvas, native, fetchImpl }) {
  const a = splitDataUrl(roomDataUrl), b = splitDataUrl(markedDataUrl);
  const opts = { apiKey, canvas, parts: [
    { text: 'Image 1:' }, { inlineData: { mimeType: a.mimeType, data: a.data } },
    { text: 'Image 2 (marked):' }, { inlineData: { mimeType: b.mimeType, data: b.data } },
    { text: ERASE_PROMPT_GEMINI },
  ] };
  if (native !== undefined) opts.native = native;
  if (fetchImpl !== undefined) opts.fetchImpl = fetchImpl;
  return (await geminiImageEdit(opts)).dataUrl;
}

export const eraseErrorAr = (e, provider) => (provider === 'gemini' ? geminiErrorAr(e) : photoroomErrorAr(e));
