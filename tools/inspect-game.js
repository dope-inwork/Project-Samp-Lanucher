// Run this on YOUR real game folder, then send me game-inspection.json (or paste the printed summary):
//   node tools/inspect-game.js "C:\test-host\game"
// It only READS. It reports what is really there; it never guesses how multiplayer works and never edits anything.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { readPe, findStrings } = require('../src/pe');

const root = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(root)) { console.error('Usage: node tools/inspect-game.js "C:\\path\\to\\game"'); process.exit(1); }

function* walk(d, depth = 0) {
  let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of list) { const p = path.join(d, e.name); if (e.isDirectory()) yield* walk(p, depth + 1); else yield { p, depth }; }
}
const rel = p => path.relative(root, p).split(path.sep).join('/');
const sha = f => { try { const h = crypto.createHash('sha256'); h.update(fs.readFileSync(f)); return h.digest('hex').slice(0, 16); } catch { return null; } };

const all = [...walk(root)].map(({ p, depth }) => ({ rel: rel(p), abs: p, depth, size: fs.statSync(p).size, ext: path.extname(p).toLowerCase() }));
const byExt = e => all.filter(f => f.ext === e);
const MARKERS = ['samp.dll', 'SAMP', 'sa-mp', 'SA-MP', 'open.mp', 'omp', 'gta_sa.exe', 'samp://', 'ServerIP', 'connect', 'multiplayer'];

const exes = byExt('.exe').filter(f => f.depth <= 1).map(f => ({ file: f.rel, size: f.size, sha256_16: sha(f.abs), pe: readPe(f.abs), mentions: findStrings(f.abs, MARKERS) }));
const dlls = byExt('.dll').map(f => ({ file: f.rel, size: f.size, pe: readPe(f.abs), mentions: f.size < 30 * 1024 * 1024 ? findStrings(f.abs, ['SAMP', 'sa-mp', 'open.mp', 'gta_sa.exe', 'connect']) : [] }));
const hint = n => /samp|sa-mp|omp|open\.?mp|mp|client|launch|connect|net/i.test(n);

const standard = ['gta_sa.exe', 'samp.exe', 'samp.dll'].map(n => ({ file: n, present: all.some(f => f.rel.toLowerCase() === n) }));
const report = {
  folder: root, files: all.length, totalBytes: all.reduce((a, f) => a + f.size, 0),
  executables: exes,
  dllsRelatedToMultiplayer: dlls.filter(d => hint(path.basename(d.file)) || d.mentions.length).slice(0, 60),
  asiPlugins: byExt('.asi').map(f => ({ file: f.rel, size: f.size, pe: readPe(f.abs) })),
  folders: { modloader: fs.existsSync(path.join(root, 'modloader')), cleo: fs.existsSync(path.join(root, 'cleo')), scripts: fs.existsSync(path.join(root, 'scripts')), SAMP: fs.existsSync(path.join(root, 'SAMP')), userfiles: fs.existsSync(path.join(root, 'userfiles')) },
  filesWhoseNameSuggestsMultiplayer: all.filter(f => hint(path.basename(f.rel))).map(f => f.rel).slice(0, 80),
  configFiles: all.filter(f => ['.ini', '.cfg', '.json', '.set', '.lua', '.txt'].includes(f.ext) && f.depth <= 1).map(f => f.rel).slice(0, 80),
  standardSampLayout: standard
};
// Evidence-based suggestion only: a launch exe is suggested when exactly ONE non-GTA exe in the root mentions multiplayer markers.
const cand = exes.filter(e => !/gta_sa\.exe$/i.test(e.file) && e.file.indexOf('/') < 0 && e.mentions.length);
report.suggestion = cand.length === 1
  ? { launchExeCandidate: cand[0].file, because: 'only executable in the folder root that mentions: ' + cand[0].mentions.join(', '), note: 'CONFIRM the arguments yourself. They are not guessed.' }
  : { launchExeCandidate: null, because: cand.length ? 'several candidates: ' + cand.map(c => c.file).join(', ') : 'no executable mentions multiplayer markers' };

fs.writeFileSync('game-inspection.json', JSON.stringify(report, null, 2));
const line = (s = '') => console.log(s);
line(`\nGAME FOLDER  ${root}`); line(`${report.files} files, ${(report.totalBytes / 1048576).toFixed(0)} MB\n`);
line('EXECUTABLES (folder root and one level down)');
for (const e of exes) line(`  ${e.file.padEnd(34)} ${(e.pe ? e.pe.arch : 'not a PE file').padEnd(14)} ${String(e.size).padStart(10)} bytes  mentions: ${e.mentions.join(', ') || '-'}`);
line('\nSTANDARD SA-MP LAYOUT'); for (const s of standard) line(`  ${s.present ? 'present ' : 'MISSING '} ${s.file}`);
line('\nDLLs related to multiplayer'); for (const d of report.dllsRelatedToMultiplayer.slice(0, 15)) line(`  ${d.file}  ${d.pe ? d.pe.arch : ''}  ${d.mentions.join(', ')}`);
line(`\nASI plugins: ${report.asiPlugins.length}   folders: ${Object.entries(report.folders).filter(([, v]) => v).map(([k]) => k).join(', ') || '-'}`);
line('\nSUGGESTION (evidence only): ' + JSON.stringify(report.suggestion));
line('\nFull details written to game-inspection.json. Send that file.');
