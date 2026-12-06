const { app, BrowserWindow, ipcMain, shell, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const cp = require('child_process');
const RPC = require('discord-rpc');
const cfg = require('./config');
const { Store } = require('./src/store');
const samp = require('./src/samp');
const security = require('./src/security');
const createFlow = require('./src/flow');
const { createInstaller } = require('./src/install');

/* ---------- one stable data folder ---------- */
// Dev runs ("my-launcher") and installed builds ("Project Samp Lanucher") used different folders, so settings and the 4 GB game "disappeared".
const userData = process.env.BLAST_USER_DATA || path.join(app.getPath('appData'), 'Project Samp Lanucher');
(function migrateLegacy() {
  if (process.env.BLAST_USER_DATA) return;
  try {
    const legacy = path.join(app.getPath('appData'), 'my-launcher');
    if (fs.existsSync(path.join(userData, 'settings.json')) || !fs.existsSync(path.join(legacy, 'settings.json'))) return;
    fs.mkdirSync(userData, { recursive: true });
    for (const f of ['settings.json', 'settings.json.bak', 'manifest-cache.json', 'launch.log']) { try { fs.copyFileSync(path.join(legacy, f), path.join(userData, f)); } catch {} }
    try { if (!fs.existsSync(path.join(userData, 'game'))) fs.renameSync(path.join(legacy, 'game'), path.join(userData, 'game')); } catch {}
  } catch {}
})();
app.setPath('userData', userData);
const gotLock = process.env.BLAST_TEST ? true : app.requestSingleInstanceLock();   // never two launchers
if (!gotLock) app.quit();

let win;
let flowApi = null;
const store = new Store(path.join(userData, 'settings.json'));

/* ---------- where the game lives ---------- */
// Development: cfg.devGameDir (for example C:\test-host\game) is inspected and USED, but the launcher never modifies it (read-only).
// Production: the folder saved in settings (store.gameDir), otherwise the managed folder inside the launcher's data folder.
const devDir = cfg.devGameDir && fs.existsSync(cfg.devGameDir) ? path.resolve(cfg.devGameDir) : null;
const readOnlyInstall = !!devDir;
const savedDir = store.get('gameDir');
const gameDir = devDir || (typeof savedDir === 'string' && path.isAbsolute(savedDir) && savedDir.length < 260 ? savedDir : path.join(userData, 'game'));

/* ---------- validation of everything the renderer may send ---------- */
const NAME_RE = /^[A-Z][a-z]+_[A-Z][a-z]+$/;
function sanitizePerf(p) {
  p = p && typeof p === 'object' ? p : {};
  return { vsync: p.vsync === true, noShadows: p.noShadows === true, noPost: p.noPost === true,
    draw: ['normal', 'medium', 'low'].includes(p.draw) ? p.draw : 'normal', mem: ['auto', '128', '256', '512'].includes(String(p.mem)) ? String(p.mem) : 'auto' };
}
function sanitizePacks(p) {
  const out = {};
  if (p && typeof p === 'object') for (const [k, v] of Object.entries(p)) if (/^[A-Za-z0-9_-]{1,40}$/.test(k) && typeof v === 'boolean' && Object.keys(out).length < 60) out[k] = v;
  return out;
}
function sanitizeSettings(s) {
  const out = {};
  if (!s || typeof s !== 'object') return out;
  if (typeof s.nickname === 'string' && (s.nickname === '' || (NAME_RE.test(s.nickname) && s.nickname.length <= 20))) out.nickname = s.nickname;
  if (s.perf) out.perf = sanitizePerf(s.perf);
  if (s.packs) out.packs = sanitizePacks(s.packs);
  if (['auto', 'full', 'lite'].includes(s.quality)) out.quality = s.quality;
  if (typeof s.seenAnn === 'string' && s.seenAnn.length <= 60) out.seenAnn = s.seenAnn;
  return out;
}

/* ---------- session (Discord login result). Only OUR backend session token is kept, encrypted by the OS; no Discord token is ever stored ---------- */
let memToken = null;
const getToken = () => memToken || store.getSecret('session');
function setSession(user, token) {
  memToken = token;
  const av = user.avatar && /^https:\/\/cdn\.discordapp\.com\//.test(user.avatar) ? user.avatar : null;
  store.set({ user: { id: String(user.id), username: String(user.username).slice(0, 40), avatar: av } });
  store.setSecret('session', token); store.flush();
}
function clearSession() { memToken = null; store.del('user'); store.setSecret('session', null); store.flush(); }
async function checkSession() {
  const user = store.get('user'), token = getToken();
  if (cfg.devLogin && user) return { ok: true };
  if (!user || !token) return { ok: false, offline: false };
  try {
    const r = await fetch(`${cfg.backendUrl}/api/session?id=${encodeURIComponent(user.id)}&token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(4000) });
    if (r.status === 403) { clearSession(); return { ok: false, offline: false }; }
    const j = await r.json();
    if (j.token) { memToken = j.token; store.setSecret('session', j.token); store.flush(); }   // renewed before it expires
    return { ok: !!j.ok, offline: false };
  } catch { return { ok: false, offline: true }; }
}

/* ---------- Discord Rich Presence ---------- */
const rpc = new RPC.Client({ transport: 'ipc' });
const startTime = new Date();
let rpcReady = false;
function setStatus(state) {
  if (!rpcReady) return;
  rpc.setActivity({ details: cfg.serverName, state, startTimestamp: startTime, largeImageKey: cfg.discordImageKey, largeImageText: cfg.serverName, instance: false }).catch(() => {});
}
rpc.on('ready', () => { rpcReady = true; setStatus('In the Main Menu'); });
if (!process.env.BLAST_TEST) rpc.login({ clientId: cfg.discordClientId }).catch(() => {});   // Discord closed? the launcher still works

function pcInfo() {
  const ramGB = Math.round(os.totalmem() / 2 ** 30), cores = os.cpus().length;
  return { ramGB, cores, strong: ramGB >= 8 && cores >= 4 };
}
/* ---------- apply launcher settings to the game files ---------- */
function screenRes() {
  const d = screen.getPrimaryDisplay();
  return { w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor) };
}
function setIniKey(file, key, value) {
  if (!fs.existsSync(file)) return false;
  const txt = fs.readFileSync(file, 'utf8');
  const re = new RegExp('^(\\s*' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*=\\s*)([^\\r\\n]*)', 'im');
  if (!re.test(txt)) return false;
  fs.writeFileSync(file, txt.replace(re, (_, a) => a + value));
  return true;
}
function applyGameSettings(p) {
  if (readOnlyInstall) { logLaunch('development folder is read-only: launcher settings were not written to the game files'); return { applied: [], skipped: ['resX', 'resY', 'vsync', 'noShadows', 'noPost', 'draw', 'mem'] }; }
  const { w, h } = screenRes();
  const vals = { resX: w, resY: h, vsync: !!p.vsync, noShadows: !!p.noShadows, noPost: !!p.noPost, draw: p.draw || 'normal', mem: p.mem || 'auto' };
  try { fs.writeFileSync(path.join(gameDir, 'blast-settings.json'), JSON.stringify(vals)); } catch {}
  const applied = new Set();
  for (const t of cfg.settingTargets || []) {
    const raw = vals[t.setting];
    const v = t.map ? t.map[String(raw)] : String(raw);
    try { if (v !== undefined && setIniKey(path.join(gameDir, t.file), t.key, v)) applied.add(t.setting); } catch {}
  }
  return { applied: [...applied], skipped: Object.keys(vals).filter(k => !applied.has(k)) };
}


/* ---------- installation (download once, verify, repair) ---------- */
const installer = createInstaller({ cfg, userData, gameDir, readOnly: readOnlyInstall, send, log: l => logLaunch(l), pcInfo,
  onState: (s, d) => flowApi && flowApi.onInstallState(s, d), getPacksState: () => store.get('packs') || {} });
const syncGame = opts => installer.sync(opts && typeof opts === 'object' ? opts : {});

function send(ch, data) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
  if (flowApi) flowApi.onMainEvent(ch, data);
}

/* ---------- launch log + real process tracking ---------- */
function logLaunch(line) {
  try { fs.mkdirSync(userData, { recursive: true }); fs.appendFileSync(path.join(userData, 'launch.log'), new Date().toISOString() + '  ' + line + '\n'); } catch {}
}
const runCmd = (file, args) => new Promise(res => {
  try { cp.execFile(file, args, { windowsHide: true, timeout: 6000 }, (e, out) => res(e ? null : String(out))); } catch { res(null); }
});
// Every running instance of the game executable: [{pid, path, title}]. null = cannot be checked (not Windows). Only the PID we started is ever stopped.
async function listGameProcesses(exeName) {
  if (!/^[A-Za-z0-9_.-]{1,60}\.exe$/.test(String(exeName))) return null;
  const script = `Get-CimInstance Win32_Process -Filter "Name='${exeName}'" | ForEach-Object { $t=''; try { $t=(Get-Process -Id $_.ProcessId -ErrorAction Stop).MainWindowTitle } catch {}; "$($_.ProcessId)|$($_.ExecutablePath)|$t" }`;
  const out = await runCmd('powershell', ['-NoProfile', '-Command', script]);
  if (out === null) return null;
  return out.split(/\r?\n/).filter(Boolean).map(l => { const [pid, p, ...t] = l.split('|'); return { pid: Number(pid), path: p || '', title: t.join('|').trim() }; }).filter(x => x.pid > 0);
}
function killPid(pid) { if (Number.isInteger(pid) && pid > 0) { try { cp.execFile('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true }, () => {}); } catch {} } }
async function fetchPlayerState(nick) {           // server-side evidence (gamemode callbacks) for this player, through our backend
  const u = store.get('user'), token = getToken();
  if (!u || !token) return null;
  try {
    const r = await fetch(`${cfg.backendUrl}/api/player-state?id=${encodeURIComponent(u.id)}&token=${encodeURIComponent(token)}&nick=${encodeURIComponent(nick)}`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

/* ---------- moderation notices (kick / ban / warn) from the backend ---------- */
async function linkAccount(nickname) {                  // tells the backend which Discord account plays as this in-game name
  const u = store.get('user'), token = getToken();
  if (!u || !token || cfg.devLogin) return;
  try {
    await fetch(cfg.backendUrl + '/api/link', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: u.id, token, nickname }), signal: AbortSignal.timeout(4000) });
  } catch {}
}
let noticeTimer = null;
function startNoticePolling() {
  if (noticeTimer || cfg.devLogin) return;
  noticeTimer = setInterval(async () => {
    const u = store.get('user'), token = getToken();
    if (!u || !token) return;
    try {
      const r = await (await fetch(`${cfg.backendUrl}/api/notice?id=${encodeURIComponent(u.id)}&token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(4000) })).json();
      if (r && ['kick', 'ban', 'warn'].includes(r.type)) {
        send('kick', { type: r.type, reason: String(r.reason || '').slice(0, 200), by: String(r.by || '').slice(0, 40), extra: String(r.extra || '').slice(0, 60) });
        if (win && !win.isDestroyed()) { win.show(); win.restore(); win.focus(); }
      }
    } catch {}
  }, 5000);
}

