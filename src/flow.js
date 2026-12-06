// CONNECT flow: opens the standalone Project Samp Lanucher loading window, runs the REAL steps (files, preparation, game start,
// server connection), handles failure / timeout / cancel and cleans up processes it started.
const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path'), fs = require('fs');
const samp = require('./samp');
const profileMod = require('./profile');
const { inside } = require('./safe');

class FlowError extends Error { constructor(code, message, retryable = true) { super(message); this.code = code; this.retryable = retryable; } }
class Cancelled extends Error {}
const ROOT = path.join(__dirname, '..');

module.exports = function createFlow(d) {
  const { cfg, store, cp, gameDir, getMain, send, syncGame, applyGameSettings, listGameProcesses, killPid, fetchPlayerState, cachedManifest, logLaunch,
          guard, setStatus, linkAccount, startNoticePolling, checkSession, NAME_RE, sanitizePerf, sanitizePacks, onEnded, readOnlyInstall } = d;
  let lw = null, flow = null, seq = 0;

  const lsend = (ch, data) => { if (lw && !lw.isDestroyed()) lw.webContents.send(ch, data); };
  const STATE_STEP = { GAME_NOT_INSTALLED: 'files', CHECKING_FILES: 'files', REPAIRING_FILES: 'files', FILES_VERIFIED: 'files', PREPARING_GAME: 'prepare',
    GAME_STARTING: 'game', GAME_RUNNING: 'game', CONNECTION_INITIATED: 'server', CONNECTING_TO_SERVER: 'server', SERVER_CONNECTED: 'server',
    PLAYER_ENTERED_GAME: 'server', CONNECTION_FAILED: 'server' };
  const step = (id, status, detail, progress = null) => lsend('loading:state', { step: id, status, detail, progress, state: flow && flow.state });
  // every real state change: kept on the flow, written to launch.log, shown through the existing 4 steps
  function setState(f, state, detail, progress = null, status = 'active') {
    if (f.state !== state || !f.history.length) f.history.push(state); f.state = state; logLaunch(`state ${state}${detail ? ' - ' + detail : ''}`);
    step(STATE_STEP[state], status, detail, progress);
  }
  const sleep = async (f, ms) => { await new Promise(r => setTimeout(r, ms)); if (f.cancelled) throw new Cancelled(); };
  const showMain = () => { const m = getMain(); if (m && !m.isDestroyed()) { m.show(); m.restore(); m.focus(); } };

  /* ---------- the standalone window ---------- */
  function openLoadingWindow() {
    const full = cfg.loadingFullscreen !== false;                          // full screen on the monitor where the launcher is (config: loadingFullscreen)
    let area = { x: 0, y: 0, width: 1280, height: 720 };
    try { const m = getMain(); const d = m && !m.isDestroyed() ? screen.getDisplayMatching(m.getBounds()) : screen.getPrimaryDisplay(); area = d.bounds; } catch {}
    lw = new BrowserWindow({
      ...(full ? { x: area.x, y: area.y, width: area.width, height: area.height, fullscreen: true, resizable: true, maximizable: true, fullscreenable: true }
               : { width: 1280, height: 720, useContentSize: true, resizable: false, maximizable: false, fullscreenable: false, center: true }),
      frame: false, show: false, backgroundColor: '#000000', title: 'Project Samp Lanucher', icon: path.join(ROOT, 'ui', 'logo.png'),
      webPreferences: { preload: path.join(ROOT, 'preload-loading.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
        webSecurity: true, autoplayPolicy: 'no-user-gesture-required' }
    });
    lw.once('ready-to-show', () => { if (lw && !lw.isDestroyed()) lw.show(); });
    lw.loadFile(path.join(ROOT, 'ui', 'loading', 'loading.html'));
    lw.on('closed', () => { lw = null; if (flow && !flow.finished) endFlow(flow, { reason: 'closed', message: 'Connection cancelled.' }); });
    lw.webContents.on('render-process-gone', (_, det) => {
      logLaunch('loading window crashed: ' + det.reason);
      if (flow && !flow.finished) endFlow(flow, { reason: 'crash', error: true, message: 'The loading window crashed (' + det.reason + ').' });
    });
  }
  function closeLoading() { if (lw && !lw.isDestroyed()) { lw.removeAllListeners('closed'); lw.close(); } lw = null; }

  async function cleanup(f) {                // stop ONLY the process this attempt started (by PID). Never by name, never other GTA windows.
    if (!f.pid) return;
    killPid(f.pid); logLaunch('cleanup: stopped game process ' + f.pid + ' started by this attempt'); f.pid = null;
  }
  async function endFlow(f, info) {
    if (f.finished) return;
    f.finished = true; f.cancelled = true;
    await cleanup(f); closeLoading(); showMain();
    onEnded(info);
  }

  /* ---------- helpers ---------- */
  const within = (p, root) => { try { const r = path.resolve(root).toLowerCase(), q = path.resolve(p).toLowerCase(); return q === r || q.startsWith(r + path.sep); } catch { return false; } };
  async function gameProblem(f, t0) {        // FlowError = failure, otherwise the process info of OUR game
    const list = await listGameProcesses(f.profile.gameExe);
    const ours = list ? list.filter(p => !p.path || within(p.path, gameDir)) : null;
    if (ours && ours.length && !f.pid) { f.pid = ours[0].pid; logLaunch(`tracking game process ${f.pid} ${ours[0].path || ''}`); }
    if (list && list.length === 0 && Date.now() - t0 > 5000) {
      logLaunch('game process not found 5s after start');
      return new FlowError('GAME_EXITED', 'The game closed right after starting. Check launch.log for details.');
    }
    const title = ours && ours[0] ? ours[0].title : '';
    if (title && /exception|crash/i.test(title)) {
      logLaunch('crash window detected: ' + title);
      return new FlowError('GAME_CRASHED', 'The game crashed while loading (' + title + ').');
    }
    return { title, running: !!(ours && ours.length), known: list !== null };
  }

  /* ---------- the real steps ---------- */
  async function stepFiles(f) {
    setState(f, 'CHECKING_FILES', 'Verifying game files…', 0);
    let text = 'Verifying game files…';
    f.inFiles = true;
    f.onEvent = (ch, data) => {
      if (ch === 'status') { text = String(data).replace(/\.\.\.$/, '…'); step('files', 'active', text, null); }
      if (ch === 'progress') step('files', 'active', text + (data.speed ? '  ' + (data.speed / 1048576).toFixed(1) + ' MB/s' : ''), data.percent);
    };
    f.onInstallState = (s, d2) => { if (STATE_STEP[s] === 'files') setState(f, s, d2, null); };
    let r; try { r = await syncGame({}); } finally { f.onEvent = null; f.inFiles = false; }
    if (f.cancelled) throw new Cancelled();
    if (!r || !r.ok) throw new FlowError('FILES_FAILED', (r && r.error) || 'Could not verify the game files.');

    // The profile says which files THIS game needs and how it starts. It is not hard-coded (a custom build may not use samp.exe at all).
    const m = r.manifest || (cachedManifest && cachedManifest());
    const res = profileMod.resolve(cfg.gameProfile, m && m.gameProfile);
    if (!res.profile || res.errors.length) throw new FlowError('BAD_PROFILE', 'The game profile is invalid: ' + res.errors.join('; ') + '. Fix gameProfile in config.js (run tools/inspect-game.js to see your real files).', false);
    f.profile = res.profile; f.profileSource = res.source;
    const missing = f.profile.required.filter(rel => !fs.existsSync(path.join(gameDir, rel)));
    if (missing.length) {
      const gta = missing.some(x => x.toLowerCase() === f.profile.gameExe.toLowerCase());
      throw new FlowError(gta ? 'MISSING_GTA' : 'MISSING_SAMP',
        `Required game files are missing: ${missing.join(', ')}. The list comes from the ${f.profileSource} game profile. If your custom build uses other files, run tools/inspect-game.js on the game folder and update gameProfile.`, false);
    }
    logLaunch(`game profile (${f.profileSource}): exe=${f.profile.gameExe} launch=${f.profile.launch.exe} required=${f.profile.required.join(',')}`);
    setState(f, 'FILES_VERIFIED', r.firstInstall ? 'Game installed and verified' : (r.downloaded ? `Repaired ${r.missing + r.corrupt} file(s)` : 'Game files verified'), 100, 'done');
  }

  async function stepPrepare(f) {
    setState(f, 'PREPARING_GAME', 'Applying your game settings…');
    if (!cfg.safeLaunch) applyGameSettings(store.get('perf') || {});
    try {                                     // version sanity check (SA-MP 0.3.7 needs GTA SA 1.0 US)
      const size = fs.statSync(path.join(gameDir, f.profile.gameExe)).size;
      if (cfg.expectedGtaExeSize && size !== cfg.expectedGtaExeSize) {
        logLaunch(`${f.profile.gameExe} size ${size} differs from expected ${cfg.expectedGtaExeSize}`);
        if (cfg.strictVersionCheck) throw new FlowError('BAD_VERSION', `${f.profile.gameExe} is not the supported version (size ${size}).`, false);
      }
    } catch (e) { if (e instanceof FlowError) throw e; }
    step('prepare', 'active', `Contacting ${cfg.serverIp}:${cfg.serverPort}…`);
    let info = null;
    for (let i = 0; i < 3 && !info; i++) { info = await samp.queryInfo(cfg.serverIp, cfg.serverPort); if (f.cancelled) throw new Cancelled(); }
    if (!info) throw new FlowError('SERVER_OFFLINE', `The server is offline or not answering queries (${cfg.serverIp}:${cfg.serverPort}).`);
    f.info = info;
    const running = await listGameProcesses(f.profile.gameExe);
    if (running && running.length) throw new FlowError('GAME_RUNNING', `${f.profile.gameExe} is already running${running[0].path ? ' (' + running[0].path + ')' : ''}. Close it, then press Retry.`);
    await linkAccount(f.nickname); startNoticePolling();
    const base = cfg.gamemodeEvents ? await fetchPlayerState(f.nickname) : null; f.baseAt = (base && base.at) || 0;   // events at or before this belong to an older session
    step('prepare', 'done', `Server online · ${info.players}/${info.max} players · ${info.ping} ms`, 100);
  }

  async function stepGame(f) {
    const exe = path.join(gameDir, f.profile.launch.exe);
    if (!inside(gameDir, f.profile.launch.exe)) throw new FlowError('LAUNCH_FAILED', 'The launch executable is outside the game folder.', false);
    const args = profileMod.buildArgs(f.profile, { name: f.nickname, ip: cfg.serverIp, port: cfg.serverPort });
    logLaunch(`start ${exe} ${args.join(' ')}`);
    setState(f, 'GAME_STARTING', 'Starting the game…');
    let child;
    try { child = cp.spawn(exe, args, { cwd: gameDir, detached: true, stdio: 'ignore' }); }
    catch (e) { throw new FlowError('LAUNCH_FAILED', 'Could not start ' + f.profile.launch.exe + ': ' + e.message); }
    f.spawned = true; f.launcherPid = child.pid || null;
    child.on('error', e => { f.spawnError = e.message; logLaunch('spawn error: ' + e.message); });
    child.on('exit', code => logLaunch(f.profile.launch.exe + ' exited with code ' + code));
    if (child.unref) child.unref();
    setStatus('Playing on the server');
    const t0 = f.gameStart = Date.now();
    for (;;) {
      await sleep(f, 1000);
      if (f.spawnError) throw new FlowError('LAUNCH_FAILED', 'Could not start ' + f.profile.launch.exe + ': ' + f.spawnError);
      const g = await gameProblem(f, t0);
      if (g instanceof FlowError) throw g;
      const secs = Math.floor((Date.now() - t0) / 1000);
      if (g.running && g.title) break;                                   // a real process of ours WITH a window
      if (secs > (cfg.gameWindowTimeoutSec || 90)) throw new FlowError('TIMEOUT', `The game window did not appear within ${cfg.gameWindowTimeoutSec || 90} seconds.`);
      step('game', 'active', `Waiting for the game window… ${secs}s`);
    }
    setState(f, 'GAME_RUNNING', `Game window detected (process ${f.pid})`, null, 'done');
  }

  async function stepServer(f) {
    const t1 = Date.now(), limit = cfg.connectTimeoutMs || 60000, noList = cfg.noListFallbackMs || 15000, entryLimit = cfg.enteredTimeoutMs || 120000;
    const events = !!cfg.gamemodeEvents;                                  // server-side callbacks (OnPlayerConnect / login) reach us through the backend
    setState(f, 'CONNECTION_INITIATED', `The game was started with the connection to ${cfg.serverIp}:${cfg.serverPort}`);
    let seenList = false, attempts = 0, tConnected = 0;
    for (;;) {
      await sleep(f, 1500);
      const g = await gameProblem(f, f.gameStart);
      if (g instanceof FlowError) throw g;
      attempts++;
      const [names, info, ps0] = await Promise.all([samp.queryPlayers(cfg.serverIp, cfg.serverPort), samp.queryInfo(cfg.serverIp, cfg.serverPort), events ? fetchPlayerState(f.nickname) : null]);
      const ps = ps0 && ps0.at && ps0.at > (f.baseAt || 0) ? ps0 : null;       // only evidence newer than the start of this attempt
      if (names) seenList = true;
      if (ps && ps.state === 'left') throw new FlowError('DISCONNECTED', 'The server reports that you left before entering the game.');
      // With gamemode events the SERVER itself is the only accepted evidence. The UDP player list is used only when no gamemode callback exists (weaker evidence, and logged as such).
      const connected = events ? !!(ps && (ps.state === 'connect' || ps.state === 'enter')) : !!(names && names.includes(f.nickname.toLowerCase()));
      const entered = !!(ps && ps.state === 'enter');
      const head = info ? `Server online · ${info.players}/${info.max} · ${info.ping} ms` : 'Server is not answering queries';
      if (connected && !f.connected) { f.connected = true; f.evidence = events ? 'server event' : 'player list, weaker evidence'; tConnected = Date.now(); setState(f, 'SERVER_CONNECTED', `${f.nickname} is connected (${f.evidence})`); }
      if (!f.connected) {
        if (attempts === 1) setState(f, 'CONNECTING_TO_SERVER', head);
        step('server', 'active', `${head} · ${seenList || events ? 'waiting for ' + f.nickname + ' to join…' : 'player list unavailable'}  (check ${attempts})`);
        if (!seenList && !events && Date.now() - t1 > noList) { f.confirmed = false; break; }        // cannot verify: honest "GAME STARTED"
        if (Date.now() - t1 > limit) throw new FlowError('TIMEOUT', `The server did not list ${f.nickname} within ${Math.round(limit / 1000)} seconds.`);
        continue;
      }
      if (!events) { f.confirmed = true; break; }                          // no gamemode callback configured: connected, but entry cannot be verified
      if (entered) { f.entered = true; f.confirmed = true; setState(f, 'PLAYER_ENTERED_GAME', `${f.nickname} entered the game`, 100, 'done'); break; }
      step('server', 'active', `${head} · connected, waiting for you to enter the game…`);
      if (Date.now() - tConnected > entryLimit) throw new FlowError('TIMEOUT', `You connected, but did not enter the game within ${Math.round(entryLimit / 1000)} seconds.`);
    }
    step('server', 'done', f.entered ? 'You are in the game' : f.confirmed ? 'You are on the server' : 'Game started. The server hides its player list, so the connection could not be verified.', 100);
  }

  async function run(f) {
    f.cancelled = false; f.spawnError = null; f.startedAt = Date.now(); f.history = f.history || [];
    lsend('loading:reset', { startedAt: f.startedAt });
    try {
      await stepFiles(f); await stepPrepare(f); await stepGame(f); await stepServer(f);
      f.finished = true;
      lsend('loading:success', { confirmed: !!f.confirmed, nickname: f.nickname });
      logLaunch(f.entered ? 'player entered the game' : f.confirmed ? 'player connected (entry not verifiable without gamemode events)' : 'connection not verified');
      setTimeout(() => { closeLoading(); const m = getMain(); if (m && !m.isDestroyed()) m.minimize(); watchExit(f); }, cfg.successHoldMs ?? 2200);
    } catch (e) {
      if (e instanceof Cancelled || f.finished) return;
      const err = e instanceof FlowError ? e : new FlowError('INTERNAL', e && e.message || 'Unexpected error');
      logLaunch(`flow error ${err.code}: ${err.message}`);
      if (f.profile) f.state = 'CONNECTION_FAILED'; f.history.push('CONNECTION_FAILED');
      await cleanup(f);
      lsend('loading:error', { code: err.code, message: err.message, retryable: err.retryable });
    }
  }

  async function watchExit(f) {
    const t0 = Date.now();
    for (;;) {
      await new Promise(r => setTimeout(r, cfg.exitPollMs || 3000));
      const list = await listGameProcesses(f.profile.gameExe);
      if (list && !list.some(p => !p.path || within(p.path, gameDir))) {
        const early = Date.now() - t0 < 60000;
        logLaunch('game closed');
        showMain();
        onEnded({ reason: 'game-exited', error: early, message: early ? 'The game closed unexpectedly. See launch.log.' : '' });
        return;
      }
    }
  }

  /* ---------- API used by the main process ---------- */
  async function startConnect(nickname, opts) {
    if (flow && !flow.finished) return { ok: false, error: 'A connection is already in progress.' };
    if (typeof nickname !== 'string' || !NAME_RE.test(nickname) || nickname.length > 20) return { ok: false, error: 'Name must be Firstname_Lastname (letters only)' };
    if (!samp.validIp(cfg.serverIp) || !samp.validPort(cfg.serverPort)) return { ok: false, error: 'The server IP/port in config.js is invalid.' };
    const s = await checkSession();
    if (!s.ok) return { ok: false, sessionExpired: !s.offline, error: s.offline ? 'Cannot reach the login backend. Check your connection and try again.' : 'Your Discord session expired. Please log in again.' };
    const o = opts && typeof opts === 'object' ? opts : {};
    store.set({ nickname, perf: sanitizePerf(o), packs: sanitizePacks(o.packs) });
    flow = { id: ++seq, nickname, cancelled: false, finished: false, spawned: false, confirmed: false, connected: false, entered: false, state: 'CHECKING_FILES', history: [] };
    const m = getMain(); if (m && !m.isDestroyed()) m.hide();
    openLoadingWindow();
    const f = flow;
    new Promise(res => { f.markReady = res; setTimeout(res, 8000); }).then(() => { if (!f.finished) run(f); });   // start when the page is ready (events before that would be lost)
    return { ok: true };
  }

  /* ---------- loading window IPC (each call must come from OUR loading window) ---------- */
  const fromLoading = e => lw && !lw.isDestroyed() && e.sender === lw.webContents && guard(e);
  const playlist = () => {
    try {
      const dir = path.join(ROOT, 'assets', 'loading', 'music');
      const j = JSON.parse(fs.readFileSync(path.join(dir, 'playlist.json'), 'utf8'));
      return (j.tracks || []).map(t => ({ file: path.basename(String(t.file || '')), title: String(t.title || '').slice(0, 80), artist: String(t.artist || '').slice(0, 80) }))
        .filter(t => t.file && fs.existsSync(path.join(dir, t.file)))
        .map(t => ({ title: t.title || t.file.replace(/\.[^.]+$/, ''), artist: t.artist, url: '../../assets/loading/music/' + encodeURIComponent(t.file) }));
    } catch { return []; }
  };
  const videoUrl = () => {                    // optional trailer video (assets/loading/<file>); null = keep the artwork only
    if (cfg.loadingVideo === false) return null;
    const file = path.basename(String(cfg.loadingVideoFile || 'launcher-trailer.mp4'));
    return fs.existsSync(path.join(ROOT, 'assets', 'loading', file)) ? '../../assets/loading/' + encodeURIComponent(file) : null;
  };
  ipcMain.handle('loading:init', e => {
    if (!fromLoading(e) || !flow) return null;
    if (flow.markReady) { const r = flow.markReady; flow.markReady = null; setTimeout(r, 50); }
    const u = store.get('user') || {};
    return { nickname: flow.nickname, discord: { id: u.id || null, username: u.username || null, avatar: u.avatar || null },
      server: { name: cfg.serverName, ip: cfg.serverIp, port: cfg.serverPort }, content: cfg.loadingContent || {},
      music: { prefs: store.get('music') || { volume: 0.5, enabled: true, track: 0, time: 0 }, tracks: playlist() }, startedAt: flow.startedAt, video: videoUrl() };
  });
  ipcMain.handle('loading:retry', e => { if (fromLoading(e) && flow && !flow.finished) { run(flow); return true; } return false; });
  ipcMain.handle('loading:cancel', e => { if (fromLoading(e) && flow && !flow.finished) { endFlow(flow, { reason: 'cancelled', message: 'Connection cancelled.' }); return true; } return false; });
  ipcMain.on('loading:minimize', e => { if (fromLoading(e)) lw.minimize(); });
  ipcMain.handle('music:set', (e, p) => {
    if (!fromLoading(e) || !p || typeof p !== 'object') return false;
    const prev = store.get('music') || { volume: 0.5, enabled: true, track: 0, time: 0 }, next = { ...prev };
    if (Number.isFinite(p.volume)) next.volume = Math.min(1, Math.max(0, p.volume));
    if (typeof p.enabled === 'boolean') next.enabled = p.enabled;
    if (Number.isInteger(p.track) && p.track >= 0 && p.track < 500) next.track = p.track;
    if (Number.isFinite(p.time) && p.time >= 0 && p.time < 36000) next.time = p.time;
    store.set({ music: next }); return true;
  });

  return {
    startConnect,
    onMainEvent: (ch, data) => { if (flow && flow.onEvent) flow.onEvent(ch, data); },
    onInstallState: (s, d2) => { if (flow && flow.onInstallState && flow.inFiles) flow.onInstallState(s, d2); },
    getState: () => flow && flow.state,
    getLoadingWindow: () => lw,
    getFlow: () => flow
  };
};
