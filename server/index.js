// DZ Furniture AR — MVP backend (Node.js >= 18, zero dependencies).
// Serves the frontend from /public and exposes a small JSON API.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { getConfig } = require('./lib/env');
const { QuotaService } = require('./services/quota');
const { stageRoom } = require('./services/aiStaging');
const { stageWithGemini } = require('./services/providers/gemini');
const { stageWithPhotoroomEditAI } = require('./services/providers/photoroomEditAI');

/** «واقعية قصوى» providers this server has keys for (Photoroom first: it is the default). */
const mrProviders = (config) => [config.photoroomApiKey && 'photoroom', config.geminiApiKey && 'gemini'].filter(Boolean);

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CATALOG_FILE = path.join(ROOT, 'data', 'catalog.json');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.usdz': 'model/vnd.usdz+zip', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json',
};

function loadCatalog() {
  return JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) { reject(new Error('PAYLOAD_TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(new Error('INVALID_JSON')); }
    });
    req.on('error', reject);
  });
}

function clientIdOf(req) {
  const id = String(req.headers['x-client-id'] || '').slice(0, 64).replace(/[^a-zA-Z0-9-]/g, '');
  return id || `ip-${req.socket.remoteAddress}`;
}

function serveStatic(req, res, urlPath) {
  const safe = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(PUBLIC_DIR, safe === '/' ? 'index.html' : safe);
  if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: 'FORBIDDEN' });
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      file = path.join(PUBLIC_DIR, 'index.html'); // SPA fallback
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
}