/* ---------- live server information ---------- */
// players / max / ping come from the SA-MP query (ping = what THIS player gets). SA-MP queries have NO uptime:
// uptime comes from our backend (gamemode heartbeat, or monitor), and is labelled with its source.
let lastStatus = store.get('lastStatus') || null;
async function refreshStatus() {
  const [q, b] = await Promise.all([
    samp.queryInfo(cfg.serverIp, cfg.serverPort),
    fetch(cfg.backendUrl + '/api/status', { signal: AbortSignal.timeout(4000) }).then(r => r.ok ? r.json() : null).catch(() => null)
  ]);
  const bk = b && b.ip ? b : null;                       // backend counts only when it actually monitors a server
  const online = q ? true : !!(bk && bk.online);
  const st = { online, source: q ? 'local' : (bk ? 'backend' : 'none'), checkedAt: Date.now(), ip: cfg.serverIp, port: cfg.serverPort, serverName: cfg.serverName,
    players: q ? q.players : (bk && bk.online ? bk.players : null), max: q ? q.max : (bk && bk.online ? bk.max : null), ping: q ? q.ping : (bk && bk.online ? bk.ping : null),
    uptimeSec: bk ? bk.uptimeSec : null, uptimeSource: bk ? bk.uptimeSource : null,
    lastOk: q ? Date.now() : ((bk && bk.lastOk) || (lastStatus && lastStatus.lastOk) || null) };
  if (online) { lastStatus = st; store.set({ lastStatus: st }); }
  send('players', { ...st, last: online ? null : lastStatus });
}
let lastDiscord = store.get('lastDiscord') || null;
async function refreshDiscord() {
  try {
    const j = await (await fetch(cfg.backendUrl + '/api/discord', { signal: AbortSignal.timeout(5000) })).json();
    if (j && j.available) { lastDiscord = j; store.set({ lastDiscord: j }); return send('discord', j); }
  } catch {}
  send('discord', lastDiscord ? { ...lastDiscord, stale: true } : { available: false, invite: cfg.discordInvite || null });
}
let statusTimers = [];
function startStatusPolling() {
  statusTimers.forEach(clearInterval);
  if (lastStatus) send('players', { ...lastStatus, online: false, last: lastStatus, cached: true });
  if (lastDiscord) send('discord', { ...lastDiscord, stale: true });
  refreshStatus(); refreshDiscord();
  statusTimers = [setInterval(refreshStatus, cfg.statusRefreshMs || 15000), setInterval(refreshDiscord, 60000)];
}

