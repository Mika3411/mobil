// Barre de boutons à côté de l'écran du téléphone : n'expose que ses propres actions.
const { contextBridge, ipcRenderer } = require('electron');

const arg = process.argv.find(a => a.startsWith('--mobil-serial='));
const serial = arg ? arg.slice('--mobil-serial='.length) : '';

contextBridge.exposeInMainWorld('mobilBar', {
  serial,
  hint: on => ipcRenderer.send('toolbar:hint', !!on),
  size: (width, height) => ipcRenderer.send('toolbar:size', Number(width), Number(height)),
  action: name => ipcRenderer.invoke('toolbar:action', serial, name),
});
