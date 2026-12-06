// Reliable persistence: atomic writes (tmp + fsync + rename), a .bak copy, corruption recovery, debounced auto-save,
// and OS-encrypted secrets (Electron safeStorage: DPAPI on Windows). Secrets are never written in plaintext.
const fs = require('fs'), path = require('path');
let safeStorage = null; try { safeStorage = require('electron').safeStorage; } catch {}

class Store {
  constructor(file) { this.file = file; this.data = {}; this.timer = null; this.recoveredFromBackup = false; this.load(); }

  load() {
    for (const f of [this.file, this.file + '.bak']) {
      try {
        const d = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (d && typeof d === 'object' && !Array.isArray(d)) { this.data = d; this.recoveredFromBackup = f !== this.file; return; }
      } catch (e) {
        // a corrupt main file is kept aside (never silently overwritten) and the backup is tried next
        if (e.code !== 'ENOENT' && f === this.file) { try { fs.renameSync(this.file, this.file + '.corrupt-' + Date.now()); } catch {} }
      }
    }
    this.data = {};
  }
  all() { return this.data; }
  get(k, d) { return this.data[k] === undefined ? d : this.data[k]; }
  set(patch) { Object.assign(this.data, patch); this.schedule(); }
  del(k) { delete this.data[k]; this.schedule(); }
  schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 250); }

  flush() {
    clearTimeout(this.timer); this.timer = null;
    const tmp = this.file + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const fd = fs.openSync(tmp, 'w');
      try { fs.writeFileSync(fd, JSON.stringify(this.data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (fs.existsSync(this.file)) { try { fs.copyFileSync(this.file, this.file + '.bak'); } catch {} }
      fs.renameSync(tmp, this.file);
      return true;
    } catch (e) { console.error('store flush failed:', e.message); return false; }
  }

  canEncrypt() { try { return !!(safeStorage && safeStorage.isEncryptionAvailable()); } catch { return false; } }
  setSecret(name, value) {
    const s = { ...(this.data.secrets || {}) };
    if (value != null && this.canEncrypt()) s[name] = safeStorage.encryptString(String(value)).toString('base64');
    else delete s[name];                       // no OS encryption available: do NOT fall back to plaintext
    this.set({ secrets: s });
  }
  getSecret(name) {
    try { const b = this.data.secrets && this.data.secrets[name]; return b && this.canEncrypt() ? safeStorage.decryptString(Buffer.from(b, 'base64')) : null; }
    catch { return null; }
  }
}
module.exports = { Store };
