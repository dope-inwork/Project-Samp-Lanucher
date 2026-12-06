// Game installation: download ONCE, then only verify and repair what is missing / corrupted / changed.
//  - files come from a manifest (path, size, sha256, url). No archive is unpacked, so there is no archive path-traversal risk, and every
//    path and URL from the manifest is validated before use.
//  - each file is downloaded to "<file>.part" (resumable), verified, then renamed over the real file (atomic): a half file never sits in the game folder.
//  - after a full verification the size + modified time of every file is remembered (install.json). Next launches trust unchanged files
//    without re-hashing gigabytes, but code-like files (exe, dll, asi, ...) are ALWAYS hashed.
//  - player data (protected paths, mutable settings) is never overwritten or removed. Unknown code files are moved to a quarantine
//    folder (policy "quarantine"), never silently deleted.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { safeRel, inside, safeUrl } = require('./safe');
const { Store } = require('./store');

const CRITICAL_EXT = ['.exe', '.dll', '.asi', '.cs', '.cleo', '.ini', '.cfg', '.lua', '.dat', '.sf'];
const CODE_EXT = ['.asi', '.dll', '.cs', '.cleo', '.lua', '.exe', '.sf'];
const dottedOf = folder => { const p = folder.split('/'); p[p.length - 1] = '.' + p[p.length - 1]; return p.join('/'); };

