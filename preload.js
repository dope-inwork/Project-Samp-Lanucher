const { contextBridge, ipcRenderer } = require('electron');
const EVENTS = ['status', 'progress', 'players', 'discord', 'kick', 'flow:ended'];     // the only events the page may listen to
contextBridge.exposeInMainWorld('api', {
  minimize: () => ipcRenderer.send('win:minimize'),
  close: () => ipcRenderer.send('win:close'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: s => ipcRenderer.invoke('settings:set', s),
  update: () => ipcRenderer.invoke('game:update'),
  play: (n, perf) => ipcRenderer.invoke('game:play', n, perf),
  getPacks: () => ipcRenderer.invoke('packs:get'),
  login: () => ipcRenderer.invoke('auth:login'),
  logout: () => ipcRenderer.invoke('auth:logout'),
  checkSession: () => ipcRenderer.invoke('auth:check'),
  openExternal: url => ipcRenderer.invoke('open:external', url),
  on: (ch, cb) => { if (EVENTS.includes(ch)) ipcRenderer.on(ch, (_, d) => cb(d)); }
});
