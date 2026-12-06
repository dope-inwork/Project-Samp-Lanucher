"""Usage:  python make_manifest.py <game_folder> <base_url> [output.json]
Example: python make_manifest.py D:\\MyGame https://cdn.myserver.com/game/
Upload the whole game folder to base_url (same structure), then upload manifest.json."""
import hashlib, json, os, sys
from urllib.parse import quote

root, base = sys.argv[1], sys.argv[2].rstrip('/') + '/'
out = sys.argv[3] if len(sys.argv) > 3 else 'manifest.json'
import re
IGNORE = re.compile(r'(\.(log|tmp|bak)$)|((^|/)(thumbs\.db|desktop\.ini)$)|(^(screens|savegames|samp/screens)/)|(^gta san andreas user files/)', re.I)
MUTABLE = re.compile(r'\.(set|cfg)$', re.I)   # player-editable settings: downloaded once, never overwritten
files = []
for dp, _, names in os.walk(root):
    for n in names:
        full = os.path.join(dp, n)
        rel = os.path.relpath(full, root).replace('\\', '/')
        if IGNORE.search(rel):
            print('skipped', rel); continue
        h = hashlib.sha256()
        with open(full, 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''):
                h.update(chunk)
        files.append({**({'mutable': True} if MUTABLE.search(rel) else {}), 'path': rel, 'url': base + quote(rel), 'size': os.path.getsize(full), 'sha256': h.hexdigest()})
        print('hashed', rel)
try:
    packs = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'packs.json')))
except Exception:
    packs = []
packs = [p for p in packs if any(f['path'].lower().startswith(p['folder'].lower() + '/') for f in files)]
try:
    profile = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'game-profile.json')))
except Exception:
    profile = None
version = hashlib.sha256('|'.join(f['path'] + f['sha256'] for f in files).encode()).hexdigest()[:12]
manifest = {'version': version, 'strictDirs': ['modloader', 'cleo', 'scripts'], 'packs': packs, 'files': files}
if profile: manifest['gameProfile'] = profile
json.dump(manifest, open(out, 'w'), indent=1)
print('wrote', out, len(files), 'files')
