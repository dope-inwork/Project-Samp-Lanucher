// Validation of everything that comes from a manifest (paths, URLs, profile). A manifest is data from a server: never trust it.
const path = require('path');
const { URL } = require('url');

// "modloader/HD Roads/x.dds" -> same, normalised. null when it could escape the game folder (absolute path, drive letter, "..", NUL...)
function safeRel(p) {
  if (typeof p !== 'string' || !p || p.length > 260 || p.includes('\0')) return null;
  const n = p.replace(/\\/g, '/');
  if (n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.includes('//')) return null;
  const parts = n.split('/');
  if (parts.some(s => s === '' || s === '.' || s === '..' || /[<>:"|?*]/.test(s) || /[. ]$/.test(s))) return null;
  return parts.join('/');
}
function inside(root, rel) {                    // final guard after joining: the result must stay inside root
  const r = path.resolve(root), full = path.resolve(root, rel);
  return full === r || full.startsWith(r + path.sep);
}
// https everywhere; plain http only for localhost (development)
function safeUrl(raw) {
  try {
    const u = new URL(String(raw));
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return u;
  } catch {}
  return null;
}
module.exports = { safeRel, inside, safeUrl };
