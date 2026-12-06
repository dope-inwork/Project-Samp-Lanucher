// Project Samp Lanucher backend: Discord login (OAuth2) + moderation bot (status, ban/warn/kick logs, kick notices for the launcher).
// Setup: npm --prefix backend install   then   npm run backend      (Node 18+)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), dgram = require('dgram');

try { // tiny .env loader
  for (const l of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}
const E = process.env, PORT = E.PORT || 3000, SERVER_NAME = E.SERVER_NAME || 'Project Samp Lanucher';
const REDIRECT = E.REDIRECT_URI || `http://localhost:${PORT}/callback`;
if (!E.DISCORD_CLIENT_ID || !E.DISCORD_CLIENT_SECRET) { console.error('Missing DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET in backend/.env'); process.exit(1); }

/* ---------- small persistent store: links (in-game name -> Discord), notices (kick/ban/warn waiting for the launcher) ---------- */
const DB = path.join(__dirname, 'data.json');
let db = { secret: crypto.randomBytes(32).toString('hex'), links: {}, notices: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB, 'utf8')) }; } catch {}
const saveDb = () => { try { fs.writeFileSync(DB, JSON.stringify(db)); } catch {} };
saveDb();
const TOKEN_TTL = 30 * 864e5;                       // sessions last 30 days, renewed when less than 7 days are left
const sign = (id, exp) => crypto.createHmac('sha256', db.secret).update(id + '.' + exp).digest('hex');
const issueToken = id => { const exp = Date.now() + TOKEN_TTL; return exp + '.' + sign(String(id), exp); };
const same = (a, b) => { const A = Buffer.from(String(a)), B = Buffer.from(String(b)); return A.length === B.length && crypto.timingSafeEqual(A, B); };
function checkToken(id, token) {
  const [exp, mac] = String(token || '').split('.'), e = Number(exp);
  if (!e || e < Date.now() || !mac || !/^\d{5,25}$/.test(String(id))) return { ok: false };
  return { ok: same(mac, sign(String(id), e)), exp: e };
}
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

const pending = new Map(); // oauth state -> { at, result }
setInterval(() => { for (const [k, v] of pending) if (Date.now() - v.at > 5 * 60e3) pending.delete(k); }, 60e3);

/* ---------- Discord bot (optional: needs BOT_TOKEN and discord.js) ---------- */
let D = null, embeds = null, client = null;
try { D = require('discord.js'); embeds = require('./embeds'); } catch { console.warn('discord.js not installed: run  npm --prefix backend install  (bot features disabled)'); }

function querySamp() { // same UDP query the launcher uses
  return new Promise(resolve => {
    if (!E.SAMP_IP) return resolve(null);
    const sock = dgram.createSocket('udp4'), ip = E.SAMP_IP.split('.').map(Number), p = Number(E.SAMP_PORT || 7777);
    const pkt = Buffer.from([0x53, 0x41, 0x4d, 0x50, ...ip, p & 0xff, p >> 8, 0x69]), t0 = Date.now();
    const timer = setTimeout(() => { sock.close(); resolve(null); }, 2000);
    sock.on('message', msg => { clearTimeout(timer); sock.close(); resolve({ players: msg.readUInt16LE(12), max: msg.readUInt16LE(14), ping: Date.now() - t0 }); });
    sock.on('error', () => { clearTimeout(timer); resolve(null); });
    sock.send(pkt, p, E.SAMP_IP);
  });
}
async function updatePresence() {
  if (!client || !client.user) return;
  const q = await querySamp();
  const name = q ? `Players : ${q.players}/${q.max} | Ping: ${q.ping}ms` : 'Server offline';
  const act = E.STREAM_URL ? { name, type: D.ActivityType.Streaming, url: E.STREAM_URL } : { name, type: D.ActivityType.Watching };
  client.user.setPresence({ activities: [act], status: 'online' });
}
if (D && E.BOT_TOKEN) {
  client = new D.Client({ intents: [D.GatewayIntentBits.Guilds] });
  client.once('ready', () => { console.log('Bot online as ' + client.user.tag); updatePresence(); setInterval(updatePresence, 20000); });
  client.login(E.BOT_TOKEN).catch(e => { console.error('Bot login failed: ' + e.message); client = null; });
}

/* ---------- server monitor (uptime) ---------- */
// SA-MP queries do NOT contain uptime. Two honest sources: (1) the gamemode heartbeat (real server uptime), (2) this monitor
// (how long the server has been continuously answering queries since THIS backend started watching it).
const mon = { onlineSince: null, lastOk: null, checkedAt: null, fails: 0, last: null, hb: null };
async function monitorTick() {
  const q = await querySamp();
  mon.checkedAt = Date.now();
  if (q) { mon.fails = 0; mon.last = q; mon.lastOk = Date.now(); if (!mon.onlineSince) mon.onlineSince = Date.now(); }
  else if (++mon.fails >= 2) { mon.onlineSince = null; mon.last = null; }
}
if (E.SAMP_IP) { monitorTick(); setInterval(monitorTick, Number(E.MONITOR_MS) || 30000); }

