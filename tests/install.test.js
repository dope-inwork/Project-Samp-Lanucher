// Installer tests with REAL files, a REAL HTTP file host (tools/dev-host.js) and a REAL manifest. Plain node: node tests/install.test.js
const fs = require('fs'), path = require('path'), cp = require('child_process'), http = require('http'), crypto = require('crypto');
const { createInstaller } = require('../src/install');
let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); c ? pass++ : fail++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const T = '/tmp/it'; fs.rmSync(T, { recursive: true, force: true }); fs.mkdirSync(T, { recursive: true });
const SRC = T + '/host-files', GAME = T + '/player/game', UD = T + '/player/ud';
const rnd = n => crypto.randomBytes(n);
const put = (rel, buf) => { const f = path.join(SRC, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); };
put('gta_sa.exe', rnd(20000)); put('samp.exe', rnd(9000)); put('samp.dll', rnd(15000)); put('data/big.bin', rnd(3 * 1024 * 1024)); put('data/small.txt', 'version one');
put('modloader/HD Roads/r.txt', 'road'); put('userfiles/save1.sav', 'HOST SAVE'); put('gta_sa.set', 'default settings');
const bigSize = fs.statSync(SRC + '/data/big.bin').size, totalSize = [...(function* w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) yield* w(p); else yield fs.statSync(p).size; } })(SRC)].reduce((a, b) => a + b, 0);

