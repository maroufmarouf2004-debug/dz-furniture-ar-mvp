// Free-preview quota, kept server-side so the browser cannot reset it by itself.
// Stored in data/runtime/quota.json (gitignored). Swap for a DB in production.
const fs = require('fs');
const path = require('path');

class QuotaService {
  constructor({ limit, file }) {
    this.limit = limit;
    this.file = file || path.join(__dirname, '..', '..', 'data', 'runtime', 'quota.json');
    this.usage = {};
    try {
      this.usage = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (_) { /* first run */ }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.usage, null, 2));
  }

  status(clientId) {
    const used = this.usage[clientId] || 0;
    return { limit: this.limit, used, remaining: Math.max(0, this.limit - used) };
  }

  // Returns the new status, or null when the quota is exhausted.
  consume(clientId) {
    const s = this.status(clientId);
    if (s.remaining <= 0) return null;
    this.usage[clientId] = s.used + 1;
    this._save();
    return this.status(clientId);
  }

  // Give the preview back when the AI call failed.
  refund(clientId) {
    if (this.usage[clientId]) {
      this.usage[clientId] -= 1;
      this._save();
    }
  }

  reset(clientId) {
    delete this.usage[clientId];
    this._save();
    return this.status(clientId);
  }
}

module.exports = { QuotaService };
