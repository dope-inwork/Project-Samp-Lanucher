// SA-MP server query (UDP). Documented opcodes: 'i' = information (players, max), 'd' = detailed player list.
// Servers with more than 100 players do not answer 'd'. SA-MP queries contain NO uptime information.
const dgram = require('dgram');

const validIp = ip => typeof ip === 'string' && /^(\d{1,3})(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every(n => Number(n) <= 255);
const validPort = p => Number.isInteger(p) && p > 0 && p < 65536;

function query(ip, port, opcode, timeout = 2000) {
  return new Promise(resolve => {
    if (!validIp(ip) || !validPort(port)) return resolve(null);
    const sock = dgram.createSocket('udp4');
    const pkt = Buffer.from([0x53, 0x41, 0x4d, 0x50, ...ip.split('.').map(Number), port & 0xff, port >> 8, opcode]);
    const t0 = Date.now();
    const timer = setTimeout(() => { try { sock.close(); } catch {} resolve(null); }, timeout);
    sock.on('message', msg => { clearTimeout(timer); try { sock.close(); } catch {} resolve({ msg, ms: Date.now() - t0 }); });
    sock.on('error', () => { clearTimeout(timer); try { sock.close(); } catch {} resolve(null); });
    sock.send(pkt, port, ip, err => { if (err) { clearTimeout(timer); try { sock.close(); } catch {} resolve(null); } });
  });
}
async function queryInfo(ip, port) {
  const r = await query(ip, port, 0x69);
  if (!r || r.msg.length < 16) return null;
  return { players: r.msg.readUInt16LE(12), max: r.msg.readUInt16LE(14), ping: r.ms };
}
async function queryPlayers(ip, port) {
  const r = await query(ip, port, 0x64, 1500);
  if (!r) return null;
  try {
    const m = r.msg; let o = 11; const n = m.readUInt16LE(o); o += 2; const names = [];
    for (let i = 0; i < n; i++) { o++; const len = m[o++]; names.push(m.toString('latin1', o, o + len).toLowerCase()); o += len + 8; }
    return names;
  } catch { return null; }
}
module.exports = { queryInfo, queryPlayers, validIp, validPort };
