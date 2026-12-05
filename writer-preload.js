// Fenêtre « Écrire au téléphone » : n'expose que ses propres actions.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mobilWriter', {
  send: text => ipcRenderer.invoke('writer:send', String(text || '')),
  key: name => ipcRenderer.invoke('writer:key', String(name || '')),
  // Abréviations de Ma Voix (null si Ma Voix Mobile n'est pas relié à Ma Voix).
  abbr: () => ipcRenderer.invoke('lien:abbr').then(r => (r && r.ok ? r.data : null)),
  onAbbr: cb => ipcRenderer.on('lien:abbr', (_e, d) => cb(d)),
});
