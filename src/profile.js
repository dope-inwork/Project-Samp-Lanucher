// The "game profile" says how THIS game is started and which files must exist. It replaces file names that used to be hard-coded.
// It comes from config.js and may be overridden by the hosted manifest ("gameProfile"). Everything is validated.
const { safeRel } = require('./safe');

const EXE = /^[A-Za-z0-9_.-]{1,60}\.exe$/;
const PLACEHOLDERS = ['{name}', '{ip}', '{port}'];

function validate(p) {
  const errors = [];
  if (!p || typeof p !== 'object') return { errors: ['gameProfile missing'] };
  const out = { gameExe: String(p.gameExe || ''), launch: { exe: '', args: [] }, required: [] };
  if (!EXE.test(out.gameExe)) errors.push('gameExe must be a plain file name ending in .exe');
  const L = p.launch || {};
  out.launch.exe = safeRel(String(L.exe || '')) || '';
  if (!out.launch.exe || !/\.exe$/i.test(out.launch.exe)) errors.push('launch.exe must be a relative path to an .exe inside the game folder');
  if (!Array.isArray(L.args) || L.args.length > 20) errors.push('launch.args must be a list');
  else for (const a of L.args) {
    const s = String(a);
    // placeholders may sit inside an argument ("{ip}:{port}"); after removing the known ones no brace may remain
    if (s.length > 60 || /[\r\n\0]/.test(s) || /[{}]/.test(s.replace(/\{(name|ip|port)\}/g, ''))) errors.push('launch.args has an invalid item: ' + s);
    else out.launch.args.push(s);
  }
  for (const r of (Array.isArray(p.required) ? p.required : []).slice(0, 80)) { const s = safeRel(String(r)); if (s) out.required.push(s); else errors.push('invalid required path: ' + r); }
  for (const must of [out.gameExe, out.launch.exe]) if (must && !out.required.some(r => r.toLowerCase() === must.toLowerCase())) out.required.push(must);
  return { profile: out, errors };
}
const buildArgs = (profile, v) => profile.launch.args.map(a => a.replace(/\{(name|ip|port)\}/g, (_, k) => String(v[k])));

// manifest profile wins over config.js, but only when it is valid
function resolve(cfgProfile, manifestProfile) {
  const base = validate(cfgProfile);
  if (manifestProfile) { const m = validate(manifestProfile); if (m.profile && !m.errors.length) return { profile: m.profile, source: 'manifest', errors: [] }; }
  return { profile: base.profile, source: 'config', errors: base.errors };
}
module.exports = { validate, resolve, buildArgs };