let dcache = { at: 0, data: null };
async function discordInfo() {                       // server-side only: the bot token never leaves this process
  if (!E.BOT_TOKEN || !E.GUILD_ID) return { available: false };
  if (dcache.data && Date.now() - dcache.at < 60000) return dcache.data;
  try {
    const g = await discord(`/guilds/${E.GUILD_ID}?with_counts=true`, { headers: { Authorization: 'Bot ' + E.BOT_TOKEN } });
    dcache = { at: Date.now(), data: { available: true, name: g.name,
      iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
      members: g.approximate_member_count ?? null, online: g.approximate_presence_count ?? null, invite: E.DISCORD_INVITE || null, updatedAt: Date.now() } };
    return dcache.data;
  } catch { return dcache.data ? { ...dcache.data, stale: true } : { available: false, error: 'unavailable' }; }
}

async function postModEvent(ev, link) {
  if (!client || !client.isReady() || !E.MOD_LOG_CHANNEL_ID) return;
  try {
    const user = link ? await client.users.fetch(link.id).catch(() => null) : null;
    const ch = await client.channels.fetch(E.MOD_LOG_CHANNEL_ID);
    await ch.send(embeds.buildModMessage(ev, link, user, SERVER_NAME));
  } catch (e) { console.error('Mod log failed: ' + e.message); }
}

