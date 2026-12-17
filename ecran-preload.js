const { contextBridge, ipcRenderer } = require('electron');

// Fenêtre « Écran du téléphone » (sans débogage) : images reçues et commandes ecran.* seulement.
const serial = new URLSearchParams(location.search).get('serial');
contextBridge.exposeInMainWorld('ecran', {
  serial,
  cmd: (cmd, params) => ipcRenderer.invoke('ecran:cmd', serial, cmd, params || {}),
  onEvent: cb => ipcRenderer.on('ecran:event', (_e, m) => cb(m.event, m.data)),
});