function createInstaller(d) {
  const { cfg, userData, gameDir, readOnly = false, send = () => {}, onState = () => {}, getPacksState = () => ({}), pcInfo = () => ({ strong: true }), log = () => {} } = d;
  const meta = new Store(path.join(userData, 'install.json'));
  let updating = false;

  const sha256 = file => new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', x => h.update(x)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
  const protectedList = () => (cfg.protectedPaths || []).map(p => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase());
  const isProtected = rel => { const r = rel.toLowerCase(); return protectedList().some(p => r === p || r.startsWith(p + '/')); };
  const isCritical = f => CRITICAL_EXT.includes(path.extname(f.path).toLowerCase()) && f.size < 60 * 1024 * 1024;

  /* ---------- manifest (validated) ---------- */
  function validateManifest(m) {
    if (!m || typeof m !== 'object' || !Array.isArray(m.files)) throw new Error('Invalid manifest: no file list');
    if (m.files.length > 200000) throw new Error('Invalid manifest: too many files');
    const mHost = (safeUrl(cfg.manifestUrl) || {}).host;
    const hosts = (cfg.allowedDownloadHosts && cfg.allowedDownloadHosts.length) ? cfg.allowedDownloadHosts : [mHost];
    const seen = new Set();
    for (const f of m.files) {
      const rel = safeRel(f && f.path);
      if (!rel) throw new Error('Invalid manifest: unsafe path "' + (f && f.path) + '"');
      if (seen.has(rel.toLowerCase())) throw new Error('Invalid manifest: duplicate path ' + rel);
      seen.add(rel.toLowerCase());
      if (!Number.isInteger(f.size) || f.size < 0) throw new Error('Invalid manifest: bad size for ' + rel);
      if (!/^[a-f0-9]{64}$/.test(String(f.sha256))) throw new Error('Invalid manifest: bad sha256 for ' + rel);
      const u = safeUrl(f.url);
      if (!u || !hosts.includes(u.host)) throw new Error('Invalid manifest: download URL for ' + rel + ' is not https or not on an allowed host');
      f.path = rel;
    }
    for (const p of m.packs || []) if (!safeRel(p.folder)) throw new Error('Invalid manifest: unsafe pack folder');
    return m;
  }
  async function loadManifest() {
    if (!safeUrl(cfg.manifestUrl)) throw new Error('MANIFEST_INSECURE: manifestUrl must be https (http is allowed only for localhost)');
    let m;
    try { m = await (await fetch(cfg.manifestUrl, { signal: AbortSignal.timeout(8000) })).json(); }
    catch { throw new Error('Cannot load manifest from ' + cfg.manifestUrl); }
    validateManifest(m);
    try { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(path.join(userData, 'manifest-cache.json'), JSON.stringify(m)); } catch {}
    return m;
  }
  const cachedManifest = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, 'manifest-cache.json'), 'utf8')); } catch { return null; } };

  /* ---------- optional content packs: a disabled pack is the same folder with a dot in front ---------- */
  const packDefault = p => p.default !== undefined ? p.default : ((p.heavy ?? !!p.badge) ? pcInfo().strong : true);
  const packOn = (p, st) => st[p.key] !== undefined ? st[p.key] : packDefault(p);
  function effFor(manifest) {
    if (readOnly) return rel => rel;                                   // a read-only folder cannot have its pack folders renamed: verify the real paths
    const off = (manifest.packs || []).filter(p => !packOn(p, getPacksState()));
    return rel => { for (const p of off) { const f = p.folder.toLowerCase() + '/'; if (rel.toLowerCase().startsWith(f)) return dottedOf(p.folder) + '/' + rel.slice(f.length); } return rel; };
  }
  function applyPackFolders(manifest) {
    if (readOnly) return;
    const st = getPacksState();
    for (const p of manifest.packs || []) {
      const on = packOn(p, st), dir = path.join(gameDir, p.folder), dotted = path.join(gameDir, dottedOf(p.folder));
      try { if (on && !fs.existsSync(dir) && fs.existsSync(dotted)) fs.renameSync(dotted, dir); if (!on && fs.existsSync(dir) && !fs.existsSync(dotted)) fs.renameSync(dir, dotted); } catch {}
    }
  }

  /* ---------- download one file: resumable, into <file>.part ---------- */
  async function downloadTo(url, part, onBytes, retried = false) {
    fs.mkdirSync(path.dirname(part), { recursive: true });
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {} });
    if (res.status === 416) {                                           // our partial file is not valid for this server: start over once
      try { fs.unlinkSync(part); } catch {}
      if (retried) throw new Error('Server refused the download range for ' + url);
      return downloadTo(url, part, onBytes, true);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const resumed = res.status === 206;
    if (!resumed && have) onBytes(-have);                              // the server ignored Range: the partial bytes are thrown away
    const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
    for await (const chunk of res.body) {
      if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
      onBytes(chunk.length);
    }
    await new Promise((r, j) => out.end(e => e ? j(e) : r()));
  }

  /* ---------- unknown code files: quarantine / delete / keep ---------- */
  function* walk(dir) {
    let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) { const p = path.join(dir, e.name); if (e.isDirectory()) yield* walk(p); else yield p; }
  }
  function handleExtras(manifest, eff) {
    const policy = cfg.extraFilesPolicy || 'quarantine';
    if (readOnly || policy === 'keep' || cfg.safeLaunch) return 0;
    const known = new Set(manifest.files.map(f => eff(f.path).toLowerCase()));
    const strict = (manifest.strictDirs || ['modloader', 'cleo', 'scripts']).map(s => s.toLowerCase());
    const stamp = new Date().toISOString().replace(/[:.]/g, '-'); let n = 0;
    for (const file of walk(gameDir)) {
      const rel = path.relative(gameDir, file).split(path.sep).join('/'), low = rel.toLowerCase();
      if (known.has(low) || low.endsWith('.part') || isProtected(rel)) continue;
      const inStrict = strict.some(s => low === s || low.startsWith(s + '/'));
      if (!(inStrict || CODE_EXT.includes(path.extname(low)))) continue;
      try {
        if (policy === 'delete') fs.unlinkSync(file);
        else { const to = path.join(userData, 'quarantine', stamp, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); try { fs.renameSync(file, to); } catch { fs.copyFileSync(file, to); fs.unlinkSync(file); } }
        n++; log(`${policy}: ${rel}`);
      } catch {}
    }
    return n;
  }

  /* ---------- verify + repair ---------- */
  async function runSync(opts = {}) {
    if (cfg.devSkipVerify) { send('progress', { percent: 100, speed: 0 }); send('status', 'Dev mode: file check skipped'); return { ok: true, skipped: true }; }
    try {
      onState('CHECKING_FILES', 'Checking game files…');
      send('status', 'Checking files...');
      const manifest = await loadManifest();
      const eff = effFor(manifest); applyPackFolders(manifest);
      const old = meta.all(), trusted = old.dir === gameDir && old.files ? old.files : {}, fresh = {};
      const todo = []; let existing = 0, missing = 0, corrupt = 0, checked = 0;
      const allBytes = manifest.files.reduce((a, f) => a + f.size, 0) || 1;
      send('status', 'Verifying game files...');
      for (const f of manifest.files) {
        const rel = eff(f.path), dest = path.join(gameDir, rel);
        if (!inside(gameDir, rel)) throw new Error('Invalid manifest: path leaves the game folder: ' + rel);
        let st = null; try { st = fs.statSync(dest); } catch {}
        let ok;
        if (st) existing++;
        if (!st) { ok = false; missing++; }
        else if (f.mutable || isProtected(rel)) ok = true;                     // player data and settings the game edits: never touched
        else if (st.size !== f.size) { ok = false; corrupt++; }
        else {
          const t = trusted[f.path];
          const needHash = opts.full || isCritical(f) || !t || t.sha256 !== f.sha256 || t.size !== st.size || Math.abs(t.mtimeMs - st.mtimeMs) > 2;   // the manifest hash changed = the game was updated
          ok = needHash ? (await sha256(dest)) === f.sha256 : true;
          if (!ok) corrupt++;
        }
        if (ok && st) fresh[f.path] = { size: st.size, mtimeMs: st.mtimeMs, sha256: f.sha256 };
        else if (!ok) todo.push({ f, rel, dest });
        checked += f.size; send('progress', { percent: (checked / allBytes) * 100, speed: 0 });
      }
      let downloaded = 0, firstInstall = existing === 0;
      if (todo.length) {
        if (readOnly) throw new Error(`The development folder differs from the manifest in ${todo.length} file(s) (${todo.slice(0, 3).map(t => t.rel).join(', ')}). It is read-only for the launcher: regenerate the manifest (npm run host).`);
        if (firstInstall) onState('GAME_NOT_INSTALLED', 'The game is not installed yet. Installing…');
        onState('REPAIRING_FILES', firstInstall ? 'Installing the game (first time only)…' : `Repairing ${todo.length} file(s)…`);
        const total = todo.reduce((a, t) => a + t.f.size, 0);
        let done = todo.reduce((a, t) => { try { return a + Math.min(fs.statSync(t.dest + '.part').size, t.f.size); } catch { return a; } }, 0);
        let last = Date.now(), lastBytes = done;
        const tick = n => {
          done += n; if (n > 0) downloaded += n;
          const now = Date.now();
          if (now - last >= 500) { send('progress', { percent: total ? Math.min(100, done / total * 100) : 100, speed: Math.max(0, (done - lastBytes) / ((now - last) / 1000)) }); last = now; lastBytes = done; }
        };
        for (const { f, rel, dest } of todo) {
          send('status', firstInstall ? 'Installing game files...' : 'Downloading game files...');
          const part = dest + '.part';
          await downloadTo(f.url, part, tick);
          if (!f.mutable && (await sha256(part)) !== f.sha256) {
            try { fs.unlinkSync(part); } catch {}                              // a stale partial file may have been resumed: once more from scratch
            await downloadTo(f.url, part, () => {});
            if ((await sha256(part)) !== f.sha256) { try { fs.unlinkSync(part); } catch {} throw new Error('Hash mismatch: ' + rel + ' (did it change on the host? rebuild the manifest)'); }
          }
          try { fs.renameSync(part, dest); } catch (e) { throw new Error('Cannot replace ' + rel + ' (' + e.code + '). Is the game running?'); }
          const st = fs.statSync(dest); fresh[f.path] = { size: st.size, mtimeMs: st.mtimeMs, sha256: f.sha256 };
        }
        send('progress', { percent: 100, speed: 0 });
      }
      const quarantined = handleExtras(manifest, eff);
      meta.set({ dir: gameDir, manifestVersion: manifest.version || null, gameVersion: manifest.gameVersion || null, installedAt: old.installedAt || Date.now(), verifiedAt: Date.now(), files: fresh });
      meta.flush();
      onState('FILES_VERIFIED', 'Game files verified');
      send('status', 'Ready to play');
      return { ok: true, firstInstall, missing, corrupt, downloaded, filesChecked: manifest.files.length, quarantined, manifest };
    } catch (e) { send('status', 'Error: ' + e.message); return { ok: false, error: e.message }; }
  }

  // One verification/update at a time. A second request (for example CONNECT pressed while the launcher is still verifying at startup)
  // JOINS the running one and gets its result instead of failing or starting a parallel operation on the same files.
  let current = null;
  function sync(opts = {}) {
    if (current) return current;
    updating = true;
    current = runSync(opts).finally(() => { current = null; updating = false; });
    return current;
  }

  return { sync, loadManifest, cachedManifest, sha256, meta, isProtected, effFor, packOn, validateManifest, isUpdating: () => updating,
           installed: () => { const m = meta.all(); return { dir: m.dir, installedAt: m.installedAt, verifiedAt: m.verifiedAt, gameVersion: m.gameVersion, manifestVersion: m.manifestVersion }; } };
}
module.exports = { createInstaller };
