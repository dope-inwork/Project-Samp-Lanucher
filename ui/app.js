const $ = id => document.getElementById(id);
const views = ['verify', 'login', 'dash'];
const show = v => { views.forEach(x => $('v-' + x).hidden = x !== v); syncTag(v); };
const fmtSpeed = b => (b / 1048576).toFixed(1) + ' MB/s · ' + ((b * 8) / 1e6).toFixed(0) + ' Mbps';
const PERF = [
  { k: 'vsync', t: 'VSync', d: 'Caps FPS to your monitor. Fixes tearing.' },
  { k: 'noShadows', t: 'Disable Shadows', d: 'No ped or vehicle shadows. Increases FPS.' },
  { k: 'noPost', t: 'Disable Post Effects', d: 'No grain, heat haze or colour grading.' }
];
const NAME_RE = /^[A-Z][a-z]+_[A-Z][a-z]+$/;
function fmtName(raw) {   // only letters and ONE underscore, each part capitalised: john smith -> John_Smith
  let v = String(raw || '').replace(/[\s-]+/g, '_').replace(/[^A-Za-z_]/g, '').replace(/_+/g, '_').replace(/^_/, '');
  v = v.split('_').slice(0, 2).map(p => p ? p[0].toUpperCase() + p.slice(1).toLowerCase() : p).join('_');
  return v.slice(0, 20);
}
const LABELS = { vsync: 'VSync', noShadows: 'Disable Shadows', noPost: 'Disable Post Effects', draw: 'Draw Distance', mem: 'Streaming Memory' };
let cfg, S = {}, perf = { draw: 'normal', mem: 'auto' }, packs = {}, packList = [];

$('min').onclick = () => api.minimize();
$('close').onclick = () => api.close();
const save = patch => { S = { ...S, ...patch }; try { return api.setSettings(patch); } catch (e) { console.error(e); } };

/* ---- events from main ---- */
api.on('status', t => $('status').textContent = t);
api.on('progress', p => {
  $('fill').style.width = p.percent.toFixed(1) + '%';
  $('pct').textContent = Math.floor(p.percent) + '%';
  $('speed').textContent = p.speed ? fmtSpeed(p.speed) : '';
});
const fmtUp = s => s == null ? '–' : s >= 86400 ? Math.floor(s / 86400) + 'd ' + Math.floor(s % 86400 / 3600) + 'h' : s >= 3600 ? Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm' : Math.floor(s / 60) + 'm';
api.on('players', r => {
  const on = !!r.online, v = on ? r : (r.last || {});                 // offline: show the last known numbers, dimmed, with their time
  $('sOnline').textContent = v.players ?? '–'; $('sMax').textContent = v.max ?? '–';
  $('sPing').textContent = on && r.ping != null ? r.ping + 'ms' : '–';
  $('sPing').className = !on || r.ping == null ? '' : r.ping < 80 ? 'good' : r.ping < 150 ? 'mid' : 'bad';
  $('sUp').textContent = on ? fmtUp(r.uptimeSec) : '–';
  $('sUp').title = !on ? '' : r.uptimeSource === 'gamemode' ? 'Real server uptime (gamemode heartbeat)' : r.uptimeSource === 'monitor' ? 'Online since our monitor started watching the server' : 'Uptime needs the backend monitor (SA-MP queries do not include it)';
  document.querySelector('.stats').classList.toggle('stale', !on);
});
api.on('discord', d => {
  const has = d && d.available && d.members != null;
  $('sMem').textContent = has ? d.members.toLocaleString() : '–';
});

function syncTag(v) {   // Discord tag: first page only, and only when a Discord account is linked
  const t = $('dtag'); if (!t) return;
  const u = S && S.user; t.hidden = !(v === 'verify' && u);
  if (u) { $('dtName').textContent = u.username; avatar($('dtAv'), u); }
}

function resetConnect() { $('connect').disabled = false; $('connect').innerHTML = '&#9654; CONNECT'; }

