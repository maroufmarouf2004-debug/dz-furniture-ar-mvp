// Minimal .env loader (no dependencies). Values already set in process.env win.
const fs = require('fs');
const path = require('path');

function loadEnv(file = path.join(__dirname, '..', '..', '.env')) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

function getConfig() {
  loadEnv();
  const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
  const cfg = {
    port: parseInt(process.env.PORT || '3000', 10),
    mockMode: bool(process.env.MOCK_MODE, true),
    freePreviews: parseInt(process.env.FREE_PREVIEWS || '5', 10),
    aiProvider: (process.env.AI_PROVIDER || 'openai').toLowerCase(),
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiImageModel: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1',
    maxUploadMb: parseInt(process.env.MAX_UPLOAD_MB || '8', 10),
  };
  // Safety: without a key we always fall back to mock mode.
  if (!cfg.mockMode && !cfg.openaiApiKey) {
    console.warn('[config] MOCK_MODE=false but OPENAI_API_KEY is empty -> forcing mock mode.');
    cfg.mockMode = true;
  }
  return cfg;
}

module.exports = { loadEnv, getConfig };