/* ---------- windows ---------- */
const openExternal = security.makeOpenExternal(shell, cfg.allowedExternalHosts || ['discord.gg', 'discord.com'], cfg.backendUrl);
const guard = security.makeGuard(() => [win, flowApi && flowApi.getLoadingWindow()]);
security.hardenAll();

function onScreen(p) {
  try { return require('electron').screen.getAllDisplays().some(d => p.x + 100 >= d.workArea.x && p.x + 100 <= d.workArea.x + d.workArea.width && p.y + 40 >= d.workArea.y && p.y + 40 <= d.workArea.y + d.workArea.height); } catch { return false; }
}
function createMainWindow() {
  const pos = store.get('window') || {};
  const opts = { width: 1280, height: 720, frame: false, resizable: false, backgroundColor: '#111', show: false, icon: path.join(__dirname, 'ui', 'logo.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } };
  if (Number.isInteger(pos.x) && Number.isInteger(pos.y) && onScreen(pos)) { opts.x = pos.x; opts.y = pos.y; }
  win = new BrowserWindow(opts);
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  let mt = null;
  win.on('move', () => { clearTimeout(mt); mt = setTimeout(() => { if (win && !win.isDestroyed() && !win.isMinimized()) { const [x, y] = win.getPosition(); store.set({ window: { x, y } }); } }, 400); });
  win.webContents.on('render-process-gone', (_, det) => { logLaunch('main window crashed: ' + det.reason); if (win && !win.isDestroyed()) win.reload(); });
  win.webContents.on('did-finish-load', startStatusPolling);
}

flowApi = createFlow({
  cfg, store, cp, gameDir, getMain: () => win, send, syncGame, applyGameSettings, listGameProcesses, killPid, fetchPlayerState, cachedManifest: () => installer.cachedManifest(), logLaunch, guard, setStatus,
  linkAccount, startNoticePolling, checkSession, NAME_RE, sanitizePerf, sanitizePacks, readOnlyInstall,
  onEnded: info => send('flow:ended', info || {})
});

if (gotLock) {
  app.whenReady().then(createMainWindow);
  app.on('second-instance', () => { const w = flowApi.getLoadingWindow() || win; if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); } });
}
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => store.flush());                // everything pending is written before the app closes

