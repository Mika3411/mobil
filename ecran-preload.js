// Fenêtre « Écran du téléphone » (sans débogage) : n'expose que ses propres actions.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mobilEcran', {
  cmd: (cmd, params) => ipcRenderer.invoke('ecran:cmd', String(cmd || ''), params || {}),
  close: () => ipcRenderer.invoke('ecran:close'),
  onFrame: cb => ipcRenderer.on('ecran:frame', (_e, d) => cb(d)),
  onState: cb => ipcRenderer.on('ecran:state', (_e, d) => cb(d)),
  onLost: cb => ipcRenderer.on('ecran:lost', () => cb()),
});