/* ---- kicked / banned / warned by the server ---- */
const KICK_UI = {
  kick: { t: 'KICKED', s: 'An admin removed you from the server', re: true },
  ban: { t: 'BANNED', s: 'You have been banned from the server', re: false, x: 'DURATION' },
  warn: { t: 'WARNING', s: 'An admin issued you a warning', re: false, x: 'WARNINGS' }
};
api.on('kick', n => {
  const u = KICK_UI[n.type]; if (!u) return;
  $('kickBox').dataset.type = n.type;
  $('kTitle').textContent = u.t; $('kSub').textContent = u.s;
  $('kReason').textContent = n.reason || '-'; $('kBy').textContent = n.by || '-';
  $('kExtraL').hidden = $('kExtra').hidden = !(u.x && n.extra);
  $('kExtraL').textContent = u.x || ''; $('kExtra').textContent = n.extra || '';
  $('kReconnect').hidden = !u.re;
  $('connect').disabled = false; $('connect').innerHTML = '&#9654; CONNECT';
  $('kick').hidden = false;
});
$('kClose').onclick = () => $('kick').hidden = true;
$('kReconnect').onclick = () => { $('kick').hidden = true; $('connect').click(); };

/* ---- startup: verify -> login -> dashboard ---- */
async function boot() {
  $('retry').hidden = true; show('verify');
  cfg = await api.getConfig(); S = await api.getSettings(); syncTag('verify');
  perf = { ...perf, ...(S.perf || {}) }; delete perf.packs;
  packs = { ...(S.packs || {}) };
  { const fixed = fmtName(S.nickname || ''); const good = NAME_RE.test(fixed) ? fixed : ''; if (good !== (S.nickname || '')) save({ nickname: good }); }
  renderPerf();
  $('ver').textContent = 'v' + cfg.version;
  applyQuality(S.quality || 'auto');
  const r = await api.update();
  if (!r || !r.ok) { $('retry').hidden = false; return; }
  packList = await api.getPacks(); renderPerf();
  if (S.user) {                                                       // is the saved Discord session still valid?
    const c = await api.checkSession();
    if (!c.ok && !c.offline) { delete S.user; show('login'); return; }
    enterDash();
    if (c.offline) { $('connMsg').className = 'note'; $('connMsg').textContent = 'Login backend unreachable: you can browse, but CONNECT needs it.'; }
  } else show('login');
}
async function start() {
  try { await boot(); }
  catch (e) { $('status').textContent = 'Error: ' + (e && e.message || e); $('retry').hidden = false; }
}
$('retry').onclick = start;

/* ---- login ---- */
$('loginBtn').onclick = async () => {
  const b = $('loginBtn');
  b.classList.add('busy'); b.textContent = 'Connecting…'; $('loginMsg').textContent = '';
  const r = await api.login();
  b.classList.remove('busy'); b.textContent = 'Login with Discord';
  if (r.ok) { S.user = r.user; enterDash(); } else $('loginMsg').textContent = 'Login failed: ' + (r.error || 'try again');
};

/* ---- dashboard ---- */
function avatar(el, u) {
  el.textContent = ''; el.style.backgroundImage = '';
  if (u.avatar) el.style.backgroundImage = `url(${u.avatar})`; else el.textContent = (u.username || '?')[0].toUpperCase();
}
function enterDash() {
  show('dash');
  $('chip').hidden = false; $('chipName').textContent = S.user.username; avatar($('chipAv'), S.user);
  $('tagline').textContent = cfg.tagline;
  $('clVer').textContent = cfg.changelogVersion;
  if (cfg.announcement && S.seenAnn !== cfg.announcement.id) openAnn();
}
function openAnn() {
  const a = cfg.announcement;
  $('annTag').textContent = a.tag; $('annDate').textContent = a.date;
  $('annTitle').textContent = a.title; $('annText').textContent = a.text;
  $('annList').innerHTML = '';
  cfg.changelog.forEach(t => { const li = document.createElement('li'); li.textContent = t; $('annList').append(li); });
  $('ann').hidden = false;
}
const closeAnn = () => { $('ann').hidden = true; save({ seenAnn: cfg.announcement.id }); };
$('annOk').onclick = closeAnn; $('annX').onclick = closeAnn;
$('logBtn').onclick = openAnn;

$('connect').onclick = async () => {
  const nick = S.nickname || '';
  if (!NAME_RE.test(nick)) { $('connMsg').className = 'err'; $('connMsg').textContent = 'Set a valid player name (Firstname_Lastname) in Settings first'; return openSettings(); }
  $('connMsg').className = 'note'; $('connMsg').textContent = ''; $('connect').disabled = true; $('connect').textContent = 'STARTING…';
  const r = await api.play(nick, { ...perf, packs });        // the main process opens the separate loading window
  if (!r.ok) {
    resetConnect(); $('connMsg').className = 'err'; $('connMsg').textContent = r.error;
    if (r.sessionExpired) { delete S.user; $('chip').hidden = true; show('login'); }
  }
};
api.on('flow:ended', d => {                                  // loading window closed / game exited / cancelled
  resetConnect();
  if (d && d.message) { $('connMsg').className = d.error ? 'err' : 'note'; $('connMsg').textContent = d.message; }
});

