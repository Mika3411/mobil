const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const adb = require('./src/adb');
const { Mirror } = require('./src/mirror');
const { CompanionLink, BluetoothLink } = require('./src/companion');
const bluetooth = require('./src/bluetooth');
const { QrPairing } = require('./src/qrpair');
const { Store } = require('./src/store');
const QRCode = require('qrcode');

const store = new Store(path.join(app.getPath('userData'), 'mobil.json'));

const exe = process.platform === 'win32' ? '.exe' : '';

// Cherche adb/scrcpy : dans l'app empaquetée, puis dans vendor/, sinon dans le PATH.
function findTool(name) {
  const candidates = [
    path.join(process.resourcesPath || '', 'scrcpy', name + exe),
    path.join(__dirname, 'vendor', 'scrcpy', name + exe),
  ];
  return candidates.find(p => fs.existsSync(p)) || name;
}

const mirror = new Mirror();
mirror.adbPath = findTool('adb');
mirror.scrcpyPath = findTool('scrcpy');
adb.setAdbPath(mirror.adbPath);

let win;

// L'APK de l'app compagnon : dans l'app empaquetée, dans vendor/, ou tout juste compilée.
function findApk() {
  const candidates = [
    path.join(process.resourcesPath || '', 'companion.apk'),
    path.join(__dirname, 'vendor', 'companion.apk'),
    path.join(__dirname, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
    path.join(__dirname, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
  ];
  return candidates.find(p => fs.existsSync(p)) || null;
}

const links = new Map(); // serial -> CompanionLink

function getLink(serial) {
  let link = links.get(serial);
  if (!link) {
    if (serial.startsWith('bt:')) throw new Error('Téléphone Bluetooth non connecté');
    link = new CompanionLink(serial, findApk());
    link.on('key', k => {
      try { store.rememberKey(k.deviceId, k.key, k.name); send('bt:phones', store.phones()); } catch { /* disque plein ? */ }
    });
    wireLink(link);
  }
  return link;
}

function wireLink(link) {
  const serial = link.serial;
  link.on('state', st => send('companion:state', { serial, ...st }));
  link.on('event', (event, data) => send('companion:event', { serial, event, data }));
  links.set(serial, link);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 820,
    minHeight: 560,
    title: 'Mobil',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Les liens externes s'ouvrent dans le navigateur, jamais dans l'app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

mirror.on('started', e => win && win.webContents.send('mirror:state', { ...e, running: true }));
mirror.on('stopped', e => win && win.webContents.send('mirror:state', { ...e, running: false }));

// Chaque handler renvoie { ok, data } ou { ok:false, error } pour un affichage simple côté interface.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
}

handle('tools:status', () => ({ adb: mirror.adbPath, scrcpy: mirror.scrcpyPath }));
handle('devices:list', () => adb.listDevices());
handle('device:info', serial => adb.deviceInfo(serial));
handle('device:wifi', serial => adb.switchToWifi(serial));
handle('device:connect', host => adb.connect(host));
handle('device:pair', (host, code) => adb.pair(host, code));
handle('device:disconnect', serial => adb.disconnect(serial));
handle('device:key', (serial, name) => adb.key(serial, name));

handle('companion:connect', serial => getLink(serial).connect());
handle('companion:disconnect', serial => getLink(serial).close());
handle('companion:status', serial => {
  const l = links.get(serial);
  return { connected: !!(l && l.connected), info: l ? l.info : null, apk: !!findApk() };
});
const ALLOWED = new Set(['permissions', 'sms.threads', 'sms.messages', 'sms.send', 'calls.log', 'call.dial',
  'call.answer', 'call.end', 'notif.list', 'notif.dismiss', 'notif.reply', 'notif.action',
  'photos.list', 'photos.thumb', 'phone.ring', 'phone.stopRing', 'status']);
handle('companion:request', (serial, cmd, params) => {
  if (!ALLOWED.has(cmd)) throw new Error('Commande non autorisée');
  return getLink(serial).request(cmd, params || {});
});
// ---------- Bluetooth ----------
handle('bt:available', () => bluetooth.available());
handle('bt:ports', () => bluetooth.listPorts());
handle('bt:phones', () => store.phones());
handle('bt:forget', id => { store.forget(id); return store.phones(); });
handle('bt:connect', async (phoneId, portPath) => {
  const phone = store.phone(phoneId);
  if (!phone) throw new Error('Téléphone inconnu : relie-le d\'abord une fois par câble ou Wi‑Fi.');
  if (!/^[\w./\\:-]+$/.test(portPath || '')) throw new Error('Port invalide');
  const serial = `bt:${phoneId}`;
  const old = links.get(serial);
  if (old) { old.removeAllListeners(); await old.close(); links.delete(serial); }
  const link = new BluetoothLink(serial, { path: portPath, key: phone.key, openPort: bluetooth.openPort });
  wireLink(link);
  try {
    await link.connect();
  } catch (err) {
    links.delete(serial);
    throw err;
  }
  store.setPort(phoneId, portPath);
  return { serial, name: phone.name, port: portPath };
});
handle('bt:disconnect', async serial => {
  const l = links.get(serial);
  if (l) { await l.close(); links.delete(serial); }
});
handle('bt:linked', () => [...links.values()]
  .filter(l => l instanceof BluetoothLink && l.connected)
  .map(l => ({ serial: l.serial, name: (store.phone(l.serial.slice(3)) || {}).name || 'Téléphone', port: l.path })));

// ---------- Wi‑Fi : QR code et découverte ----------
let qr = null;
handle('qr:start', async () => {
  if (qr) qr.cancel();
  const session = new QrPairing();
  qr = session;
  const dataUrl = await QRCode.toDataURL(session.text, { margin: 1, width: 280, color: { dark: '#000000', light: '#ffffff' } });
  session.on('status', status => qr === session && send('qr:status', { status }));
  session.run()
    .then(address => qr === session && send('qr:status', { status: 'done', address }))
    .catch(err => qr === session && !session.cancelled && send('qr:status', { status: 'error', error: err.message }));
  return { dataUrl, name: session.name };
});
handle('qr:cancel', () => { if (qr) qr.cancel(); qr = null; });
handle('wifi:discover', async () => (await adb.mdnsServices())
  .filter(s => s.type.startsWith('_adb-tls-connect')));

handle('window:focus', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

handle('mirror:start', (serial, opts, title) => {
  const o = { ...opts };
  if (o.record) {
    const dir = app.getPath('videos');
    o.recordPath = path.join(dir, `Mobil-${stamp()}.mp4`);
  }
  return mirror.start(serial, o, title);
});
handle('mirror:stop', serial => mirror.stop(serial));
handle('mirror:running', () => mirror.running());

handle('files:send', async (serial, paths) => {
  const results = [];
  for (const p of paths) {
    try { results.push({ ok: true, ...(await adb.sendFile(serial, p)) }); }
    catch (err) { results.push({ ok: false, name: path.basename(p), error: err.message }); }
  }
  return results;
});
handle('files:pick', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : r.filePaths;
});
handle('files:list', (serial, dir) => adb.listFiles(serial, dir));
handle('files:pull', async (serial, remote) => {
  const dest = await adb.pullFile(serial, remote, app.getPath('downloads'));
  shell.showItemInFolder(dest);
  return dest;
});

handle('screenshot', async serial => {
  const dir = path.join(app.getPath('pictures'), 'Mobil');
  fs.mkdirSync(dir, { recursive: true });
  const out = await adb.screenshot(serial, path.join(dir, `capture-${stamp()}.png`));
  shell.showItemInFolder(out);
  return out;
});

function stamp() {
  return new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+/, '');
}

// Nom affiché dans les notifications Windows.
if (process.platform === 'win32') app.setAppUserModelId('app.mobil.desktop');
app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  mirror.stopAll();
  for (const l of links.values()) l.close();
  app.quit();
});
