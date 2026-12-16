# «واقعية قصوى» — maximum-realism staging (experimental, opt-in)

Standard staging (apk-v5) pastes the shop cut-out on the room photo with Photoroom's AI contact shadow.
It is faithful to the product but keeps the **shop photo's camera angle**, so the piece can look pasted.
The opt-in «واقعية قصوى (تجريبي)» mode asks an image-editing model to redraw only the product from the
room camera's viewpoint, with matching light and contact shadows, while the room stays unchanged.

![best](max-realism/best.jpg)
![compare](max-realism/compare.jpg)

## apk-v7 — Photoroom «Edit with AI» provider (default), crop-edit-paste

Uses the Photoroom key the user already has (⚙️, phone only) or the server's `PHOTOROOM_API_KEY`;
no Gemini billing needed. Settings: «واقعية قصوى — المزوّد» = **Photoroom (مفتاحك الحالي)** (default when a
Photoroom key is set) or Gemini; «قفل المنتج» toggle (on by default). Code: `public/js/editai.js` (shared by
app and server), corner pin `public/js/warp.js`, server provider `server/services/providers/photoroomEditAI.js`.

![v7 compare](max-realism/compare-v7.jpg)
*Rows: ATF 3-door wardrobe, Homestyle TV OSCAR, Dari Andalusian sofa. Columns: apk-v5 | previous full-frame
Edit with AI (prompt B, room-locked) | apk-v7. Sandbox key → Photoroom watermark.*

1. **Corner pin, not a prompt** — 4 gold handles on the placed product (touch target 24 css px); the cut-out
   is perspective-warped (homography, bilinear, per pixel) before anything else, in the normal mode too.
   «↺ إعادة ضبط المنظور» resets it.
2. **Crop** — product bbox (of the warped quad) + 40% on every side, at least 30% of the photo's short side,
   aspect ≤ 2:1, kept inside the photo; resized so the long side is 1280 px (kept as is when 1024–1536).
3. **Edit with AI** — `POST https://image-api.photoroom.com/v2/edit`: `imageFile` = guide crop (JPEG),
   `removeBackground=false`, `referenceBox=originalImage`, `editWithAI.mode=ai.auto`, `editWithAI.seed=7`,
   `editWithAI.prompt` (below), `editWithAI.additionalImages.product.imageFile` = clean cut-out on white.
4. **Checks** — the answer must have the crop's aspect (±2%; Edit with AI answers at its native ~1 MP, e.g.
   1280×694 → 1387×752). **Scale guard**: product footprint vs the empty room, after tone matching, width and
   height-from-floor-line; growth > 15% (or product gone) → error, the standard (v5) result stays.
5. **Paste** — tone/colour match (per-channel gain/offset from the crop border ring, outliers such as watermark
   letters ignored) → **product lock** (eroded cut-out alpha; original pixels where |AI − original| < 16, AI
   where > 42, smooth in between; AI shadows/light kept at the edges) → change mask limited to the product +
   shadow zone (sides 12%, top 6%, bottom 22%), grown and feathered (3% of the crop) → pasted. Outside the crop
   the room is the original photo.

Prompt (`buildEditAIPrompt`, variant B + scale guard):
```
The {nameEn} in this room photo was pasted in. Do NOT redraw, restyle or re-design the {nameEn}: keep it
pixel-faithful to the reference image ({aiFeatures}). Keep its exact size and position: do not enlarge, shrink,
move, rotate or crop it, and keep every part of it at the same place. Only make it physically sit in the room:
replace the fake oval shadow with a realistic soft contact shadow and ambient occlusion under it and on the
nearby wall, adjust its perspective only very slightly to match the floor, and match its lighting, colour
temperature, grain and sharpness to the room. Keep everything else in the photo exactly unchanged. Do not add
objects, text, logos or watermarks. Photorealistic interior photo.
```

Resolution: Photoroom's docs (Dec 2026) say Edit with AI renders at 1K; 2K/4K are Enterprise-only and the public
OpenAPI (`https://image-api.photoroom.com/openapi`) has no resolution parameter for `/v2/edit` (only
`editWithAI.mode/prompt/seed/additionalImages`), so none is sent — the crop is what gives the product more pixels.

Server: `POST /api/stage/max-realism {provider:'photoroom', furnitureId, guideImage (the crop), referenceImage?, canvas}`
→ `{aiImage, provider, model, quota, roomLock:'client'}`; `/api/health` → `maxRealismProviders`.

Test (16 Dec 2026, sandbox key, 3 calls, ~6–7 s each, all 200): wardrobe 3 doors + 2 drawers + 3 handles + 4 legs,
TV 1 door + niche with 1 shelf + 2 drawers, sofa 3 back + 3 seat cushions with the carved crest — all kept;
scale guard growth 1.02 / 1.03 / 1.00 (the earlier full-frame prompt-A outputs score 1.19 and 1.36 and are
rejected); room pixels outside the crop unchanged; no visible seam. Known issues: the AI may still alter the wall
right next to the product (wardrobe: skirting/corner), the sandbox watermark stays inside the pasted zone, and a
product that already fills most of the photo (sofa) gets little extra resolution from the crop.