/* ---------- http ---------- */
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const page = (res, msg) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<body style="font-family:sans-serif;background:#0b0b0d;color:#eee;display:grid;place-content:center;height:100vh;text-align:center"><h2>${msg}</h2><p>You can close this tab and go back to the launcher.</p></body>`);
};
const readBody = (req, max = 10000) => new Promise((resolve, reject) => {
  let b = ''; req.on('data', d => { b += d; if (b.length > max) { reject(new Error('too big')); req.destroy(); } });
  req.on('end', () => resolve(b)); req.on('error', reject);
});
async function discord(p, opts) {
  const r = await fetch('https://discord.com/api/v10' + p, opts);
  if (!r.ok) { const e = new Error('Discord ' + r.status); e.status = r.status; throw e; }
  return r.json();
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const state = u.searchParams.get('state') || '';
  const okState = /^[a-f0-9]{32}$/.test(state);
  try {
    if (u.pathname === '/health') return json(res, 200, { ok: true });

    /* --- login --- */
    if (u.pathname === '/auth/start') {
      if (!okState) return json(res, 400, { error: 'bad state' });
      pending.set(state, { at: Date.now() });
      const q = new URLSearchParams({ client_id: E.DISCORD_CLIENT_ID, redirect_uri: REDIRECT, response_type: 'code', scope: 'identify', state });
      res.writeHead(302, { Location: 'https://discord.com/oauth2/authorize?' + q }); return res.end();
    }
    if (u.pathname === '/callback') {
      const entry = pending.get(state), code = u.searchParams.get('code');
      if (!okState || !entry) return page(res, 'Login session expired');
      if (!code) { entry.result = { ok: false, error: 'Authorization cancelled' }; return page(res, 'Login cancelled'); }
      try {
        const tok = await discord('/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: E.DISCORD_CLIENT_ID, client_secret: E.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: REDIRECT }) });
        const me = await discord('/users/@me', { headers: { Authorization: 'Bearer ' + tok.access_token } });
        if (E.GUILD_ID && E.BOT_TOKEN) {
          try {
            const mem = await discord(`/guilds/${E.GUILD_ID}/members/${me.id}`, { headers: { Authorization: 'Bot ' + E.BOT_TOKEN } });
            if (E.REQUIRED_ROLE_ID && !(mem.roles || []).includes(E.REQUIRED_ROLE_ID)) { entry.result = { ok: false, error: 'You do not have the required role' }; return page(res, 'Missing role'); }
          } catch (e) {
            if (e.status === 404) { entry.result = { ok: false, error: 'Join the Discord server first' }; return page(res, 'Join the Discord server first'); }
            throw e;
          }
        }
        entry.result = { ok: true, user: { id: me.id, username: me.username, token: issueToken(me.id),
          avatar: me.avatar ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=64` : null } };
        return page(res, 'Logged in successfully');
      } catch (e) { console.error(e.message); entry.result = { ok: false, error: 'Discord login failed' }; return page(res, 'Login failed'); }
    }
    if (u.pathname === '/auth/poll') {
      const entry = pending.get(state);
      if (!okState || !entry) return json(res, 200, { ok: false, error: 'Login session expired' });
      if (!entry.result) return json(res, 200, { pending: true });
      pending.delete(state); return json(res, 200, entry.result);
    }

    /* --- launcher: link the in-game name to the Discord account when the player presses CONNECT --- */
    if (u.pathname === '/api/link' && req.method === 'POST') {
      const b = JSON.parse(await readBody(req) || '{}');
      if (!checkToken(b.id, b.token).ok) return json(res, 403, { error: 'bad token' });
      if (!/^[A-Z][a-z]+_[A-Z][a-z]+$/.test(String(b.nickname)) || b.nickname.length > 20) return json(res, 400, { error: 'bad name' });
      db.links[b.nickname.toLowerCase()] = { id: String(b.id), username: clean(b.username, 40), at: Date.now() };
      saveDb(); return json(res, 200, { ok: true });
    }


    /* --- launcher: is my session still valid? (renews it when close to expiring) --- */
    if (u.pathname === '/api/session') {
      const id = u.searchParams.get('id') || '', c = checkToken(id, u.searchParams.get('token'));
      if (!c.ok) return json(res, 403, { ok: false, error: 'session expired' });
      const out = { ok: true };
      if (c.exp - Date.now() < 7 * 864e5) out.token = issueToken(id);
      return json(res, 200, out);
    }

    /* --- public live status for the launcher dashboard --- */
    if (u.pathname === '/api/status') {
      const hbFresh = mon.hb && Date.now() - mon.hb.at < 120000, online = !!mon.last || !!hbFresh;   // a fresh gamemode heartbeat proves the server is up
      return json(res, 200, { online, players: mon.last ? mon.last.players : null, max: mon.last ? mon.last.max : null, ping: mon.last ? mon.last.ping : null,
        lastOk: mon.lastOk, checkedAt: mon.checkedAt, ip: E.SAMP_IP || null, port: Number(E.SAMP_PORT || 7777), serverName: SERVER_NAME,
        uptimeSec: hbFresh ? mon.hb.uptime : (online && mon.onlineSince ? Math.floor((Date.now() - mon.onlineSince) / 1000) : null),
        uptimeSource: hbFresh ? 'gamemode' : (online && mon.onlineSince ? 'monitor' : null) });
    }
    if (u.pathname === '/api/discord') return json(res, 200, await discordInfo());

    /* --- gamemode heartbeat: real server uptime (seconds since the gamemode started) --- */
    if (u.pathname === '/api/heartbeat' && req.method === 'POST') {
      if (!E.GAME_SECRET) return json(res, 503, { error: 'GAME_SECRET not set' });
      const p = new URLSearchParams(await readBody(req));
      if (!same(p.get('secret') || '', E.GAME_SECRET)) return json(res, 403, { error: 'bad secret' });
      const up = Number(p.get('uptime'));
      if (!Number.isFinite(up) || up < 0 || up > 3e8) return json(res, 400, { error: 'bad uptime' });
      mon.hb = { uptime: Math.floor(up), at: Date.now() };
      return json(res, 200, { ok: true });
    }

    /* --- game server: ban / warn / kick happened --- */
    if (u.pathname === '/api/mod-event' && req.method === 'POST') {
      if (!E.GAME_SECRET) return json(res, 503, { error: 'GAME_SECRET not set' });
      const p = new URLSearchParams(await readBody(req));
      if (!same(p.get('secret') || '', E.GAME_SECRET)) return json(res, 403, { error: 'bad secret' });
      const type = p.get('type');
      if (!['ban', 'warn', 'kick'].includes(type)) return json(res, 400, { error: 'bad type' });
      const ev = { type, ingame: clean(p.get('ingame'), 24), reason: clean(p.get('reason'), 200) || '-', by: clean(p.get('by'), 40) || '-', extra: clean(p.get('extra'), 60) };
      if (!ev.ingame) return json(res, 400, { error: 'ingame required' });
      const link = db.links[ev.ingame.toLowerCase()] || null;
      if (link) { db.notices[link.id] = { type, reason: ev.reason, by: ev.by, extra: ev.extra, at: Date.now() }; saveDb(); }
      json(res, 200, { ok: true, linked: !!link });
      return postModEvent(ev, link);
    }

    /* --- launcher asks: did the game just kick / ban / warn me? --- */
    if (u.pathname === '/api/notice') {
      const id = u.searchParams.get('id') || '';
      if (!checkToken(id, u.searchParams.get('token')).ok) return json(res, 403, { error: 'bad token' });
      const n = db.notices[id];
      if (!n || Date.now() - n.at > 10 * 60e3) return json(res, 200, {});
      delete db.notices[id]; saveDb(); return json(res, 200, n);
    }
    json(res, 404, { error: 'not found' });
  } catch (e) { console.error(e.message); if (!res.headersSent) json(res, 400, { error: 'bad request' }); }
}).listen(PORT, () => console.log('Backend on http://localhost:' + PORT));
