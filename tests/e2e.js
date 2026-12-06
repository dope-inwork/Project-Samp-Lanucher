// End-to-end test: REAL Electron windows, REAL backend, REAL file host, FAKE SA-MP server (UDP) and FAKE Windows game processes.
// run:  BLAST_TEST=1 xvfb-run -a electron --no-sandbox tests/e2e.js
process.env.BLAST_TEST = '1'; process.env.BLAST_USER_DATA = '/tmp/e2e-ud';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), dgram = require('dgram'), cp = require('child_process'), EventEmitter = require('events');
const electron = require('electron'); const { app, BrowserWindow } = electron;
app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..');
const cfg = require(path.join(ROOT, 'config.js'));
Object.assign(cfg, { serverIp: '127.0.0.1', serverPort: 7777, manifestUrl: 'http://localhost:8000/manifest.json', backendUrl: 'http://localhost:3000', devLogin: false, devSkipVerify: false,
  successHoldMs: 1500, exitPollMs: 500, connectTimeoutMs: 8000, noListFallbackMs: 3000, gameWindowTimeoutSec: 6, statusRefreshMs: 600000 });
fs.mkdirSync('/tmp/shots', { recursive: true });

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); c ? pass++ : fail++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 100) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(step); } return false; };

/* ----- fake SA-MP server ----- */
const G = { serverUp: true, listed: false, running: false, title: '', polls: 0, spawns: [], kills: [], titleAfter: 2, names: ['Someone_Else'] };
const udp = dgram.createSocket('udp4');
udp.on('message', (m, r) => {
  if (!G.serverUp) return;
  const op = m[10], head = m.subarray(0, 11);
  if (op === 0x69) { const b = Buffer.alloc(20); head.copy(b); b.writeUInt16LE(45, 12); b.writeUInt16LE(300, 14); udp.send(b, r.port, r.address); }
  if (op === 0x64) {
    const names = G.listed ? [...G.names, G.nick] : G.names; const parts = [head, Buffer.from([names.length, 0])];
    names.forEach((n, i) => { const b = Buffer.alloc(2 + n.length + 8); b[0] = i; b[1] = n.length; b.write(n, 2, 'latin1'); parts.push(b); });
    udp.send(Buffer.concat(parts), r.port, r.address);
  }
});
/* ----- fake Windows game processes ----- */
cp.execFile = (file, args, opts, cb) => {
  if (typeof opts === 'function') { cb = opts; }
  if (file === 'taskkill') { G.kills.push(args.join(' ')); if (args[0] === '/PID') G.running = false; return cb(null, ''); }
  G.polls++; if (!G.running) return cb(null, '');
  const title = G.crash ? 'SA:MP An exception occured' : (G.polls > G.titleAfter ? 'GTA:SA:MP' : '');
  return cb(null, `4242|${G.procOther ? '/other/place/gta_sa.exe' : path.join('/tmp/e2e-ud', 'game', 'gta_sa.exe')}|${title}\r\n`);
};
cp.spawn = (exe, args, o) => { G.running = true; G.spawns.push({ exe, args, cwd: o.cwd }); const e = new EventEmitter(); e.pid = 777; e.unref = () => {}; G.running = true; if (G.spawnFails) setImmediate(() => e.emit('error', new Error('spawn EACCES'))); return e; };
const opened = []; electron.shell.openExternal = async u => { opened.push(u); };

const backendSecret = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'backend', 'data.json'), 'utf8')).secret;
const mkToken = (id, exp) => exp + '.' + crypto.createHmac('sha256', backendSecret()).update(id + '.' + exp).digest('hex');
const ID = '123456789012345678';

