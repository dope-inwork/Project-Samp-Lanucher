const { contextBridge, ipcRenderer } = require('electron');
const EVENTS = ['loading:state', 'loading:error', 'loading:success', 'loading:reset'];
contextBridge.exposeInMainWorld('loadingApi', {
  init: () => ipcRenderer.invoke('loading:init'),
  retry: () => ipcRenderer.invoke('loading:retry'),
  cancel: () => ipcRenderer.invoke('loading:cancel'),
  minimize: () => ipcRenderer.send('loading:minimize'),
  setMusic: p => ipcRenderer.invoke('music:set', p),
  openLink: url => ipcRenderer.invoke('open:external', url),
  on: (ch, cb) => { if (EVENTS.includes(ch)) ipcRenderer.on(ch, (_, d) => cb(d)); }
});