let host = null;
async function startHost() {
  if (host) { host.kill(); await sleep(300); }
  host = cp.spawn('node', [path.join(__dirname, '..', 'tools', 'dev-host.js'), SRC], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise(r => host.stdout.on('data', d => String(d).includes('Ready') && r()));
}
const calls = []; const realFetch = global.fetch;
global.fetch = (u, o) => { if (String(u).includes('/game/')) calls.push({ url: decodeURIComponent(String(u)), range: o && o.headers && o.headers.Range }); return realFetch(u, o); };
const reads = []; const realRS = fs.createReadStream; fs.createReadStream = (p, ...a) => { reads.push(String(p)); return realRS(p, ...a); };
const states = [];
const cfg = { manifestUrl: 'http://localhost:8000/manifest.json', protectedPaths: ['userfiles'], extraFilesPolicy: 'quarantine' };
const mk = (extra = {}) => createInstaller({ cfg: { ...cfg, ...(extra.cfg || {}) }, userData: extra.ud || UD, gameDir: extra.game || GAME, readOnly: !!extra.readOnly, onState: s => states.push(s), getPacksState: () => ({}), pcInfo: () => ({ strong: true }) });
const reset = () => { calls.length = 0; reads.length = 0; states.length = 0; };
const names = () => calls.map(c => path.basename(c.url));

(async () => {
  await startHost();
  console.log('--- first installation ---');
  let inst = mk(), r = await inst.sync();
  ok(r.ok && r.firstInstall, 'first install succeeds and is recognised as the first install');
  ok(r.downloaded === totalSize && fs.statSync(GAME + '/data/big.bin').size === bigSize, `downloaded exactly once: ${r.downloaded} bytes = whole game`);
  ok(states.includes('GAME_NOT_INSTALLED') && states.includes('REPAIRING_FILES') && states.includes('FILES_VERIFIED'), 'states: GAME_NOT_INSTALLED > REPAIRING_FILES > FILES_VERIFIED');
  ok(!fs.readdirSync(GAME + '/data').some(f => f.endsWith('.part')), 'no .part leftovers (downloads are atomic)');
  ok(fs.existsSync(UD + '/install.json') && JSON.parse(fs.readFileSync(UD + '/install.json', 'utf8')).files['data/big.bin'], 'installation metadata saved to disk');

  console.log('--- second launch (no full download) ---');
  reset(); inst = mk(); r = await inst.sync();     // new installer object = launcher restarted
  ok(r.ok && !r.firstInstall && r.downloaded === 0 && calls.length === 0, 'second launch: 0 downloads, 0 file requests');
  ok(!reads.some(p => p.endsWith('big.bin')) && reads.some(p => p.endsWith('gta_sa.exe')), 'unchanged large data is trusted (not re-hashed), executables are always hashed');
  ok(states.join() === 'CHECKING_FILES,FILES_VERIFIED', 'states: CHECKING_FILES > FILES_VERIFIED (no repair)');

  console.log('--- missing / corrupted files ---');
  fs.unlinkSync(GAME + '/data/small.txt'); reset(); r = await mk().sync();
  ok(r.ok && r.missing === 1 && names().join() === 'small.txt' && fs.readFileSync(GAME + '/data/small.txt', 'utf8') === 'version one', 'missing file: ONLY that file is downloaded');
  const bf = GAME + '/data/big.bin', b = fs.readFileSync(bf); b[1000] ^= 0xff; fs.writeFileSync(bf, b); reset(); r = await mk().sync();
  ok(r.ok && r.corrupt === 1 && names().join() === 'big.bin' && fs.readFileSync(bf).equals(fs.readFileSync(SRC + '/data/big.bin')), 'corrupted file (same size): detected and ONLY that file is repaired');
  const st0 = fs.statSync(bf); const b2 = fs.readFileSync(bf); b2[5] ^= 1; fs.writeFileSync(bf, b2); fs.utimesSync(bf, st0.atime, st0.mtime); reset(); r = await mk().sync();
  ok(calls.length === 0, 'KNOWN LIMIT: a tampered file with unchanged size AND modified time is not caught by the quick check');
  reset(); r = await mk().sync({ full: true });
  ok(r.corrupt === 1 && names().join() === 'big.bin', 'full verification catches it and repairs only that file');

  console.log('--- interrupted download ---');
  const half = Math.floor(bigSize / 2); fs.unlinkSync(bf); fs.writeFileSync(bf + '.part', fs.readFileSync(SRC + '/data/big.bin').subarray(0, half)); reset(); r = await mk().sync();
  ok(r.ok && r.downloaded === bigSize - half && calls[0].range === `bytes=${half}-` && fs.readFileSync(bf).equals(fs.readFileSync(SRC + '/data/big.bin')), `resumed from byte ${half}: only the missing ${bigSize - half} bytes were downloaded, hash verified`);
  fs.unlinkSync(bf); fs.writeFileSync(bf + '.part', rnd(half)); reset(); r = await mk().sync();           // a garbage partial file (not a prefix of the real file)
  ok(r.ok && fs.readFileSync(bf).equals(fs.readFileSync(SRC + '/data/big.bin')), 'a corrupt partial file is detected by the hash and the file is fetched again correctly');

  console.log('--- game update (changed files only) ---');
  put('data/small.txt', 'version TWO'); put('data/newfile.txt', 'brand new'); await startHost(); reset(); r = await mk().sync();
  ok(r.ok && names().sort().join() === 'newfile.txt,small.txt' && fs.readFileSync(GAME + '/data/small.txt', 'utf8') === 'version TWO', 'update: only the changed and the new file are downloaded');

  console.log('--- player data and unknown files ---');
  fs.writeFileSync(GAME + '/userfiles/save1.sav', 'MY SAVE'); fs.writeFileSync(GAME + '/gta_sa.set', 'my own settings'); put('userfiles/save1.sav', 'HOST SAVE v2'); await startHost(); reset(); r = await mk().sync();
  ok(fs.readFileSync(GAME + '/userfiles/save1.sav', 'utf8') === 'MY SAVE' && fs.readFileSync(GAME + '/gta_sa.set', 'utf8') === 'my own settings', 'protected save game and edited settings are NOT overwritten');
  fs.writeFileSync(GAME + '/cheat.asi', 'x'); fs.writeFileSync(GAME + '/notes.txt', 'mine'); fs.mkdirSync(GAME + '/userfiles', { recursive: true }); fs.writeFileSync(GAME + '/userfiles/extra.asi', 'player file');
  reset(); r = await mk().sync();
  const q = (function* w(d) { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) yield* w(p); else yield p; } })(UD + '/quarantine');
  ok(!fs.existsSync(GAME + '/cheat.asi') && [...q].some(p => p.endsWith('cheat.asi')), 'unknown code file moved to quarantine (recoverable), not deleted');
  ok(fs.existsSync(GAME + '/notes.txt') && fs.existsSync(GAME + '/userfiles/extra.asi'), 'harmless files and files inside protected folders are left alone');
  fs.writeFileSync(GAME + '/cheat2.asi', 'x'); r = await mk({ cfg: { extraFilesPolicy: 'keep' } }).sync(); ok(fs.existsSync(GAME + '/cheat2.asi'), 'policy "keep": nothing is touched');
  fs.unlinkSync(GAME + '/cheat2.asi');

  console.log('--- simultaneous operations ---');
  inst = mk(); const [a, c2] = await Promise.all([inst.sync(), inst.sync()]);
  ok(a.ok && c2.ok && a === c2, 'two simultaneous requests share ONE verification (no parallel work on the same files)');

  console.log('--- hostile / broken manifests ---');
  let served = null; const bad = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(served)); });
  await new Promise(r => bad.listen(8123, r));
  const good = { path: 'ok.txt', size: 1, sha256: 'a'.repeat(64), url: 'http://localhost:8123/game/ok.txt' };
  const badCases = [['path traversal ../', { path: '../evil.txt' }], ['absolute Windows path', { path: 'C:/Windows/evil.dll' }], ['absolute unix path', { path: '/etc/passwd' }], ['backslash traversal', { path: '..\\..\\evil.dll' }],
    ['download from another host', { url: 'http://127.0.0.1:8123/game/ok.txt' }], ['plain http to the internet', { url: 'http://example.com/ok.txt' }], ['bad sha256', { sha256: 'zz' }], ['negative size', { size: -5 }]];
  for (const [label, patch] of badCases) {
    served = { files: [{ ...good, ...patch }] }; fs.rmSync(T + '/evil', { recursive: true, force: true });
    const res = await mk({ ud: T + '/m/ud', game: T + '/m/game', cfg: { manifestUrl: 'http://localhost:8123/manifest.json' } }).sync();
    ok(!res.ok && /Invalid manifest/.test(res.error) && !fs.existsSync(T + '/m/evil.txt') && !fs.existsSync(T + '/evil.txt'), 'manifest rejected: ' + label);
  }
  bad.close();
  const ins = await mk({ cfg: { manifestUrl: 'http://example.com/manifest.json' } }).sync(); ok(!ins.ok && /MANIFEST_INSECURE/.test(ins.error), 'a non-https manifest URL (not localhost) is refused');

  console.log('--- development folder (read-only) ---');
  const DEV = T + '/devdir'; fs.cpSync(SRC, DEV, { recursive: true }); fs.writeFileSync(DEV + '/extra.asi', 'x');
  r = await mk({ ud: T + '/dev-ud', game: DEV, readOnly: true }).sync();
  ok(r.ok && r.downloaded === 0 && fs.existsSync(DEV + '/extra.asi'), 'dev folder identical to the manifest: verified, 0 downloads, nothing moved or deleted');
  fs.writeFileSync(DEV + '/data/small.txt', 'edited in dev'); r = await mk({ ud: T + '/dev-ud', game: DEV, readOnly: true }).sync();
  ok(!r.ok && /read-only|regenerate/i.test(r.error) && fs.readFileSync(DEV + '/data/small.txt', 'utf8') === 'edited in dev', 'dev folder out of date: clear error, the folder is never modified');

  host.kill(); fs.createReadStream = realRS; global.fetch = realFetch;
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH', e); host && host.kill(); process.exit(2); });