## apk-v6 — Gemini (optional provider)

## Pipeline

1. **Placement guide** — the room photo with the product pasted where the user dragged it, at its true
   scale. Clean Photoroom result when available (no sandbox watermark), otherwise the in-app canvas composite.
2. **Gemini image edit** (`gemini-nano-banana-3`, fallback `gemini-nano-banana-2.1` → `gemini-3.1-flash-image`
   on 404): inputs = [guide, shop reference photo of the product] + the engineered prompt below, 2K output.
3. **Room lock** (`public/js/roomlock.js`) — difference mask between the AI output and the original room,
   flood-filled from the placement box, grown and feathered; every other pixel is copied back from the
   original photo. The room is pixel-identical outside the product, its shadow and its reflection.
4. **Fallback** — on any error (401/403, 429 quota/rate, billing, region, safety block, network, timeout)
   the standard result stays on screen with an Arabic explanation.

Mode order is unchanged (server → direct Photoroom → demo); max realism runs after it, using the server's
`GEMINI_API_KEY` when `/api/health` reports `maxRealism: true`, else the user's own key from ⚙️ settings
(localStorage on the phone only). Server endpoint: `POST /api/stage/max-realism {furnitureId, guideImage, canvas}`
→ `{aiImage, model, quota, roomLock:'client'}`.

## Prompt (built by `buildMaxRealismPrompt`, product fields from `data/catalog.json`)

```
Image 1 (the room photo with the placement guide): <guide>
Image 2 (the shop's reference photo of the product): <reference>
Photo edit of a real room photo (image 1). The customer has pasted a furniture product into it as a placement
guide. Image 2 is the shop's reference photo of that exact product: {nameEn}, {L} x {W} x {H} cm (width x depth
x height). Key features to keep exactly: {aiFeatures}.
Goal: make image 1 look like one real photograph taken with the same camera, as if this exact product were
really standing in this room.
1. KEEP THE ROOM - same camera, framing, aspect ratio and field of view. Do not change, move, add or remove
   anything in the room (walls, floor, windows, view outside, lights, ceiling, other furniture and objects).
2. KEEP PLACEMENT - the product stays at the same spot and about the same size in the frame, standing on the
   floor at the same place (only correct the size if it is clearly unrealistic for a {H} cm tall object there).
3. REALISM - correct only the product's perspective so its base and top follow the floor plane and the room's
   vanishing lines (a slight 3D rotation is allowed so it stands parallel to the nearest wall); add soft dark
   contact shadows and ambient occlusion where it touches the floor and walls; match the room's light
   direction, colour temperature, exposure, contrast, grain and sharpness; a subtle reflection on glossy floors.
4. PRODUCT FIDELITY (most important) - identical design to image 2: same number of doors, drawers, shelves,
   cushions and handles, same handle positions, same colours, materials, wood carving pattern and proportions.
   Do not add or remove parts. Remove guide artefacts (hard paste edges, fake shadow). Do not add a TV,
   decorations, pillows, text, logos or watermarks; ignore the background and any other objects of image 2.
Output: one photorealistic image with the same composition and aspect ratio as image 1.
```

Prototype findings (Dec 2026, real Algerian shop photos — ATF 3-door wardrobe, Homestyle TV OSCAR, Dari
Andalusian sofa): the guide + harmonize approach kept door/drawer counts, colours and carving in all three
cases; the one-shot approach (room + product photo, no guide) placed the TV off-frame and redrew the sofa's
carved crest. Giving the model numeric % coordinates made placement worse. The model sometimes corrects the
size toward the real dimensions (the wardrobe grew ~1.5×).

## Getting a Gemini API key

1. Open https://aistudio.google.com/api-keys and sign in with the Google account.
2. Accept the terms, click **Create API key** (a default Google Cloud project is created).
3. Image models have **no free tier** in the Gemini API: on the same page open **Set up billing** for the
   project (Tier 1 = link a billing account / prepay at least $5). The Google Cloud $300 welcome credit
   cannot be used for the Gemini API.
4. Copy the key (starts with `AIza…`), then in the app: ⚙️ → «واقعية قصوى — مفتاح Gemini» → paste →
   «حفظ المفتاح» → «اختبار المفتاح» (free metadata call, no image generated).
5. Under the room photo tick «واقعية قصوى (تجريبي)» and press «توليد المعاينة».

Cost (Gemini pricing page, Dec 2026): `gemini-nano-banana-3` image output $0.0336 (1K) / $0.0504 (2K) per
image, plus input tokens for the two input images and the prompt ($1.50 per 1M tokens — well under $0.01).
