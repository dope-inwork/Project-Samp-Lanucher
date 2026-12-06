# My Server Launcher

## Run
    npm install
    npm start          # test
    npm run build      # makes the installer in dist/ (NSIS, with Finish + Launch checkbox)

## Setup checklist
1. Edit `config.js` (IP, port, manifest URL, Discord Application ID).
2. Discord: developer portal -> New Application -> copy Application ID
   -> Rich Presence -> Art Assets -> upload logo named `logo`.
3. Put a background image at `ui/bg.jpg` (1280x720).
4. Host `manifest.json` + your files (VPS/CDN that supports HTTP Range).

## manifest.json format
    { "files": [
      { "path": "mods/pack.zip", "url": "https://your-host.com/pack.zip",
        "size": 123456, "sha256": "<hash>" } ] }
Generate a hash: `certutil -hashfile pack.zip SHA256` (Windows).

## Flow
installer -> launcher opens -> reads manifest -> hashes local files ->
downloads missing ones (resume with Range) -> verifies sha256 ->
shows nickname + Play -> every Play re-verifies files (fast mode), repairs changed ones,
deletes unknown .asi/.dll/.cs/cleo files, then runs `samp.exe -c -n NAME -h IP -p PORT`
from the launcher's own game folder (players never choose a GTA folder).

## Making the manifest from your GTA folder
    python tools/make_manifest.py D:\\MyGame https://your-host.com/game/
Discord status and player count update by themselves.

## Discord login (real)
1. Developer Portal -> your app -> OAuth2 -> Redirects -> add `http://localhost:3000/callback` -> Save.
2. OAuth2 -> Reset Secret -> copy the Client Secret.
3. Copy `backend/.env.example` to `backend/.env` and paste the secret (and bot token / guild id if you want the membership check).
4. Terminal 1: `npm run backend`   Terminal 2: `npm start`
5. Set `devSkipVerify: false` in config.js once you have a manifest.
`backend/` is excluded from the installer on purpose, it must never ship to players.

## Player name rule
Firstname_Lastname only: letters, one underscore, each part capitalised (John_Smith). Enforced in the UI and again in the launcher before it starts the game.

## Game content packs (Settings > Graphics)
1. Put each optional mod in its own modloader folder, e.g. `modloader/HD Roads`.
2. Describe them in `tools/packs.json` (key, title, desc, badge, folder). Only packs whose folder exists in your game files are offered.
3. Regenerate the manifest (`npm run host` / `make_manifest.py`). Players get a toggle per pack. All are ON by default.
4. Turning one off renames its folder to `modloader/.HD Roads` (dot prefix) when they press CONNECT. This relies on modloader ignoring dot-folders: test it once with your modloader version.

## Settings applied to the game (Settings > Performance, resolution)
On every CONNECT the launcher writes `blast-settings.json` in the game folder and updates the ini keys listed in `settingTargets` (config.js).
Only keys that already exist in files that already exist are changed. Stock GTA SA / SA-MP has no such keys: shadows, post effects, draw distance and streaming memory need a mod/ASI that reads an ini (point `settingTargets` to it). The launcher tells the player which settings were not applied.
Resolution is the player's own screen size; it is written to `scripts/GTASA.WidescreenFix.ini` (ResX/ResY) if that mod is installed.

## Bot, moderation logs and kick popup
1. `npm run backend:install` (once), then fill `backend/.env` (see `.env.example`): BOT_TOKEN, GUILD_ID, MOD_LOG_CHANNEL_ID, GAME_SECRET, SAMP_IP, SAMP_PORT, STREAM_URL.
2. Bot needs: View Channels, Send Messages, Embed Links, Attach Files in the log channel. No Administrator.
3. `npm run backend` runs login + bot. The bot status shows `Players : X/Y | Ping: Zms` (Streaming if STREAM_URL is a twitch/youtube link, otherwise Watching).
4. Gamemode: copy `tools/gamemode/ModEvents.inc`, set BOT_URL and BOT_SECRET (= GAME_SECRET), call `SendModEvent("ban"|"warn"|"kick", name, reason, admin, extra)` before Kick/Ban.
5. When the player presses CONNECT the launcher tells the backend which Discord account plays as that in-game name. On kick/ban/warn the bot posts the embed and the launcher shows the popup (kick has a RECONNECT button).
The game server must reach the backend: open the backend port on the VPS (plain HTTP, SA-MP HTTP() has no HTTPS).

