# Architecture — داري AR MVP

```
Browser (public/)                         Node backend (server/)                 AI provider
──────────────────                        ──────────────────────                 ───────────
catalog grid  ── GET /api/catalog ──────▶ data/catalog.json
3D viewer (three.js / model-viewer)       (no server call, no AI credit)
room photo + furniture sprite (canvas)
   └─ composite.jpg ── POST /api/stage ─▶ quota.consume(clientId)
                                          ├─ MOCK_MODE → return composite
                                          ├─ photoroom ──── v2/edit (sprite +   ─▶ Photoroom
                                          │                 room + margins)
                                          └─ openai ─────── images/edits ───────▶ OpenAI
                                             (key from .env, server only)  ◀──── PNG
   ◀── { resultDataUrl, quota, disclaimer }
before/after slider
```

## Design decisions
- **Zero dependencies.** Node's built-in `http` and `fetch`; frontend is plain ES modules; three.js, model-viewer and the fonts are vendored in `public/vendor/` (no CDN, works offline). `npm start` works right after cloning; `npm ci` is only needed for the Capacitor Android build.
- **3D is free, AI is metered.** Size checking (the main buying question) never costs credits. Only the realistic photo merge consumes the quota.
- **True scale everywhere.** Procedural meshes are built from `dimensionsCm`; the staging sprite is rendered with an orthographic camera so its pixel width maps linearly to centimeters, then scaled by the wall width the user enters.
- **Composite-then-refine.** The client produces a correctly-scaled rough composite; the AI only refines realism. This keeps placement and proportions under user control and makes mock mode a faithful stand-in.
- **Quota on the server.** Counted per `X-Client-Id` (UUID in localStorage) in `data/runtime/quota.json`. Failed AI calls are refunded. Replace with user accounts + DB for production.
- **Secrets.** `.env` is gitignored; `/api/config` exposes only public flags; tests assert the key never appears in responses.
