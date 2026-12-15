# «واقعية قصوى» — maximum-realism staging (experimental, opt-in)

Standard staging (apk-v5) pastes the shop cut-out on the room photo with Photoroom's AI contact shadow.
It is faithful to the product but keeps the **shop photo's camera angle**, so the piece can look pasted.
The opt-in «واقعية قصوى (تجريبي)» mode asks an image-editing model to redraw only the product from the
room camera's viewpoint, with matching light and contact shadows, while the room stays unchanged.

![best](max-realism/best.jpg)
![compare](max-realism/compare.jpg)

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