## Loading screen and launch log
CONNECT shows a loading screen (optional music: put `ui/music/loading.mp3`). The launcher watches `gta_sa.exe`: when its window exists the launcher minimizes itself and comes back when the game closes.
`launch.log` (in the launcher's app-data folder) records every start, early exit and crash window, send it when a launch fails.
The big in-game loading screen with music (shown inside GTA after connecting) is made by the SERVER (a browser/CEF plugin), not by the launcher.


---
# v2 notes (audit, standalone loading window, persistence, security)

## Where data lives
`%APPDATA%\Project Samp Lanucher\` (one stable folder). Old installs in `%APPDATA%\my-launcher\` are migrated automatically on first start (settings and the downloaded game).
`settings.json` is written atomically (temp file + fsync + rename), a `.bak` copy is kept, a corrupt file is moved aside and the backup is used. Everything is saved while you use the launcher and again before it closes.
The Discord session is a token issued by OUR backend (30 days, auto-renewed). It is encrypted with the OS (Electron safeStorage). If the OS has no encryption available the token is not written to disk and the player simply logs in again. No Discord access token or bot token is ever stored by the launcher.

## CONNECT
Validates the session and the server settings, then opens a separate frameless window (`ui/loading/`) with your artwork (`assets/loading/blast-roleplay-background.png`, the artwork is used ONLY there). Steps: CHECKING GAME FILES, PREPARING CONNECTION, LOADING GAME, CONNECTING TO SERVER. Nothing is simulated: progress bars only appear when bytes are really hashed/downloaded; everything else shows real status text.
Errors (offline server, game already running, missing GTA/SA-MP files, crash window, timeouts) show Retry / Cancel. Processes started by a failed attempt are stopped.
Music: add mp3 files to `assets/loading/music/` and list them in `playlist.json`. Volume, last track and on/off are remembered.
Loading window text (welcome, announcements, rules, social links) is in `config.js` > `loadingContent`.

## Dashboard
Players / capacity / ping: SA-MP query. Uptime: SA-MP queries do not contain it, so it comes from the backend: the gamemode heartbeat (`SendHeartbeat` in `tools/gamemode/ModEvents.inc`, real uptime) or, without it, the time the backend monitor has seen the server continuously online (labelled in the tooltip). Discord members/online/icon/name: backend + bot (`GUILD_ID`, `BOT_TOKEN`), `DISCORD_INVITE` for the invite button. Offline: last known values with their timestamp.

## Security
contextIsolation on, nodeIntegration off, sandbox on, no pop-ups or navigation, IPC only from our own local pages with validated arguments, external links only to allow-listed https hosts, settings from the renderer whitelisted, one launcher instance. Source code in an Electron app can always be read; real protection stays on the server.

## Limits
Starting samp.exe is not proof of a connection: the launcher confirms it only when the server lists the player (servers with more than 100 players do not answer that query; then the dialog says the connection could not be verified).
The loading screen INSIDE GTA and the in-game login dialog belong to the server.

---
# v3: game profile, install once, real connection states

## MISSING_SAMP: what it was
`src/flow.js` required `gta_sa.exe`, `samp.exe` and `samp.dll` BY NAME and started `samp.exe` by name. That is only true for a standard SA-MP install. Now the files that must exist and the way the game is started come from a **game profile** (`config.js` > `gameProfile`, or `gameProfile` inside the hosted manifest, which wins when valid).
To learn what your custom build really contains, run on the real folder (read-only):
    node tools/inspect-game.js "C:\test-host\game"
and send `game-inspection.json`. Then set `gameProfile` (see `tools/game-profile.example.json`). Nothing is assumed or renamed.

## Download once
Files come from a manifest (path, size, sha256, url). First launch installs, later launches verify only: unchanged files are trusted by size + modified time + the hash seen last time, code-like files (exe, dll, asi, cleo, lua, ini...) are always hashed. Missing/corrupted/updated files are the only ones downloaded; each goes to `<file>.part` (resumable), is hash-checked, then renamed atomically. `install.json` (in the launcher data folder) remembers the installation. Player data (`protectedPaths`) is never overwritten or removed; unknown code files are moved to `quarantine/` (`extraFilesPolicy`). Manifest paths/URLs are validated (no `..`, no absolute paths, https only except localhost, downloads only from the manifest's host).
Development: `devGameDir: 'C:\\test-host\\game'` makes the launcher use that folder and NEVER modify it.

## States (written to launch.log; the loading screen is unchanged)
GAME_NOT_INSTALLED, CHECKING_FILES, REPAIRING_FILES, FILES_VERIFIED, PREPARING_GAME, GAME_STARTING, GAME_RUNNING, CONNECTION_INITIATED, CONNECTING_TO_SERVER, SERVER_CONNECTED, PLAYER_ENTERED_GAME, CONNECTION_FAILED.
GAME_RUNNING = a process of OUR game folder with a window (tracked by PID; only that PID is ever stopped). SERVER_CONNECTED and PLAYER_ENTERED_GAME come from the gamemode: set `gamemodeEvents: true` and call `SendPlayerEvent("connect"|"enter"|"leave", name)` from `tools/gamemode/ModEvents.inc`. Without gamemode events the launcher can only use the UDP player list (weaker evidence) and never reports PLAYER_ENTERED_GAME.

## Tests
`node tests/install.test.js` (real files + real HTTP host), `tests/e2e.js` and `tests/e2e-dev.js` (real Electron under Xvfb; fake SA-MP server and fake game processes). See tests/README.txt.