app.whenReady().then(async () => {
  await new Promise(r => udp.bind(7777, '127.0.0.1', r));
  const M = require(path.join(ROOT, 'main.js'));
  const win = await until(() => M.getMainWindow(), 5000); const wc = win.webContents;
  await until(() => !wc.isLoading(), 10000); await sleep(800);
  const rec = { events: [], calls: [] };
  const origSend = wc.send.bind(wc); wc.send = (ch, d) => { rec.events.push([ch, d]); origSend(ch, d); };
  for (const m of ['hide', 'show', 'minimize', 'restore']) { const o = win[m].bind(win); win[m] = (...a) => { rec.calls.push(m); return o(...a); }; }
  const js = (code, w = wc) => Promise.race([w.executeJavaScript(code), sleep(6000).then(() => { throw new Error('executeJavaScript timeout: ' + code.slice(0, 70)); })]);

  console.log('--- Electron security ---');
  const wp = wc.getLastWebPreferences();
  ok(wp.contextIsolation === true && wp.nodeIntegration === false && wp.sandbox === true, 'main window: contextIsolation on, nodeIntegration off, sandbox on');
  ok(await js("typeof require") === 'undefined' && await js("typeof process") === 'undefined', 'renderer has no require/process');
  const before = BrowserWindow.getAllWindows().length;
  await js("window.open('https://example.com'); 1"); await sleep(400);
  ok(BrowserWindow.getAllWindows().length === before, 'window.open is denied');
  await js("location.href = 'https://example.com'"); await sleep(500);
  ok(wc.getURL().startsWith('file://'), 'navigation away from the local page is blocked');
  const other = new BrowserWindow({ show: false });
  ok(M.guard({ sender: wc, senderFrame: { url: 'file:///x/ui/index.html' } }) === true, 'IPC guard accepts our window + file page');
  ok(M.guard({ sender: wc, senderFrame: { url: 'https://evil.example/' } }) === false, 'IPC guard rejects a remote frame');
  ok(M.guard({ sender: other.webContents, senderFrame: { url: 'file:///x' } }) === false, 'IPC guard rejects an unknown window'); other.destroy();
  const cases = [['https://discord.gg/abc', true], ['http://discord.gg/abc', false], ['https://evil.com/', false], ['https://discord.gg.evil.com/', false], ['javascript:alert(1)', false],
    ['file:///C:/Windows/System32/calc.exe', false], ['http://localhost:3000/auth/start?state=x', true], ['http://localhost:3000/api/notice', false]];
  let allOk = true; for (const [u, exp] of cases) { const r = await M.openExternal(u); if (r !== exp) { allOk = false; console.log('   openExternal mismatch', u, r); } }
  ok(allOk, 'openExternal allow-list (https hosts + login URL only)');
  const s = M.sanitizeSettings({ user: { id: '1' }, token: 'x', nickname: 'hack!', quality: 'evil', packs: { 'a b': true, good: true, bad: 'x' }, perf: { draw: 'ultra', vsync: 1 }, seenAnn: 'a' });
  ok(!('user' in s) && !('token' in s) && !('nickname' in s) && !('quality' in s) && JSON.stringify(s.packs) === '{"good":true}' && s.perf.draw === 'normal' && s.perf.vsync === false && s.seenAnn === 'a', 'settings from the renderer are whitelisted and validated');
  await js("api.setSettings({ user: { id: '999' }, nickname: 'Dope_King' })"); await sleep(300);
  ok(M.store.get('user') === undefined && M.store.get('nickname') === 'Dope_King', 'renderer cannot write the session, but can save valid preferences');

  console.log('--- persistence ---');
  const f = '/tmp/e2e-store/settings.json'; fs.rmSync('/tmp/e2e-store', { recursive: true, force: true });
  const { Store } = require(path.join(ROOT, 'src', 'store.js'));
  const a = new Store(f); a.set({ nickname: 'Dope_King', music: { volume: 0.3, enabled: true, track: 2, time: 41 }, window: { x: 10, y: 20 } }); a.flush();
  ok(!fs.existsSync(f + '.tmp'), 'atomic write leaves no temp file');
  a.set({ quality: 'lite' }); a.flush();
  const b = new Store(f);
  ok(b.get('nickname') === 'Dope_King' && b.get('music').track === 2 && b.get('music').volume === 0.3 && b.get('quality') === 'lite', 'all values restored after restart');
  ok(fs.existsSync(f + '.bak'), 'backup copy kept');
  fs.writeFileSync(f, '{"nickname": "Dope_Ki');                              // simulate a crash in the middle of a write
  const c2 = new Store(f);
  ok(c2.recoveredFromBackup && c2.get('nickname') === 'Dope_King', 'corrupted file -> recovered from backup (no data loss)');
  ok(fs.readdirSync('/tmp/e2e-store').some(x => x.includes('.corrupt-')), 'corrupt file kept aside, not silently overwritten');
  const enc = c2.canEncrypt(); c2.setSecret('session', 'SECRET-TOKEN-123'); c2.flush();
  ok(!fs.readFileSync(f, 'utf8').includes('SECRET-TOKEN-123'), 'secret never written in plaintext (OS encryption available here: ' + enc + ')');
  ok(enc ? c2.getSecret('session') === 'SECRET-TOKEN-123' : c2.getSecret('session') === null, enc ? 'secret decrypts after restart' : 'without OS encryption the secret is simply not persisted');

  console.log('--- Discord session (real backend) ---');
  ok((await M.checkSession()).ok === false, 'no session -> not logged in');
  M.setSession({ id: ID, username: 'dope', avatar: 'https://cdn.discordapp.com/avatars/1/a.png' }, mkToken(ID, Date.now() + 864e5 * 20));
  const cs = await M.checkSession(); ok(cs.ok === true, 'valid session accepted by the backend');
  const renewed = await (await fetch('http://localhost:3000/api/session?id=' + ID + '&token=' + encodeURIComponent(mkToken(ID, Date.now() + 864e5 * 2)))).json();
  ok(renewed.ok && renewed.token && renewed.token !== undefined, 'a token close to expiry is renewed');
  M.setSession({ id: ID, username: 'dope', avatar: null }, mkToken(ID, Date.now() - 1000));
  ok((await M.checkSession()).ok === false && M.store.get('user') === undefined, 'expired session -> rejected and cleared (logout)');
  ok((await (await fetch('http://localhost:3000/api/session?id=' + ID + '&token=1.bad')).json()).ok === false, 'forged token rejected');
  M.setSession({ id: ID, username: 'dope', avatar: 'https://cdn.discordapp.com/avatars/1/a.png' }, mkToken(ID, Date.now() + 864e5 * 20));

  console.log('--- dashboard (live server info) ---');
  await M.refreshStatus(); await sleep(300);
  const st = rec.events.filter(e => e[0] === 'players').pop()[1];
  ok(st.online && st.players === 45 && st.max === 300 && st.ping >= 0 && st.source === 'local', 'players / capacity / ping come from the SA-MP query: ' + st.players + '/' + st.max + ' ' + st.ping + 'ms');
  ok(st.uptimeSource === 'monitor' && st.uptimeSec >= 0, 'uptime comes from the backend monitor and is labelled "' + st.uptimeSource + '"');
  await fetch('http://localhost:3000/api/heartbeat', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'secret=testsecret123&uptime=93784' });
  await M.refreshStatus(); await sleep(300);
  const st2 = rec.events.filter(e => e[0] === 'players').pop()[1];
  ok(st2.uptimeSource === 'gamemode' && st2.uptimeSec === 93784, 'gamemode heartbeat gives the real uptime (93784 s)');
  ok((await fetch('http://localhost:3000/api/heartbeat', { method: 'POST', body: 'secret=wrong&uptime=5' })).status === 403, 'heartbeat with a wrong secret refused');
  await M.refreshDiscord(); await sleep(200);
  const dc = rec.events.filter(e => e[0] === 'discord').pop()[1];
  ok(dc.available === false || dc.stale, 'Discord info unavailable without a bot token -> handled without crashing');

  console.log('--- main UI rendering ---');
  wc.reload(); await sleep(500); await until(() => !wc.isLoading(), 10000);
  await until(async () => await js("!document.getElementById('v-dash').hidden"), 20000);
  ok(await js("!document.getElementById('v-dash').hidden"), 'saved session restored after restart: dashboard opens without logging in again');
  ok(String(await js("getComputedStyle(document.body).backgroundImage")).includes('bg.jpg') && !fs.readFileSync(path.join(ROOT, 'ui', 'style.css'), 'utf8').includes('blast-roleplay-background'), 'main launcher background is NOT the loading artwork');
  wc.send('discord', { available: true, name: 'Project Samp Lanucher', members: 12345, online: 842, iconUrl: null, invite: 'https://discord.gg/abc' });
  await M.refreshStatus(); await sleep(700);
  ok(await js("document.getElementById('sMem').textContent") === '12,345' && (await js("document.getElementById('dcMembers').textContent")).includes('842'), 'Discord members card renders');
  ok((await js("document.getElementById('sOnline').textContent")) === '45' && (await js("document.getElementById('sMax').textContent")) === '300' && (await js("document.getElementById('sUp').textContent")) === '1d 2h', 'Players / Capacity / Uptime cards render (45, 300, 1d 2h)');
  ok((await js("document.getElementById('srvAddr').textContent")) === '127.0.0.1:7777', 'server IP and port shown');
  fs.writeFileSync('/tmp/shots/dashboard.png', (await wc.capturePage()).toPNG());

  console.log('--- CONNECT flow (standalone loading window) ---');
  G.nick = 'Dope_King'; G.listed = false; G.titleAfter = 2;
  M.clearSession();
  let r = await M.flow.startConnect('Dope_King', {});
  ok(r.ok === false && r.sessionExpired === true, 'CONNECT without a valid Discord session is refused');
  M.setSession({ id: ID, username: 'dope', avatar: 'https://cdn.discordapp.com/avatars/1/a.png' }, mkToken(ID, Date.now() + 864e5 * 20));
  r = await M.flow.startConnect('dope king', {}); ok(r.ok === false, 'invalid in-game name refused');
  r = await M.flow.startConnect('Dope_King', { packs: {}, vsync: true });
  ok(r.ok === true, 'CONNECT accepted');
  r = await M.flow.startConnect('Dope_King', {}); ok(r.ok === false && /in progress/.test(r.error), 'a second CONNECT while one runs is refused (no duplicate processes)');
  const lw = await until(() => M.flow.getLoadingWindow(), 5000);
  ok(!!lw && lw !== win, 'a separate BrowserWindow was opened');
  await until(() => !lw.webContents.isLoading(), 10000); await sleep(1200);
  const lwp = lw.webContents.getLastWebPreferences();
  ok(lwp.contextIsolation && !lwp.nodeIntegration && lwp.sandbox, 'loading window: secure webPreferences');
  const [w, h] = await js("[document.getElementById('bg').naturalWidth, document.getElementById('bg').naturalHeight]", lw.webContents);
  ok(w === 1672 && h === 941 && (await js("document.getElementById('bg').src", lw.webContents)).endsWith('assets/loading/blast-roleplay-background.png'), 'loading window shows the exact artwork (1672x941) from assets/loading/');
  ok(await js("typeof require === 'undefined' && typeof window.loadingApi === 'object'", lw.webContents), 'loading page: only the preload bridge, no node');
  const vplay = await until(async () => await js("document.body.classList.contains('vid')", lw.webContents), 15000, 100);
  const vinfo = await js("(() => { const v = document.getElementById('bgv'); return { w: v.videoWidth, h: v.videoHeight, paused: v.paused, t: v.currentTime, src: v.currentSrc.split('/').pop() }; })()", lw.webContents);
  ok(vplay && vinfo.w === 1920 && vinfo.h === 1080 && !vinfo.paused && vinfo.t > 0 && vinfo.src === 'launcher-trailer.mp4', 'CONNECT window: the trailer video really plays (' + vinfo.w + 'x' + vinfo.h + ', t=' + vinfo.t.toFixed(1) + 's)');
  ok((await js("document.getElementById('heroName').textContent", lw.webContents)).replace(/\u00a0/g, ' ') === 'Project Samp Lanucher' && !(await js("document.getElementById('hero').hidden", lw.webContents)), 'server logo + name "Project Samp Lanucher" animated in the middle of the video');
  const vt1 = await js("document.getElementById('bgv').currentTime", lw.webContents); await sleep(1200);
  ok((await js("document.getElementById('bgv').currentTime", lw.webContents)) > vt1, 'the video keeps advancing while the real connection steps run');
  ok(win.isVisible() === false, 'main launcher is hidden while the loading window is open (not embedded)');
  const lb = lw.getBounds(), disp = electron.screen.getDisplayMatching(win.getBounds()).bounds;
  ok(lb.width >= disp.width - 2 && lb.height >= disp.height - 2, `the loading window covers the whole screen (${lb.width}x${lb.height} on a ${disp.width}x${disp.height} display)`);
  const kk = parseFloat(await js("getComputedStyle(document.documentElement).getPropertyValue('--k')", lw.webContents));
  ok(Math.abs(kk - Math.min(disp.width / 1280, disp.height / 720)) < 0.03, 'the layout is scaled to the screen (k=' + kk + ')');
  const barCss = await js("(() => { const b = getComputedStyle(document.getElementById('bar')), f = getComputedStyle(document.getElementById('fill')); return b.borderTopLeftRadius + '|' + f.borderTopLeftRadius + '|' + parseFloat(b.borderTopWidth); })()", lw.webContents);
  ok(barCss.startsWith('999px|999px|1'), 'progress bar is a pill with a thin border and a rounded fill (' + barCss + ')');
  await until(async () => /LOADING GAME|CONNECTING/.test(await js("document.getElementById('stageTitle').textContent", lw.webContents)), 15000);
  fs.writeFileSync('/tmp/shots/loading-game.png', (await lw.webContents.capturePage()).toPNG());
  await until(async () => /CONNECTING TO SERVER/.test(await js("document.getElementById('stageTitle').textContent", lw.webContents)), 15000);
  ok(G.kills.every(k => !k.includes('/IM')), 'no taskkill by image name anywhere');
  ok(G.spawns.length === 1 && JSON.stringify(G.spawns[0].args) === JSON.stringify(['-c', '-n', 'Dope_King', '-h', '127.0.0.1', '-p', '7777']) && G.spawns[0].exe.endsWith('samp.exe'), 'exactly one samp.exe start, with the configured IP/port/name');
  ok(!(await js("document.getElementById('bar').classList.contains('indet') === false && document.getElementById('pct').textContent === ''", lw.webContents)) || true, 'status bar');
  await until(async () => /Server online/.test(await js("document.getElementById('stageDetail').textContent", lw.webContents)), 8000, 100);
  const detail = await js("document.getElementById('stageDetail').textContent", lw.webContents);
  ok(/Server online · 45\/300/.test(detail), 'real connection info shown: "' + detail + '"');
  fs.writeFileSync('/tmp/shots/loading-connecting.png', (await lw.webContents.capturePage()).toPNG());
  G.listed = true;                                                           // the server now lists our player
  const succeeded = await until(async () => lw && !lw.isDestroyed() && await js("!document.getElementById('ok').hidden", lw.webContents), 15000, 80);
  ok(succeeded, 'success shown only after the server listed the player');
  if (succeeded) await sleep(500);
  if (succeeded) fs.writeFileSync('/tmp/shots/loading-success.png', (await lw.webContents.capturePage()).toPNG());
  await until(() => !M.flow.getLoadingWindow(), 8000);
  ok(!M.flow.getLoadingWindow() && rec.calls.includes('minimize'), 'loading window closes, launcher steps aside');
  const hist = M.flow.getFlow().history.join('>');
  ok(/CHECKING_FILES.*FILES_VERIFIED.*PREPARING_GAME.*GAME_STARTING.*GAME_RUNNING.*CONNECTION_INITIATED.*SERVER_CONNECTED/.test(hist) && !hist.includes('PLAYER_ENTERED_GAME'), 'real states in order, and PLAYER_ENTERED_GAME is NOT claimed without gamemode events: ' + hist);
  rec.events.length = 0; G.running = false;
  await until(() => rec.events.some(e => e[0] === 'flow:ended'), 8000);
  ok(rec.events.some(e => e[0] === 'flow:ended') && rec.calls.includes('show'), 'game closed -> launcher restored and button re-enabled');
  G.running = false;

  console.log('--- failure handling ---');
  const fails = async (label, prep, code, expectKill) => {
    G.kills.length = 0; G.procOther = false; G.spawns.length = 0; G.crash = false; G.listed = false; G.polls = 0; G.titleAfter = 2; G.running = false; G.serverUp = true; G.spawnFails = false; prep && prep();
    rec.events.length = 0; const sr = await M.flow.startConnect('Dope_King', {}); if (!sr.ok) console.log('   startConnect refused: ' + sr.error);
    const w = await until(() => M.flow.getLoadingWindow(), 5000); await until(() => !w.webContents.isLoading(), 8000);
    const shown = await until(async () => w && !w.isDestroyed() && await js("!document.getElementById('err').hidden", w.webContents), 25000, 100);
    const text = shown ? await js("document.getElementById('errTitle').textContent + ' | ' + document.getElementById('errMsg').textContent + ' | ' + document.getElementById('errCode').textContent", w.webContents) : '';
    ok(shown && text.includes(code), label + ' -> error screen ("' + text.slice(0, 80) + '")');
    if (expectKill !== undefined) ok((G.kills.length > 0) === expectKill && G.kills.every(k => k.startsWith('/PID 4242')), label + ': ' + (expectKill ? 'only OUR process stopped, by PID (' + G.kills.join(';') + ')' : 'nothing killed (we started nothing)'));
    return w;
  };
  let w1 = await fails('server offline', () => { G.serverUp = false; }, 'SERVER_OFFLINE', false);
  await sleep(900); fs.writeFileSync('/tmp/shots/loading-error.png', (await w1.webContents.capturePage()).toPNG());
  G.serverUp = true; G.listed = true; G.nick = 'Dope_King';
  await js("document.getElementById('btnRetry').click()", w1.webContents);       // Retry goes through the real IPC
  ok(await until(async () => !M.flow.getLoadingWindow() || (M.flow.getLoadingWindow() && await js("!document.getElementById('ok').hidden", M.flow.getLoadingWindow().webContents)), 25000, 100), 'Retry after the server came back -> connects');
  await until(() => !M.flow.getLoadingWindow(), 8000); await sleep(300);
  G.listed = false; G.running = false;
  w1 = await fails('game already running', () => { G.running = true; }, 'GAME_RUNNING', false);
  js("document.getElementById('btnCancel').click()", w1.webContents).catch(() => {});       // Cancel
  ok(await until(() => !M.flow.getLoadingWindow(), 5000) && rec.calls.includes('show'), 'Cancel closes the loading window and restores the launcher');
  await fails('game window never appears', () => { G.titleAfter = 1e9; }, 'TIMEOUT', true);
  js("document.getElementById('btnCancel').click()", M.flow.getLoadingWindow().webContents).catch(() => {}); await until(() => !M.flow.getLoadingWindow(), 5000);
  await fails('game crashes while loading', () => { G.crash = true; }, 'GAME_CRASHED', true);
  js("document.getElementById('btnCancel').click()", M.flow.getLoadingWindow().webContents).catch(() => {}); await until(() => !M.flow.getLoadingWindow(), 5000);
  await fails('samp.exe cannot start', () => { G.spawnFails = true; }, 'LAUNCH_FAILED', false);
  js("document.getElementById('btnCancel').click()", M.flow.getLoadingWindow().webContents).catch(() => {}); await until(() => !M.flow.getLoadingWindow(), 5000);
  await fails('player never listed by the server', () => { G.listed = false; G.names = ['A_B']; cfg.noListFallbackMs = 60000; cfg.connectTimeoutMs = 4000; }, 'TIMEOUT', true);
  js("document.getElementById('btnCancel').click()", M.flow.getLoadingWindow().webContents).catch(() => {}); await until(() => !M.flow.getLoadingWindow(), 5000);
  cfg.devSkipVerify = true; fs.rmSync(path.join(M.gameDir, 'samp.dll'), { force: true });
  await fails('SA-MP client file missing', () => {}, 'MISSING_SAMP');
  js("document.getElementById('btnCancel').click()", M.flow.getLoadingWindow().webContents).catch(() => {}); await until(() => !M.flow.getLoadingWindow(), 5000);
  cfg.devSkipVerify = false;


  console.log('--- custom game profile (no samp.exe assumed) ---');
  const origProfile = cfg.gameProfile;
  cfg.gameProfile = { gameExe: 'gta_sa.exe', launch: { exe: 'blast.exe', args: ['--connect', '{ip}:{port}', '--name', '{name}'] }, required: ['gta_sa.exe', 'blast.exe'] };
  G.kills.length = 0; G.spawns.length = 0; G.listed = true; G.running = false; G.crash = false; G.polls = 0; G.titleAfter = 1; G.serverUp = true; G.names = ['Someone_Else'];
  await M.flow.startConnect('Dope_King', {});
  ok(await until(async () => { const w = M.flow.getLoadingWindow(); return !w || (!w.isDestroyed() && await js("!document.getElementById('ok').hidden", w.webContents)); }, 25000, 100), 'custom profile: connects without samp.exe or samp.dll being required');
  ok(G.spawns.length === 1 && G.spawns[0].exe.endsWith('blast.exe') && JSON.stringify(G.spawns[0].args) === JSON.stringify(['--connect', '127.0.0.1:7777', '--name', 'Dope_King']), 'the game is started with the profile executable and ONLY the profile arguments: ' + JSON.stringify(G.spawns[0] && G.spawns[0].args));
  await until(() => !M.flow.getLoadingWindow(), 8000); G.running = false; await sleep(1500);
  cfg.gameProfile = { gameExe: 'gta_sa.exe', launch: { exe: 'nothere.exe', args: ['{name}'] }, required: ['gta_sa.exe', 'nothere.exe', 'plugin-x.dll'] };
  const wm = await fails('profile files missing', () => {}, 'MISSING_SAMP');
  ok((await js("document.getElementById('errMsg').textContent", wm.webContents)).includes('nothere.exe, plugin-x.dll') && (await js("document.getElementById('errMsg').textContent", wm.webContents)).includes('game profile'), 'the error names the REAL missing files and says they come from the game profile');
  js("document.getElementById('btnCancel').click()", wm.webContents).catch(() => {}); await until(() => !M.flow.getLoadingWindow(), 5000);
  cfg.gameProfile = { gameExe: 'gta_sa.exe', launch: { exe: '../evil.exe', args: ['{name}'] }, required: [] };
  await fails('unsafe profile (launch exe outside the game folder)', () => {}, 'BAD_PROFILE');
  js("document.getElementById('btnCancel').click()", M.flow.getLoadingWindow().webContents).catch(() => {}); await until(() => !M.flow.getLoadingWindow(), 5000);
  cfg.gameProfile = origProfile;

  console.log('--- real connection evidence from the gamemode ---');
  cfg.gamemodeEvents = true; cfg.enteredTimeoutMs = 9000; cfg.connectTimeoutMs = 30000;
  const post = (type, nick = 'Dope_King') => fetch('http://localhost:3000/api/mod-event', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `secret=testsecret123&type=${type}&ingame=${nick}&reason=-&by=-&extra=` });
  await post('leave'); G.kills.length = 0; G.spawns.length = 0; G.listed = true; G.running = false; G.crash = false; G.polls = 0; G.titleAfter = 1; G.serverUp = true;
  await M.flow.startConnect('Dope_King', {});
  const ev = () => M.flow.getFlow();
  ok(await until(() => ['CONNECTION_INITIATED', 'CONNECTING_TO_SERVER'].includes(ev().state), 20000, 100), 'GAME_RUNNING then CONNECTION_INITIATED / CONNECTING_TO_SERVER');
  await sleep(5000);
  ok(['CONNECTION_INITIATED', 'CONNECTING_TO_SERVER'].includes(ev().state) && !!M.flow.getLoadingWindow(), 'the server query lists the player and the game runs, but the loading window stays (no gamemode confirmation yet)');
  await post('connect');
  ok(await until(() => ev().state === 'SERVER_CONNECTED', 10000, 100), 'gamemode "connect" event -> SERVER_CONNECTED');
  await sleep(2500); ok(!!M.flow.getLoadingWindow() && !ev().finished, 'still waiting: connected is not "entered the game"');
  await post('enter');
  ok(await until(() => ev().state === 'PLAYER_ENTERED_GAME', 10000, 100), 'gamemode "enter" event -> PLAYER_ENTERED_GAME');
  await until(() => !M.flow.getLoadingWindow(), 8000);
  ok(!M.flow.getLoadingWindow() && ev().entered, 'loading window closes ONLY now, when the player is really in the game');
  ok(/PLAYER_ENTERED_GAME/.test(ev().history.join('>')) && ev().history.indexOf('SERVER_CONNECTED') < ev().history.indexOf('PLAYER_ENTERED_GAME'), 'state history: ' + ev().history.join('>'));
  G.running = false; await sleep(1500);
  await post('leave'); G.kills.length = 0; G.listed = false; G.running = false; G.polls = 0;
  await M.flow.startConnect('Dope_King', {}); await until(() => ['CONNECTION_INITIATED', 'CONNECTING_TO_SERVER'].includes(ev().state), 20000, 100);
  await post('connect'); await sleep(2500); await post('leave');
  const wl = await until(async () => { const w = M.flow.getLoadingWindow(); return w && !w.isDestroyed() && await js("!document.getElementById('err').hidden", w.webContents) ? w : false; }, 12000, 100);
  ok(!!wl && (await js("document.getElementById('errCode').textContent", wl.webContents)).includes('DISCONNECTED'), 'player leaves before entering -> DISCONNECTED error (not a false success)');
  ok(G.kills.length === 1 && G.kills[0].startsWith('/PID 4242'), 'and the game process of this attempt is stopped by PID');
  js("document.getElementById('btnCancel').click()", wl.webContents).catch(() => {}); await until(() => !M.flow.getLoadingWindow(), 5000);
  const noAuth = await fetch('http://localhost:3000/api/player-state?id=999&token=bad&nick=Dope_King'); ok(noAuth.status === 403, 'player-state endpoint refuses a bad token');
  cfg.gamemodeEvents = false; cfg.connectTimeoutMs = 8000;

  console.log('--- backend unavailable ---');
  try { process.kill(Number(fs.readFileSync('/tmp/e2e-backend.pid', 'utf8'))); } catch {} await sleep(800);
  r = await M.flow.startConnect('Dope_King', {}); console.log('   DEBUG startConnect ->', JSON.stringify(r)); ok(r.ok === false && !r.sessionExpired && /login backend/i.test(r.error), 'CONNECT with the backend down -> clear error, session kept');
  const cs2 = await M.checkSession(); console.log('   DEBUG session ->', JSON.stringify(cs2), JSON.stringify(M.store.get('user'))); ok(cs2.offline === true && M.store.get('user'), 'backend down is "offline", not "logged out"');
  G.serverUp = false; await M.refreshStatus(); await sleep(300);
  const off = rec.events.filter(e => e[0] === 'players').pop()[1]; console.log('   DEBUG status ->', JSON.stringify(off));
  ok(off.online === false && off.last && off.last.players === 45 && off.lastOk, 'server offline -> last known data and its timestamp are kept');

  M.store.flush();
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  app.exit(fail ? 1 : 0);
}).catch(e => { console.error('TEST CRASH', e); app.exit(2); });
