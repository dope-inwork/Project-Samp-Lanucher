// Development mode on an EXISTING game folder (like C:\test-host\game): the launcher uses it, verifies it, launches from it and never modifies it.
process.env.BLAST_TEST = '1'; process.env.BLAST_USER_DATA = '/tmp/e2e-ud-dev';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), dgram = require('dgram'), cp = require('child_process'), EventEmitter = require('events');
const electron = require('electron'); const { app } = electron; app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..'), DEV = '/tmp/e2e-game';
const cfg = require(path.join(ROOT, 'config.js'));
Object.assign(cfg, { serverIp: '127.0.0.1', serverPort: 7777, manifestUrl: 'http://localhost:8000/manifest.json', backendUrl: 'http://localhost:3000', devLogin: false, devSkipVerify: false, devGameDir: DEV,
  successHoldMs: 500, exitPollMs: 500, connectTimeoutMs: 8000, noListFallbackMs: 3000, gameWindowTimeoutSec: 6, statusRefreshMs: 600000 });
let pass = 0, fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); c ? pass++ : fail++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(100); } return false; };
const fingerprint = () => { const out = []; (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) w(p); else { const s = fs.statSync(p); out.push([path.relative(DEV, p), s.size, Math.round(s.mtimeMs), crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')].join('|')); } } })(DEV); return out.sort().join('\n'); };

const G = { running: false, listed: false };
const udp = dgram.createSocket('udp4');
udp.on('message', (m, r) => { const op = m[10], head = m.subarray(0, 11);
  if (op === 0x69) { const b = Buffer.alloc(20); head.copy(b); b.writeUInt16LE(45, 12); b.writeUInt16LE(300, 14); udp.send(b, r.port, r.address); }
  if (op === 0x64) { const names = G.listed ? ['Dope_King'] : ['X_Y']; const parts = [head, Buffer.from([names.length, 0])]; names.forEach((n, i) => { const b = Buffer.alloc(2 + n.length + 8); b[0] = i; b[1] = n.length; b.write(n, 2, 'latin1'); parts.push(b); }); udp.send(Buffer.concat(parts), r.port, r.address); } });
let polls = 0;
cp.execFile = (file, args, opts, cb) => { if (typeof opts === 'function') cb = opts; if (file === 'taskkill') { G.running = false; return cb(null, ''); } polls++; return cb(null, G.running ? `4242|${path.join(DEV, 'gta_sa.exe')}|${polls > 2 ? 'GTA:SA:MP' : ''}\r\n` : ''); };
const spawns = []; cp.spawn = (exe, args, o) => { spawns.push({ exe, args, cwd: o.cwd }); G.running = true; const e = new EventEmitter(); e.pid = 1; e.unref = () => {}; return e; };
let gameRequests = 0; const rf = global.fetch; global.fetch = (u, o) => { if (String(u).includes('/game/')) gameRequests++; return rf(u, o); };
const backendSecret = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'backend', 'data.json'), 'utf8')).secret;
const mkToken = (id, exp) => exp + '.' + crypto.createHmac('sha256', backendSecret()).update(id + '.' + exp).digest('hex');

app.whenReady().then(async () => {
  await new Promise(r => udp.bind(7777, '127.0.0.1', r));
  const M = require(path.join(ROOT, 'main.js')); await until(() => M.getMainWindow(), 5000); await sleep(1500);
  console.log('--- existing game folder (development) ---');
  ok(M.gameDir === DEV && M.readOnlyInstall === true, 'the launcher uses the existing folder as the game directory: ' + M.gameDir);
  const before = fingerprint();
  let r = await M.installer.sync(); ok(r.ok && r.downloaded === 0 && gameRequests === 0, 'verified on first launch with 0 downloads and 0 file requests (' + r.filesChecked + ' files)');
  const A = '111111111111111111', B = '222222222222222222';
  M.setSession({ id: A, username: 'alice', avatar: null }, mkToken(A, Date.now() + 864e5 * 20));
  G.listed = true;
  const s = await M.flow.startConnect('Dope_King', { packs: {}, vsync: true, draw: 'low' }); ok(s.ok, 'CONNECT accepted');
  const done = await until(async () => { const w = M.flow.getLoadingWindow(); return !w || (!w.isDestroyed() && await w.webContents.executeJavaScript("!document.getElementById('ok').hidden")); }, 25000);
  ok(done && spawns.length === 1 && spawns[0].cwd === DEV && spawns[0].exe === path.join(DEV, 'samp.exe'), 'the game is launched from the existing folder: ' + (spawns[0] && spawns[0].exe));
  await until(() => !M.flow.getLoadingWindow(), 8000);
  ok(gameRequests === 0, 'second pass (CONNECT verifies again): still 0 downloads');
  ok(before === fingerprint(), 'THE DEVELOPMENT FOLDER IS BYTE-FOR-BYTE UNCHANGED after verification + launch (' + before.split('\n').length + ' files: sizes, times, SHA-256)');
  ok(!fs.readdirSync(DEV).some(f => /\.part$|quarantine|blast-settings/i.test(f)), 'no .part, quarantine or settings files created in it');
  G.running = false; await sleep(1500);

  console.log('--- sessions of different players ---');
  M.setSession({ id: B, username: 'bob', avatar: null }, mkToken(B, Date.now() + 864e5 * 20));
  ok(M.store.get('user').id === B && (await M.checkSession()).ok, 'player B logs in on the same PC: B is the active session');
  const cross = await (await rf('http://localhost:3000/api/session?id=' + B + '&token=' + encodeURIComponent(mkToken(A, Date.now() + 864e5)))).json();
  ok(cross.ok === false, "player A's token cannot be used for player B's account");
  M.clearSession(); ok(M.store.get('user') === undefined && !(M.store.get('secrets') || {}).session && (await M.checkSession()).ok === false, 'logout clears the user and the saved secret');
  const raw = fs.readFileSync('/tmp/e2e-ud-dev/settings.json', 'utf8'); ok(!/alice|bob/.test(raw) || !raw.includes(A), 'no previous player data is left in the saved settings after logout');
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`); app.exit(fail ? 1 : 0);
}).catch(e => { console.error('TEST CRASH', e); app.exit(2); });