function createServer(config = getConfig(), quota = new QuotaService({ limit: config.freePreviews })) {
  return http.createServer(async (req, res) => {
    // collapse leading slashes: "//x" would otherwise parse as a host and crash the server
    const url = new URL(String(req.url || '/').replace(/^\/+/, '/'), 'http://localhost');
    const p = url.pathname;
    // CORS for the API, so the Android app (https://localhost) or another static host can use this server.
    if (p.startsWith('/api/')) {
      res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Client-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    }
    try {
      if (req.method === 'GET' && p === '/api/health') {
        const providers = mrProviders(config);
        return sendJson(res, 200, { ok: true, mockMode: config.mockMode, maxRealism: providers.length > 0, maxRealismProviders: providers });
      }
      if (req.method === 'GET' && p === '/api/config') {
        // Public config only — never expose keys.
        return sendJson(res, 200, {
          mockMode: config.mockMode,
          freePreviews: config.freePreviews,
          aiProvider: config.mockMode ? 'mock' : config.aiProvider,
          maxRealism: mrProviders(config).length > 0,
          maxRealismProviders: mrProviders(config),
        });
      }
      if (req.method === 'GET' && p === '/api/catalog') {
        const catalog = loadCatalog();
        const { category, wilaya } = Object.fromEntries(url.searchParams);
        catalog.items = catalog.items.filter((i) =>
          (!category || i.category === category) && (!wilaya || i.wilaya === wilaya));
        return sendJson(res, 200, catalog);
      }
      const itemMatch = /^\/api\/catalog\/([\w-]+)$/.exec(p);
      if (req.method === 'GET' && itemMatch) {
        const item = loadCatalog().items.find((i) => i.id === itemMatch[1]);
        return item ? sendJson(res, 200, item) : sendJson(res, 404, { error: 'NOT_FOUND' });
      }
      if (req.method === 'GET' && p === '/api/quota') {
        return sendJson(res, 200, quota.status(clientIdOf(req)));
      }
      if (req.method === 'POST' && p === '/api/quota/reset') {
        if (!config.mockMode) return sendJson(res, 403, { error: 'RESET_ONLY_IN_MOCK_MODE' });
        return sendJson(res, 200, quota.reset(clientIdOf(req)));
      }
      if (req.method === 'POST' && p === '/api/stage') {
        const body = await readBody(req, config.maxUploadMb * 1024 * 1024 * 3); // 3 images (composite, room, sprite)
        const item = loadCatalog().items.find((i) => i.id === body.furnitureId);
        if (!item) return sendJson(res, 400, { error: 'UNKNOWN_FURNITURE' });
        const cid = clientIdOf(req);
        const after = quota.consume(cid);
        if (!after) return sendJson(res, 402, { error: 'QUOTA_EXCEEDED', quota: quota.status(cid) });
        try {
          const result = await stageRoom({
            compositeDataUrl: body.compositeImage,
            roomDataUrl: body.roomImage,
            spriteDataUrl: body.spriteImage,
            placement: body.placement,
            canvas: body.canvas,
            item,
            config,
          });
          return sendJson(res, 200, {
            ...result,
            quota: after,
            disclaimer: 'المعاينة تقريبية لأغراض التصور فقط. المرجع النهائي هو المقاسات الفعلية للقطعة وللغرفة.',
          });
        } catch (e) {
          quota.refund(cid);
          const status = ['INVALID_IMAGE', 'INVALID_PLACEMENT'].includes(e.message) ? 400 : 502;
          return sendJson(res, status, { error: e.message, quota: quota.status(cid) });
        }
      }
      if (req.method === 'POST' && p === '/api/stage/max-realism') {
        // body: { provider: 'photoroom' | 'gemini' (default: first available), furnitureId,
        //         guideImage (photoroom: the guide CROP around the product; gemini: full guide), referenceImage?, canvas:{width,height} }
        const providers = mrProviders(config);
        if (!providers.length) return sendJson(res, 501, { error: 'MAX_REALISM_DISABLED', code: 'MISSING_KEY' });
        const body = await readBody(req, config.maxUploadMb * 1024 * 1024 * 2);
        const provider = body.provider || providers[0];
        if (!providers.includes(provider)) return sendJson(res, 501, { error: 'PROVIDER_DISABLED', code: 'MISSING_KEY', providers });
        const item = loadCatalog().items.find((i) => i.id === body.furnitureId);
        if (!item) return sendJson(res, 400, { error: 'UNKNOWN_FURNITURE' });
        if (!/^data:image\//.test(body.guideImage || '') || !body.canvas) return sendJson(res, 400, { error: 'INVALID_IMAGE', code: 'INVALID_IMAGE' });
        const cid = clientIdOf(req);
        const after = quota.consume(cid);
        if (!after) return sendJson(res, 402, { error: 'QUOTA_EXCEEDED', quota: quota.status(cid) });
        try {
          const r = provider === 'photoroom'
            ? await stageWithPhotoroomEditAI({ guideDataUrl: body.guideImage, referenceImage: body.referenceImage, item, config })
            : { ...(await stageWithGemini({ guideDataUrl: body.guideImage, item, canvas: body.canvas, config })), provider: 'gemini' };
          return sendJson(res, 200, { ...r, quota: after, roomLock: 'client' });
        } catch (e) {
          quota.refund(cid);
          const code = e.code || 'PROVIDER_ERROR';
          const status = ['INVALID_IMAGE', 'SAFETY', 'BAD_REQUEST'].includes(code) ? 400 : code === 'RATE_LIMIT' ? 429 : 502;
          return sendJson(res, status, { error: code, code, provider, quota: quota.status(cid) });
        }
      }
      if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'NOT_FOUND' });
      if (req.method === 'GET') return serveStatic(req, res, p);
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    } catch (e) {
      const status = e.message === 'PAYLOAD_TOO_LARGE' ? 413 : e.message === 'INVALID_JSON' ? 400 : 500;
      return sendJson(res, status, { error: e.message });
    }
  });
}

if (require.main === module) {
  const config = getConfig();
  createServer(config).listen(config.port, () => {
    console.log(`\n🛋️  DZ Furniture AR running on http://localhost:${config.port}`);
    console.log(`   Mode: ${config.mockMode ? 'MOCK (no API keys needed)' : 'LIVE AI (' + config.aiProvider + ')'}`);
    console.log(`   Free previews per user: ${config.freePreviews}\n`);
  });
}

module.exports = { createServer };