/* ---- settings ---- */
function openSettings() {
  avatar($('mAv'), S.user); $('mName').textContent = S.user.username;
  $('nick').value = S.nickname || ''; $('srvName').textContent = cfg.serverName; $('gPath').textContent = 'Managed by the launcher'; $('gRes').textContent = cfg.resolution.w + ' × ' + cfg.resolution.h + ' (auto)';
  $('settings').hidden = false;
}
$('chip').onclick = openSettings;
$('sClose').onclick = () => $('settings').hidden = true;
$('settings').onclick = e => { if (e.target.id === 'settings') $('settings').hidden = true; };
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('[data-pane]').forEach(p => p.hidden = p.dataset.pane !== b.dataset.tab);
});
$('nick').oninput = () => {
  const f = fmtName($('nick').value);
  if (f !== $('nick').value) $('nick').value = f;
  if (NAME_RE.test(f)) { save({ nickname: f }); $('nick').classList.remove('bad'); $('nickHint').classList.remove('bad'); }
};
$('nick').onblur = () => {
  const bad = $('nick').value !== '' && !NAME_RE.test($('nick').value);
  $('nick').classList.toggle('bad', bad); $('nickHint').classList.toggle('bad', bad);
};
$('logout').onclick = async () => { await api.logout(); delete S.user; $('settings').hidden = true; $('chip').hidden = true; show('login'); };

function applyQuality(q) {
  const lite = q === 'lite' || (q === 'auto' && !cfg.pc.strong);
  document.body.classList.toggle('lite', lite);
  document.querySelectorAll('#qSeg button').forEach(b => b.classList.toggle('on', b.dataset.q === q));
}
document.querySelectorAll('#qSeg button').forEach(b => b.onclick = () => { save({ quality: b.dataset.q }); applyQuality(b.dataset.q); });

function row(p, store, persist) {
  if (store[p.k] === undefined) store[p.k] = !!p.def;
  const d = document.createElement('div');
  d.className = 'tog' + (store[p.k] ? ' on' : '');
  d.innerHTML = '<div><b></b><small></small></div><button class="sw" type="button"></button>';
  const b = d.querySelector('b'); b.textContent = p.t;
  if (p.badge) { const s = document.createElement('span'); s.className = 'badge ' + (p.tone || ''); s.textContent = p.badge; b.append(' ', s); }
  if (p.needsMod) { const s = document.createElement('span'); s.className = 'badge dim'; s.textContent = 'Needs mod'; b.append(' ', s); }
  d.querySelector('small').textContent = p.d;
  const sw = d.querySelector('.sw'); sw.setAttribute('aria-label', p.t);
  sw.onclick = () => { store[p.k] = !store[p.k]; d.classList.toggle('on', store[p.k]); persist(); };
  return d;
}
const packDef = p => p.default !== undefined ? p.default : ((p.heavy ?? !!p.badge) ? cfg.pc.strong : true);
const toRow = p => ({ k: p.key, t: p.title, d: p.desc, badge: p.badge, tone: p.tone, def: packDef(p) });
function renderPerf() {
  $('toggles').innerHTML = ''; $('packs').innerHTML = ''; $('perfPacks').innerHTML = '';
  const sup = cfg.supported || [];
  PERF.forEach(p => $('toggles').append(row({ ...p, needsMod: !sup.includes(p.k) }, perf, () => save({ perf }))));
  const gfx = packList.filter(p => p.section !== 'performance'), prf = packList.filter(p => p.section === 'performance');
  gfx.forEach(p => $('packs').append(row(toRow(p), packs, () => save({ packs }))));
  prf.forEach(p => $('perfPacks').append(row(toRow(p), packs, () => save({ packs }))));
  $('packsWrap').hidden = !gfx.length; $('perfPacksWrap').hidden = !prf.length;
  $('pcInfo').textContent = `Your PC: ${cfg.pc.ramGB} GB RAM, ${cfg.pc.cores} cores. ` + (cfg.pc.strong
    ? 'Demanding content is ON by default.' : 'Demanding content is OFF by default to keep the game smooth (you can turn it on).');
  document.querySelectorAll('.seg[data-key]').forEach(seg => {
    const sync = () => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === String(perf[seg.dataset.key])));
    seg.querySelectorAll('button').forEach(b => b.onclick = () => { perf[seg.dataset.key] = b.dataset.v; sync(); save({ perf }); });
    sync();
  });
}

start();
