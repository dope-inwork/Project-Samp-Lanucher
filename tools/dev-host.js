// One command test host: hashes a folder, builds the manifest and serves everything on http://localhost:8000
// Usage:  npm run host -- "C:\path\to\GTA folder"
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = 8000;
const arg = process.argv[2];
if (!arg || !fs.existsSync(arg)) { console.error('Usage: npm run host -- "C:\\path\\to\\GTA folder"'); process.exit(1); }
const root = path.resolve(arg);

// Files that change while the game runs must never be hashed (logs...), and settings files the player may edit are "mutable":
// downloaded once if missing, never overwritten or flagged afterwards.
const IGNORE = rel => /\.(log|tmp|bak)$/i.test(rel) || /(^|\/)(thumbs\.db|desktop\.ini)$/i.test(rel)
  || /^(screens|savegames|samp\/screens)\//i.test(rel) || /^gta san andreas user files\//i.test(rel);
const MUTABLE = rel => /\.(set|cfg)$/i.test(rel);

function* walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p); else yield p;
  }
}
const hash = f => new Promise((res, rej) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(f).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});

(async () => {
  const files = [];
  for (const f of walk(root)) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    if (IGNORE(rel)) { console.log('skipped', rel); continue; }
    files.push({ ...(MUTABLE(rel) ? { mutable: true } : {}), path: rel, url: `http://localhost:${PORT}/game/` + rel.split('/').map(encodeURIComponent).join('/'),
      size: fs.statSync(f).size, sha256: await hash(f) });
    console.log('hashed', rel);
  }
  // optional packs (tools/packs.json): only those whose folder really exists in the game files are offered to players
let packs = [];
try { packs = JSON.parse(fs.readFileSync(path.join(__dirname, 'packs.json'), 'utf8')); } catch {}
packs = packs.filter(p => files.some(f => f.path.toLowerCase().startsWith(p.folder.toLowerCase() + '/')));
let gameProfile; try { gameProfile = JSON.parse(fs.readFileSync(path.join(__dirname, 'game-profile.json'), 'utf8')); } catch {}
const version = crypto.createHash('sha256').update(files.map(f => f.path + f.sha256).join('|')).digest('hex').slice(0, 12);
const manifest = JSON.stringify({ version, ...(gameProfile ? { gameProfile } : {}), strictDirs: ['modloader', 'cleo', 'scripts'], packs, files });

  http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (u === '/manifest.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(manifest); }
    if (!u.startsWith('/game/')) { res.writeHead(404); return res.end(); }
    const file = path.resolve(root, u.slice(6));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    const size = fs.statSync(file).size;
    const m = /^bytes=(\d+)-/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    if (start >= size && size > 0) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(m ? 206 : 200, { 'Content-Length': size - start, 'Accept-Ranges': 'bytes',
      ...(m ? { 'Content-Range': `bytes ${start}-${size - 1}/${size}` } : {}) });
    fs.createReadStream(file, { start }).pipe(res);
  }).listen(PORT, () => console.log(`\nReady: ${files.length} files. Test host on http://localhost:${PORT}  (keep this window open)`));
})();
