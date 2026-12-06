// Tiny Windows executable inspector (no dependencies): architecture, DLL or EXE, and which marker strings a binary contains.
const fs = require('fs');

function readPe(file) {
  try {
    const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(4096); const n = fs.readSync(fd, buf, 0, 4096, 0); fs.closeSync(fd);
    if (n < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 26 > n || buf.readUInt32LE(pe) !== 0x4550) return null;
    const machine = buf.readUInt16LE(pe + 4), chars = buf.readUInt16LE(pe + 22);
    return { arch: machine === 0x14c ? 'x86 (32-bit)' : machine === 0x8664 ? 'x64 (64-bit)' : 'other 0x' + machine.toString(16), isDll: !!(chars & 0x2000), builtAt: new Date(buf.readUInt32LE(pe + 8) * 1000).toISOString() };
  } catch { return null; }
}
// which of `needles` appear (as ASCII or UTF-16) inside the file: evidence only, never proof of behaviour
function findStrings(file, needles, maxBytes = 64 * 1024 * 1024) {
  const found = new Set();
  try {
    const size = Math.min(fs.statSync(file).size, maxBytes), fd = fs.openSync(file, 'r'), CH = 4 * 1024 * 1024;
    const forms = needles.flatMap(n => [[n, Buffer.from(n, 'latin1')], [n, Buffer.from(n, 'utf16le')]]);
    let pos = 0, tail = Buffer.alloc(0);
    while (pos < size) {
      const b = Buffer.alloc(Math.min(CH, size - pos)); fs.readSync(fd, b, 0, b.length, pos);
      const hay = Buffer.concat([tail, b]);
      for (const [n, nb] of forms) if (!found.has(n) && hay.includes(nb)) found.add(n);
      tail = hay.subarray(Math.max(0, hay.length - 64)); pos += b.length;
    }
    fs.closeSync(fd);
  } catch {}
  return [...found];
}
module.exports = { readPe, findStrings };
