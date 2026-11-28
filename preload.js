'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('powerAPI', {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  history: (opts) => ipcRenderer.invoke('app:history', opts),
  saveSettings: (patch) => ipcRenderer.invoke('app:save-settings', patch),
  openData: () => ipcRenderer.invoke('app:open-data'),
  openLogs: () => ipcRenderer.invoke('app:open-logs'),
  restartCollector: () => ipcRenderer.invoke('app:restart-collector'),
  storage: () => ipcRenderer.invoke('app:storage'),
  profile: () => ipcRenderer.invoke('app:profile'),
  sysinfo: (force) => ipcRenderer.invoke('app:sysinfo', !!force),
  clearHistory: () => ipcRenderer.invoke('app:clear-history'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  quit: () => ipcRenderer.invoke('app:quit'),
  onSample: (cb) => {
    const handler = (_event, sample) => cb(sample);
    ipcRenderer.on('power:sample', handler);
    return () => ipcRenderer.removeListener('power:sample', handler);
  },
  onError: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('power:error', handler);
    return () => ipcRenderer.removeListener('power:error', handler);
  },
});