/* ---------- IPC (renderer -> main). Every call is checked: sender must be one of our windows, arguments are validated ---------- */
const handle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => guard(e) ? fn(e, ...a) : Promise.reject(new Error('blocked')));
const on = (ch, fn) => ipcMain.on(ch, (e, ...a) => { if (guard(e)) fn(e, ...a); });

on('win:minimize', () => win && win.minimize());
on('win:close', () => app.quit());
handle('settings:get', () => { const { secrets, ...rest } = store.all(); return rest; });
handle('settings:set', (_, s) => { store.set(sanitizeSettings(s)); return true; });
handle('config:get', () => ({
  serverName: cfg.serverName, version: app.getVersion(), tagline: cfg.tagline, resolution: screenRes(), pc: pcInfo(),
  supported: [...new Set((cfg.settingTargets || []).map(t => t.setting))],
  changelog: cfg.changelog, changelogVersion: cfg.changelogVersion, announcement: cfg.announcement, discordInvite: cfg.discordInvite || null
}));
handle('packs:get', () => { const c = installer.cachedManifest(); return c && Array.isArray(c.packs) ? c.packs : []; });
handle('game:update', async () => { const { manifest, ...r } = await installer.sync({}); return r; });
handle('game:play', (_, nickname, opts) => flowApi.startConnect(nickname, opts));
handle('open:external', async (_, url) => openExternal(url));
handle('auth:check', () => checkSession());
handle('auth:logout', () => { clearSession(); return true; });
handle('auth:login', async () => {
  if (cfg.devLogin) {
    await new Promise(r => setTimeout(r, 1200));
    const user = { id: '0', username: 'Player', avatar: null };
    setSession(user, 'dev'); return { ok: true, user };
  }
  try {
    try { await fetch(cfg.backendUrl + '/health', { signal: AbortSignal.timeout(3000) }); }
    catch { return { ok: false, error: 'Cannot reach the login backend (is it running?)' }; }
    const state = crypto.randomBytes(16).toString('hex');
    if (!(await openExternal(`${cfg.backendUrl}/auth/start?state=${state}`))) return { ok: false, error: 'Login URL blocked' };
    for (let i = 0; i < 80; i++) {                       // wait up to ~2 minutes for Authorize
      await new Promise(r => setTimeout(r, 1500));
      let res;
      try { res = await (await fetch(`${cfg.backendUrl}/auth/poll?state=${state}`, { signal: AbortSignal.timeout(5000) })).json(); }
      catch { continue; }
      if (res.pending) continue;
      if (res.ok && res.user && res.user.token) { setSession(res.user, res.user.token); const { token, ...pub } = res.user; return { ok: true, user: pub }; }
      return { ok: false, error: res.error || 'Login failed' };
    }
    return { ok: false, error: 'Timed out, try again' };
  } catch (e) { return { ok: false, error: e.message }; }
});

module.exports = { store, installer, flow: flowApi, readOnlyInstall, listGameProcesses, applyGameSettings, getMainWindow: () => win, setSession, clearSession, checkSession, openExternal, guard, sanitizeSettings, refreshStatus, refreshDiscord, syncGame, gameDir };
