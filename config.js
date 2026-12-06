// Everything you need to edit is here.
module.exports = {
  serverName: '',
  serverIp: '',
  serverPort: 7777,
  manifestUrl: '', // local test host (npm run host) // see README for format
  discordClientId: '',
  discordImageKey: '',           // name of the art asset you uploaded
  // Launcher setting -> ini key written into the game files when the player presses CONNECT.
  // Only keys that ALREADY exist in files that already exist are changed (nothing is created, nothing breaks).
  // resX/resY = the player's own screen size (auto). Point the others to the mod you ship.
  settingTargets: [
    { setting: 'resX', file: 'scripts/GTASA.WidescreenFix.ini', key: 'ResX' },
    { setting: 'resY', file: 'scripts/GTASA.WidescreenFix.ini', key: 'ResY' },
    // { setting: 'noShadows', file: 'scripts/MyPerf.ini', key: 'DisableShadows', map: { true: '1', false: '0' } },
    // { setting: 'draw', file: 'scripts/MyPerf.ini', key: 'DrawDistance', map: { normal: '1.0', medium: '0.7', low: '0.5' } },
  ],
  safeLaunch: false,                      // true = skip settings-writing and extra-file cleanup (use it to find what crashes the game)
  discordInvite: '',     // shown in the launcher and the loading window
  allowedExternalHosts: ['discord.gg', 'discord.com', 'youtube.com', 'tiktok.com', 'instagram.com'],   // the only sites a player can open from the launcher
  expectedGtaExeSize: 14383616,           // GTA SA 1.0 US gta_sa.exe (needed by SA-MP 0.3.7). Mismatch is logged; set strictVersionCheck:true to block
  strictVersionCheck: false,
  gameWindowTimeoutSec: 90, connectTimeoutMs: 60000, noListFallbackMs: 15000, statusRefreshMs: 15000,
  loadingContent: {                       // shown in the loading window: edit freely ({name} = player name)
    welcome: 'Welcome to Project Lanucher Samp, {name}. Your game is being prepared.',
    announcements: [{ title: 'Launcher update', text: 'Discord login, file verification and live server information are built in.' }],
    rules: ['Use a realistic Firstname_Lastname name.', 'No cheating, no mods that give an advantage.', 'Respect staff and other players.', 'No metagaming or powergaming.', 'Read the full rules on our Discord.'],
    social: [{ name: 'Discord', url: '' }]
  },
  // ---- how THIS game is started (do not assume samp.exe: run  node tools/inspect-game.js "<game folder>"  and set what is really there) ----
  gameProfile: {
    gameExe: 'gta_sa.exe',                                   // the game process the launcher tracks
    launch: { exe: 'samp.exe', args: ['-c', '-n', '{name}', '-h', '{ip}', '-p', '{port}'] },   // standard SA-MP 0.3.7 style start. CHANGE if your custom build starts differently
    required: ['gta_sa.exe', 'samp.exe', 'samp.dll']         // files that must exist before the game can start
  },                                                         // the hosted manifest may carry its own "gameProfile" which then wins
  devGameDir: null,                                          // development only, e.g. 'C:\\test-host\\game': used as the install folder and NEVER modified
  extraFilesPolicy: 'quarantine',                            // unknown .asi/.dll/... files: 'quarantine' (moved, recoverable) | 'delete' | 'keep'
  protectedPaths: ['userfiles', 'SAMP', 'GTA San Andreas User Files', 'screens', 'savegames'],   // player data: never overwritten, never removed
  allowedDownloadHosts: [],                                  // empty = files must come from the same host as manifestUrl
  gamemodeEvents: false,                                     // true once your gamemode sends connect/enter events (tools/gamemode/ModEvents.inc)
  enteredTimeoutMs: 120000,
  loadingFullscreen: true,                                   // the loading window covers the whole screen (false = a 1280x720 window)
  loadingVideo: true,                                        // trailer video behind the loading window (false = artwork only)
  loadingVideoFile: 'launcher-trailer.mp4',                  // file inside assets/loading/
  tagline: 'San Andreas Multiplayer',
  backendUrl: '',   // the login backend (see backend/)
  devLogin: false,                       // true = fake login, only to preview screens
  devSkipVerify: false,                   // true = skip file check while you have no manifest yet (set false later)
  changelogVersion: 'v1.0',
  changelog: ['Secured Account & Linked with Discord', 'Anti-Cheat Protected', 'Custom Vehicles & Skins'],
  announcement: { id: 'update-1', tag: 'Update', date: 'Oct 31, 2026',
    title: 'Launcher update',
    text: 'Discord-linked login, file verification and custom content, built into the launcher.' }
};
