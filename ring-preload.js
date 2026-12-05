// Bannière d'appel : reçoit le texte à afficher et renvoie le bouton choisi.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mobilRing', {
  onInfo: cb => ipcRenderer.on('ring:info', (_e, d) => cb(d)),
  action: name => ipcRenderer.send('ring:action', String(name)),
});
