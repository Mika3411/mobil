const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (ch, ...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('mobil', {
  toolsStatus: () => call('tools:status'),
  listDevices: () => call('devices:list'),
  deviceInfo: s => call('device:info', s),
  switchToWifi: s => call('device:wifi', s),
  connect: host => call('device:connect', host),
  pair: (host, code) => call('device:pair', host, code),
  disconnect: s => call('device:disconnect', s),
  key: (s, name) => call('device:key', s, name),
  startMirror: (s, opts, title) => call('mirror:start', s, opts, title),
  stopMirror: s => call('mirror:stop', s),
  runningMirrors: () => call('mirror:running'),
  sendFiles: (s, paths) => call('files:send', s, paths),
  pickFiles: () => call('files:pick'),
  listFiles: (s, dir) => call('files:list', s, dir),
  pullFile: (s, remote) => call('files:pull', s, remote),
  screenshot: s => call('screenshot', s),
  // Chemin réel d'un fichier glissé-déposé (API Electron 32+).
  pathForFile: f => webUtils.getPathForFile(f),
  onMirrorState: cb => ipcRenderer.on('mirror:state', (_e, d) => cb(d)),
  companionConnect: s => call('companion:connect', s),
  companionDisconnect: s => call('companion:disconnect', s),
  companionStatus: s => call('companion:status', s),
  phone: (s, cmd, params) => call('companion:request', s, cmd, params),
  focusWindow: () => call('window:focus'),
  onCompanionState: cb => ipcRenderer.on('companion:state', (_e, d) => cb(d)),
  onCompanionEvent: cb => ipcRenderer.on('companion:event', (_e, d) => cb(d)),
});
