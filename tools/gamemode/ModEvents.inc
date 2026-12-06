// ModEvents.inc: tells the Discord bot when you ban, warn or kick someone. Uses the built-in SA-MP HTTP() function (no plugin).
// 1) #include this file in your gamemode.  2) Call SendModEvent from your /ban, /warn, /kick commands (BEFORE Kick/Ban).
// HTTP() only speaks plain http and the URL has NO "http://" in front.
#include <a_samp>

#define BOT_URL    "YOUR-SERVER-IP:3000/api/mod-event"
#define BOT_SECRET "put-the-same-text-as-GAME_SECRET-here"

#define BOT_HEARTBEAT_URL "YOUR-SERVER-IP:3000/api/heartbeat"

new gModEventIdx;
new gServerStart;

stock ModUrlEncode(const src[], dest[], len = sizeof dest) {
    new pos = 0, c;
    for (new i = 0; src[i] != EOS && pos < len - 4; i++) {
        c = src[i];
        if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_' || c == '-' || c == '.') dest[pos++] = c;
        else { format(dest[pos], 4, "%%%02x", c); pos += 3; }
    }
    dest[pos] = EOS;
}

// type: "ban", "warn" or "kick".  extra: ban duration ("1 day") or warnings ("2/3"); use "" for kick.
stock SendModEvent(const type[], const ingame[], const reason[], const by[], const extra[]) {
    new n[96], r[256], b[96], e[96], data[768];
    ModUrlEncode(ingame, n); ModUrlEncode(reason, r); ModUrlEncode(by, b); ModUrlEncode(extra, e);
    format(data, sizeof data, "secret=%s&type=%s&ingame=%s&reason=%s&by=%s&extra=%s", BOT_SECRET, type, n, r, b, e);
    HTTP(gModEventIdx++, HTTP_POST, BOT_URL, data, "OnModEventSent");
}
forward OnModEventSent(index, response_code, data[]);
public OnModEventSent(index, response_code, data[]) { if (response_code != 200) printf("[ModEvents] bot answered %d", response_code); }

// Example, inside your admin command:
//   new name[MAX_PLAYER_NAME], admin[MAX_PLAYER_NAME];
//   GetPlayerName(targetid, name, sizeof name); GetPlayerName(playerid, admin, sizeof admin);
//   SendModEvent("kick", name, reason, admin, "");   Kick(targetid);
//   SendModEvent("ban",  name, reason, admin, "1 day");
//   SendModEvent("warn", name, reason, admin, "2/3");

// ---- REAL server uptime for the launcher dashboard ----
// In OnGameModeInit:   gServerStart = gettime();  SetTimer("SendHeartbeat", 30000, true);
forward SendHeartbeat();
public SendHeartbeat() {
    new data[160];
    format(data, sizeof data, "secret=%s&uptime=%d", BOT_SECRET, gettime() - gServerStart);
    HTTP(gModEventIdx++, HTTP_POST, BOT_HEARTBEAT_URL, data, "OnModEventSent");
}

// ---- player presence, so the launcher can confirm the REAL connection ----
// type: "connect" (the server accepted the player), "enter" (the player is really inside the game), "leave"
// Call:  OnPlayerConnect          -> SendPlayerEvent("connect", name)
//        after login / first spawn -> SendPlayerEvent("enter",   name)     <- this is what closes the launcher's loading screen
//        OnPlayerDisconnect        -> SendPlayerEvent("leave",   name)
// Then set gamemodeEvents: true in the launcher's config.js.
stock SendPlayerEvent(const type[], const ingame[]) {
    new n[96], data[256];
    ModUrlEncode(ingame, n);
    format(data, sizeof data, "secret=%s&type=%s&ingame=%s&reason=-&by=-&extra=", BOT_SECRET, type, n);
    HTTP(gModEventIdx++, HTTP_POST, BOT_URL, data, "OnModEventSent");
}
