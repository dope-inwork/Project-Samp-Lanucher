// Electron hardening helpers.
const { app, session } = require('electron');
const { URL } = require('url');

// Only these hosts can be opened in the user's browser (plus the configured login backend). https only.
function makeOpenExternal(shell, allowedHosts, backendUrl) {
  let backendHost = null; try { backendHost = new URL(backendUrl).host; } catch {}
  return async function openExternal(raw) {
    let u; try { u = new URL(String(raw)); } catch { return false; }
    const okHttps = u.protocol === 'https:' && allowedHosts.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
    const okBackend = backendHost && u.host === backendHost && u.pathname.startsWith('/auth/');
    if (!okHttps && !okBackend) return false;
    await shell.openExternal(u.toString());
    return true;
  };
}

// Every IPC call must come from one of OUR windows and from a local file page (never from remote content).
function makeGuard(getWindows) {
  return function guard(e) {
    try {
      const ok = getWindows().some(w => w && !w.isDestroyed() && w.webContents === e.sender);
      const url = (e.senderFrame && e.senderFrame.url) || e.sender.getURL();
      return ok && String(url).startsWith('file://');
    } catch { return false; }
  };
}

function hardenAll() {
  app.on('web-contents-created', (_, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));            // no pop-ups, ever
    contents.on('will-navigate', e => e.preventDefault());                 // pages never navigate away
    contents.on('will-attach-webview', e => e.preventDefault());           // no <webview>
  });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(false));   // no camera, mic, geolocation...
  });
}
module.exports = { makeOpenExternal, makeGuard, hardenAll };
