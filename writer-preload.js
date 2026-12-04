// Fenêtre « Écrire au téléphone » : n'expose que ses propres actions.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mobilWriter', {
  send: text => ipcRenderer.invoke('writer:send', String(text || '')),
  key: name => ipcRenderer.invoke('writer:key', String(name || '')),
});
