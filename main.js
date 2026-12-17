const { app, BrowserWindow, ipcMain, dialog, shell, screen, nativeImage, Notification, safeStorage, clipboard } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const adb = require('./src/adb');
const { Mirror } = require('./src/mirror');
const { followWindow } = require('./src/follow');
const { CompanionLink, BluetoothLink } = require('./src/companion');
const bluetooth = require('./src/bluetooth');
const { QrPairing } = require('./src/qrpair');
const { LanLink, discover } = require('./src/lan');
const { Store } = require('./src/store');
const { startBridge } = require('./src/pont');
const { Lien, readKeyboardLink, writeKeyboardLink, findCode } = require('./src/lien');
const QRCode = require('qrcode');

const store = new Store(path.join(app.getPath('userData'), 'mobil.json'));

// Modes de connexion proposés. Pour l'instant : câble USB, puis Wi‑Fi développeur seulement après le câble
// (« Passer en Wi‑Fi » et reconnexion automatique aux adresses adb déjà connues).
// Désactivés mais conservés (repasser à true ici et dans renderer/modes.js pour les réactiver) :
//  - wifiPair : association sans fil Android 11+ avec code (device:pair, wifi:discover) ou QR code (qr:*) ;
//  - lan : « Autour de moi », liaison Wi‑Fi directe avec Ma Voix Compagnon (src/lan.js) ;
//  - bluetooth : liaison Bluetooth avec Ma Voix Compagnon (src/bluetooth.js).
// lanReconnect : reconnexion Wi‑Fi directe (Ma Voix Compagnon, chiffrée) aux téléphones déjà reliés par câble,
// sans débogage : messages, appels, photos et écran continuent même si le débogage est coupé ou expiré.
const MODES = Object.freeze({ usb: true, wifiAdb: true, wifiPair: false, lan: false, lanReconnect: true, bluetooth: false });
function requireMode(name, label) {
  if (!MODES[name]) throw new Error(`${label} est désactivé dans cette version de Ma Voix Mobile.`);
}

const exe = process.platform === 'win32' ? '.exe' : '';

// Copie à l'abri des outils embarqués (src/outils.js) : le dossier temporaire de l'exe portable
// peut perdre scrcpy ou l'APK pendant que l'app tourne. null hors app empaquetée.
const { secureTools, cleanOldTools } = require('./src/outils');
const toolsDir = (() => {
  if (!app.isPackaged) return null;
  const root = path.join(app.getPath('userData'), 'outils');
  const dir = secureTools(process.resourcesPath, path.join(root, app.getVersion()), ['scrcpy', 'companion.apk']);
  if (dir) cleanOldTools(root, app.getVersion());
  return dir;
})();

// Cherche adb/scrcpy : copie à l'abri, dans l'app empaquetée, puis dans vendor/, sinon dans le PATH.
function findTool(name) {
  const candidates = [
    ...(toolsDir ? [path.join(toolsDir, 'scrcpy', name + exe)] : []),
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
    ...(toolsDir ? [path.join(toolsDir, 'companion.apk')] : []),
    path.join(process.resourcesPath || '', 'companion.apk'),
    path.join(__dirname, 'vendor', 'companion.apk'),
    path.join(__dirname, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
    path.join(__dirname, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
  ];
  return candidates.find(p => fs.existsSync(p)) || null;
}

const links = new Map(); // serial -> CompanionLink | BluetoothLink | LanLink
const adbPhones = new Map(); // serial adb -> identifiant du téléphone (pour ne pas l'afficher deux fois)

function getLink(serial) {
  let link = links.get(serial);
  if (!link) {
    if (serial.startsWith('bt:')) throw new Error('Téléphone Bluetooth non connecté');
    if (serial.startsWith('net:')) throw new Error('Téléphone Wi‑Fi non connecté');
    link = new CompanionLink(serial, findApk());
    link.on('key', k => {
      try { store.rememberKey(k.deviceId, k.key, k.name); send('bt:phones', store.phones()); } catch { /* disque plein ? */ }
      // Relié par câble : inutile de garder aussi la liaison Wi‑Fi directe.
      adbPhones.set(serial, k.deviceId);
      const direct = links.get(`net:${k.deviceId}`);
      if (direct) direct.close();
    });
    link.on('state', st => { if (!st.connected) adbPhones.delete(serial); });
    wireLink(link);
  }
  return link;
}

function wireLink(link) {
  const serial = link.serial;
  link.on('state', st => {
    send('companion:state', { serial, ...st });
    if (/^(bt|net):/.test(serial)) directChanged();
  });
  link.on('event', (event, data) => {
    // Images de l'écran : seulement à la fenêtre de l'écran de ce téléphone (pas à la fenêtre principale).
    if (event.startsWith('ecran.')) { ecranEvent(serial, event, data); return; }
    send('companion:event', { serial, event, data });
  });
  links.set(serial, link);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 980,
    minHeight: 680,
    title: 'Ma Voix Mobile',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#05070a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // La sonnerie et les notifications doivent marcher fenêtre réduite.
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  // Fenêtre agrandie : les gros boutons tiennent sans aucune barre de défilement.
  win.maximize();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Les barres de boutons ne doivent pas garder l'app ouverte une fois la fenêtre principale fermée.
  win.on('closed', () => app.quit());
  // Les liens externes s'ouvrent dans le navigateur, jamais dans l'app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

mirror.on('started', e => win && win.webContents.send(e.app ? 'apps:state' : 'mirror:state', { ...e, running: true }));
mirror.on('stopped', e => win && win.webContents.send(e.app ? 'apps:state' : 'mirror:state', { ...e, running: false }));

// Chaque handler renvoie { ok, data } ou { ok:false, error } pour un affichage simple côté interface.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
}

// ---------- Écran du téléphone sans débogage (Ma Voix Compagnon : capture + accessibilité) ----------
const ecranWindows = new Map(); // serial -> BrowserWindow
const ECRAN_CMDS = new Set(['ecran.demarrer', 'ecran.arreter', 'ecran.etat', 'ecran.toucher', 'ecran.glisser',
  'ecran.bouton', 'ecran.texte', 'ecran.effacer', 'ecran.entree']);

function ecranEvent(serial, event, data) {
  const w = ecranWindows.get(serial);
  if (w && !w.isDestroyed()) w.webContents.send('ecran:event', { event, data });
}

function openEcran(serial, title) {
  const old = ecranWindows.get(serial);
  if (old && !old.isDestroyed()) { old.show(); old.focus(); return; }
  const area = screen.getPrimaryDisplay().workArea;
  const w = new BrowserWindow({
    width: Math.min(560, area.width), height: Math.min(area.height, 1000),
    minWidth: 360, minHeight: 480, backgroundColor: '#0b1220', autoHideMenuBar: true,
    title: title ? `Écran — ${title}` : 'Écran du téléphone',
    webPreferences: { preload: path.join(__dirname, 'ecran-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  ecranWindows.set(serial, w);
  w.loadFile(path.join(__dirname, 'renderer', 'ecran.html'), { query: { serial } });
  w.on('closed', () => {
    if (ecranWindows.get(serial) === w) ecranWindows.delete(serial);
    const link = links.get(serial);
    if (link && link.connected) link.request('ecran.arreter', {}).catch(() => {});
  });
}

handle('ecran:open', (serial, title) => openEcran(serial, title));
ipcMain.handle('ecran:cmd', async (e, serial, cmd, params) => {
  try {
    const w = ecranWindows.get(serial);
    if (!w || w.webContents !== e.sender) throw new Error('Fenêtre inconnue');
    if (!ECRAN_CMDS.has(cmd)) throw new Error('Commande refusée');
    return { ok: true, data: await getLink(serial).request(cmd, params || {}, 15000) };
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('tools:status', () => ({ adb: mirror.adbPath, scrcpy: mirror.scrcpyPath }));
handle('devices:list', async () => {
  const list = await adb.listDevices();
  // Tout téléphone relié en Wi‑Fi adb est mémorisé, quel que soit le chemin (« Passer en Wi‑Fi » réussi
  // au 2e essai, connexion déjà ouverte…) : sinon, après un redémarrage du PC, rien à rappeler.
  if (MODES.wifiAdb) {
    const known = store.adbHosts();
    for (const h of adb.tcpipHosts(list)) if (!known.includes(h)) try { store.addAdbHost(h); } catch { /* disque plein ? */ }
  }
  return list;
});
handle('device:info', serial => adb.deviceInfo(serial));
const rememberAdbHost = out => {
  const m = /(\d{1,3}(?:\.\d{1,3}){3}:\d{1,5})/.exec(out || '');
  if (m) store.addAdbHost(m[1]);
  return out;
};
handle('device:wifi', async serial => rememberAdbHost(await adb.switchToWifi(serial)));
handle('device:connect', async host => rememberAdbHost(await adb.connect(host)));
handle('device:pair', (host, code) => { requireMode('wifiPair', "L'association sans fil avec un code"); return adb.pair(host, code); });
let manualDisconnectAt = 0;
handle('device:disconnect', serial => { store.removeAdbHost(serial); manualDisconnectAt = Date.now(); return adb.disconnect(serial); });
handle('device:key', (serial, name) => adb.key(serial, name));

handle('companion:connect', serial => getLink(serial).connect());
handle('companion:disconnect', serial => getLink(serial).close());
handle('companion:status', serial => {
  const l = links.get(serial);
  return { connected: !!(l && l.connected), info: l ? l.info : null, apk: !!findApk() };
});
const ALLOWED = new Set(['permissions', 'sms.threads', 'sms.messages', 'sms.send', 'calls.log', 'call.dial',
  'call.answer', 'call.end', 'notif.list', 'notif.dismiss', 'notif.reply', 'notif.action',
  'photos.list', 'photos.thumb', 'phone.ring', 'phone.stopRing', 'status', 'contacts.list', 'apps.icons']);
// Contacts du téléphone : par l'app compagnon ; si elle est trop ancienne et que le téléphone est relié par adb, lecture directe.
handle('contacts:list', async serial => {
  try {
    return await getLink(serial).request('contacts.list', {});
  } catch (err) {
    if (/^(bt|net):/.test(serial)) throw err;
    return adb.contacts(serial);
  }
});
// Modifier les contacts : seulement par l'app compagnon (version 5 ou plus).
const cleanNumbers = numbers => (Array.isArray(numbers) ? numbers : [])
  .map(n => String(n).trim().slice(0, 40)).filter(Boolean).slice(0, 20);
const cleanName = name => String(name || '').trim().slice(0, 120);
handle('contacts:add', (serial, name, numbers) => {
  const c = { name: cleanName(name), numbers: cleanNumbers(numbers) };
  if (!c.name && !c.numbers.length) throw new Error('Indique un nom ou un numéro');
  return getLink(serial).request('contacts.add', c);
});
// Modifier et supprimer : l'app compagnon (version 7 ou plus) revérifie chaque fiche brute
// (appartenance, nom attendu, non supprimée) avant de toucher quoi que ce soit.
function contactTarget(id, expectName, raws) {
  if (!Number.isSafeInteger(id) || id < 0) throw new Error('Contact inconnu');
  const name = String(expectName || '');
  if (!name) throw new Error('Contact inconnu');
  const list = Array.isArray(raws) ? raws : [];
  if (!list.length || list.length > 5 || !list.every(r => Number.isSafeInteger(r) && r >= 0)) {
    throw new Error('Mets à jour Ma Voix Compagnon pour modifier les contacts');
  }
  // « contactId » et jamais « id » : « id » est le numéro de la requête vers le compagnon.
  return { contactId: id, expectName: name, raws: list };
}
handle('contacts:update', (serial, id, expectName, raws, name, numbers) => {
  const c = { ...contactTarget(id, expectName, raws), name: cleanName(name), numbers: cleanNumbers(numbers) };
  if (!c.name && !c.numbers.length) throw new Error('Indique un nom ou un numéro');
  return getLink(serial).request('contacts.update', c);
});
// Avant de supprimer, Ma Voix Mobile garde une copie du contact dans sa corbeille (restaurable).
handle('contacts:delete', async (serial, id, expectName, raws) => {
  const t = contactTarget(id, expectName, raws);
  const list = await getLink(serial).request('contacts.list', {});
  const c = (Array.isArray(list) ? list : []).find(x => x.id === t.contactId && x.name === t.expectName);
  if (!c) throw new Error('Ce contact a changé sur le téléphone : rouvre sa fiche');
  const key = store.addContactTrash({ name: c.name, numbers: c.numbers || [], starred: !!c.starred, phoneSerial: serial });
  try {
    return await getLink(serial).request('contacts.delete', t);
  } catch (err) {
    store.removeContactTrash([key]);
    throw err;
  }
});

handle('companion:request', (serial, cmd, params) => {
  if (!ALLOWED.has(cmd)) throw new Error('Commande non autorisée');
  return getLink(serial).request(cmd, params || {});
});
// ---------- Bluetooth ----------
handle('bt:available', () => MODES.bluetooth && bluetooth.available());
handle('bt:ports', () => { requireMode('bluetooth', 'Le Bluetooth'); return bluetooth.listPorts(); });
handle('bt:phones', () => store.phones());
handle('bt:forget', id => { store.forget(id); return store.phones(); });
handle('bt:connect', async (phoneId, portPath) => {
  requireMode('bluetooth', 'Le Bluetooth');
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

// ---------- Autour de moi : Ma Voix Compagnon sur le même Wi‑Fi ----------
const seen = new Map(); // id -> { id, name, host, port, at }

async function scanLan() {
  const found = await discover();
  const now = Date.now();
  for (const f of found) seen.set(f.id, { ...f, at: now });
  return found;
}

function directChanged() { send('direct:changed', null); }

function newLanLink(id, host, port, key) {
  const link = new LanLink(`net:${id}`, { host, port, key });
  wireLink(link);
  link.on('state', st => {
    if (st.connected) return;
    if (links.get(link.serial) === link) links.delete(link.serial);
    directChanged();
  });
  return link;
}

const connecting = new Map(); // id -> promise

/** Reconnexion à un téléphone déjà relié à ce PC. */
function connectLan(id) {
  if (!MODES.lan && !MODES.lanReconnect) return Promise.reject(new Error('La liaison « Autour de moi » est désactivée dans cette version de Ma Voix Mobile.'));
  if (connecting.has(id)) return connecting.get(id);
  const p = (async () => {
    const existing = links.get(`net:${id}`);
    if (existing && existing.connected) return existing.info;
    const phone = store.phone(id);
    if (!phone || !phone.key) throw new Error("Ce téléphone n'est pas encore relié à ce PC.");
    const where = seen.get(id) || (phone.lanHost ? { host: phone.lanHost, port: phone.lanPort } : null);
    if (!where) throw new Error('Téléphone introuvable sur le Wi‑Fi. Ouvre Ma Voix Compagnon dessus.');
    const link = newLanLink(id, where.host, where.port, phone.key);
    try {
      await link.connect();
    } catch (err) {
      if (links.get(link.serial) === link) links.delete(link.serial);
      throw err;
    }
    store.setLan(id, where.host, where.port);
    directChanged();
    return link.info;
  })();
  connecting.set(id, p);
  p.finally(() => connecting.delete(id)).catch(() => {});
  return p;
}

let pairing = null;
handle('net:pair', async id => {
  requireMode('lan', 'La liaison « Autour de moi »');
  const where = seen.get(id);
  if (!where) throw new Error('Téléphone introuvable : relance la recherche.');
  if (pairing) { pairing.close(); pairing = null; }
  const old = links.get(`net:${id}`);
  if (old) await old.close();
  const link = newLanLink(id, where.host, where.port, null);
  pairing = link;
  link.on('key', k => {
    try { store.rememberKey(id, k.key, where.name); store.setLan(id, where.host, where.port); } catch { /* disque plein ? */ }
  });
  try {
    await link.pair(`${os.hostname()}`, code => send('net:code', { id, code }));
  } catch (err) {
    if (links.get(link.serial) === link) links.delete(link.serial);
    throw err;
  } finally {
    if (pairing === link) pairing = null;
  }
  directChanged();
  return { serial: link.serial, name: where.name };
});
handle('net:cancelPair', async () => { if (pairing) { const l = pairing; pairing = null; await l.close(); links.delete(l.serial); } });
handle('net:connect', async id => { await connectLan(id); return { serial: `net:${id}` }; });
handle('net:forget', async id => {
  const l = links.get(`net:${id}`);
  if (l) await l.close();
  store.forget(id);
  directChanged();
});

/** Tout ce qu'on trouve autour : Ma Voix Compagnon en Wi‑Fi et débogage sans fil déjà associé. */
handle('nearby:scan', async () => {
  const [lan, mdns] = await Promise.all([
    MODES.lan ? scanLan().catch(() => []) : [],
    MODES.wifiPair ? adb.mdnsServices().catch(() => []) : [],
  ]);
  const viaAdb = new Set(adbPhones.values());
  const phones = lan.map(p => {
    const known = store.phone(p.id);
    const link = links.get(`net:${p.id}`);
    return {
      id: p.id,
      name: p.name,
      host: p.host,
      known: !!(known && known.key),
      connected: !!(link && link.connected) || viaAdb.has(p.id),
    };
  });
  const adbWifi = mdns.filter(s => s.type.startsWith('_adb-tls-connect'));
  return { phones, adb: adbWifi };
});

// Reconnexion automatique, en fond, des téléphones déjà reliés.
const lastTry = new Map();
// Après un redémarrage du PC, adb a oublié les téléphones en Wi‑Fi : on les rappelle tout seul.
const lastAdbTry = new Map();
async function reconnectAdbWifi() {
  const hosts = store.adbHosts();
  // Débogage sans fil (Android 11+) déjà associé : le port change à chaque fois, on le retrouve sur le réseau.
  // (sauf juste après une déconnexion volontaire, pour ne pas reconnecter aussitôt)
  // (seulement si l'association sans fil est active : sinon, uniquement les adresses obtenues après le câble)
  if (MODES.wifiPair && Date.now() - manualDisconnectAt > 10 * 60000) try {
    for (const svc of await adb.mdnsServices()) {
      if (svc.type.startsWith('_adb-tls-connect') && !hosts.includes(svc.address)) hosts.push(svc.address);
    }
  } catch { /* pas de recherche réseau */ }
  if (!hosts.length) return;
  let present;
  try { present = new Set((await adb.listDevices()).map(d => d.serial)); } catch { return; }
  for (const h of hosts) {
    if (present.has(h) || Date.now() - (lastAdbTry.get(h) || 0) < 30000) continue;
    lastAdbTry.set(h, Date.now());
    adb.connect(h).catch(() => {});
  }
}

async function autoConnect() {
  if (MODES.wifiAdb) reconnectAdbWifi().catch(() => {});
  // Reconnexion Wi‑Fi directe (Ma Voix Compagnon) seulement si « Autour de moi » est actif.
  // (Le Bluetooth ne se reconnecte jamais tout seul : il faut le choisir dans « Ajouter un téléphone ».)
  if (!MODES.lan && !MODES.lanReconnect) return;
  await scanLan().catch(() => []);
  const viaAdb = new Set(adbPhones.values());
  for (const p of store.phones()) {
    if (!p.hasKey || viaAdb.has(p.id) || connecting.has(p.id)) continue;
    const l = links.get(`net:${p.id}`);
    if (l && l.connected) continue;
    const s = seen.get(p.id);
    const fresh = s && Date.now() - s.at < 30000;
    // Pas vu dans la recherche : on tente quand même la dernière adresse, mais rarement.
    if (!fresh && Date.now() - (lastTry.get(p.id) || 0) < 60000) continue;
    if (!fresh && !p.lanHost) continue;
    lastTry.set(p.id, Date.now());
    connectLan(p.id).catch(() => {});
  }
}

handle('direct:linked', () => [...links.values()]
  .filter(l => l.connected && ((MODES.bluetooth && l instanceof BluetoothLink) || ((MODES.lan || MODES.lanReconnect) && l instanceof LanLink)))
  .map(l => {
    const bt = l instanceof BluetoothLink;
    const id = l.serial.slice(bt ? 3 : 4);
    const phone = store.phone(id) || {};
    return { serial: l.serial, kind: bt ? 'bt' : 'net', name: phone.name || 'Téléphone', detail: bt ? l.path : l.host };
  }));

const APK_URL = 'https://github.com/Mika3411/mobil/releases/latest/download/companion.apk';
handle('app:downloadQr', async () => ({
  url: APK_URL,
  dataUrl: await QRCode.toDataURL(APK_URL, { margin: 1, width: 220, color: { dark: '#000000', light: '#ffffff' } }),
}));

// ---------- Wi‑Fi : QR code et découverte ----------
let qr = null;
handle('qr:start', async () => {
  requireMode('wifiPair', "L'association par QR code");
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
handle('wifi:discover', async () => (MODES.wifiPair ? await adb.mdnsServices() : [])
  .filter(s => s.type.startsWith('_adb-tls-connect')));

// ---------- démarrer Ma Voix Mobile avec Windows ----------
// L'exe portable se décompresse dans un dossier temporaire à chaque lancement : c'est le fichier .exe
// d'origine (PORTABLE_EXECUTABLE_FILE) qu'il faut lancer au démarrage, jamais process.execPath.
function autostartTarget() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return null;
  if (process.env.PORTABLE_EXECUTABLE_FILE) return process.env.PORTABLE_EXECUTABLE_FILE;
  return app.isPackaged ? process.execPath : null;
}
handle('autostart:get', () => {
  const exe = autostartTarget();
  if (!exe) return { available: false, enabled: false, exe: null };
  const s = app.getLoginItemSettings({ path: exe });
  return { available: true, enabled: !!s.openAtLogin, exe };
});
handle('autostart:set', on => {
  const exe = autostartTarget();
  if (!exe) throw new Error("Disponible avec Ma Voix Mobile installé (fichier Ma-Voix-Mobile.exe), pas en mode développement");
  app.setLoginItemSettings({ openAtLogin: !!on, path: exe, args: [] });
  return !!app.getLoginItemSettings({ path: exe }).openAtLogin;
});

// Aide à l'appairage : ouvre l'écran « Options pour les développeurs » du téléphone branché.
handle('device:devSettings', async () => {
  const d = (await adb.listDevices()).find(x => x.state === 'device');
  if (!d) throw new Error('aucun téléphone autorisé par câble ou Wi‑Fi adb pour l\'instant');
  await adb.run(['shell', 'am start -a android.settings.APPLICATION_DEVELOPMENT_SETTINGS'], { serial: d.serial });
  return d.model || d.serial;
});

handle('window:focus', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

// ---------- notifications Windows et sonnerie des appels ----------
const toasts = new Map(); // id -> Notification (gardée, sinon le clic est perdu)
function focusMain() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
handle('notify:show', o => {
  if (!Notification.isSupported()) return false;
  let icon;
  try { icon = o.icon ? nativeImage.createFromDataURL(`data:image/png;base64,${o.icon}`) : undefined; } catch { icon = undefined; }
  if (!icon || icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png'));
  const n = new Notification({
    title: String(o.title || 'Ma Voix Mobile').slice(0, 120),
    body: String(o.body || '').slice(0, 250),
    icon, silent: !!o.silent,
  });
  const id = String(o.id);
  n.on('click', () => { focusMain(); send('notify:click', id); });
  n.on('close', () => { if (toasts.get(id) === n) toasts.delete(id); });
  toasts.set(id, n);
  // Pas plus de 30 notifications gardées en mémoire.
  if (toasts.size > 30) toasts.delete(toasts.keys().next().value);
  n.show();
  return true;
});

// Windows affiche « Ma Voix Mobile » et son logo dans la notification s'il trouve un raccourci
// du menu Démarrer portant le même identifiant d'appli : on le crée (ou le met à jour) au lancement.
function ensureStartMenuShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Ma Voix Mobile.lnk');
    let cur = null;
    try { cur = shell.readShortcutLink(lnk); } catch { /* absent */ }
    if (cur && cur.target === exe && cur.appUserModelId === 'app.mobil.desktop') return;
    shell.writeShortcutLink(lnk, cur ? 'replace' : 'create', {
      target: exe, appUserModelId: 'app.mobil.desktop', icon: exe, iconIndex: 0, description: 'Ma Voix Mobile',
    });
  } catch (err) { console.error('Raccourci du menu Démarrer :', err.message); }
}

// Grande bannière d'appel : petite fenêtre toujours au premier plan, qui ne prend pas le focus
// (on peut continuer à écrire ailleurs), visible même Ma Voix Mobile réduit.
let ringWin = null, ringInfo = null;
function ringBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  const width = Math.min(960, wa.width - 40), height = 250;
  return { x: wa.x + Math.round((wa.width - width) / 2), y: wa.y + 20, width, height };
}
handle('ring:show', info => {
  ringInfo = info;
  if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
  if (ringWin && !ringWin.isDestroyed()) { ringWin.webContents.send('ring:info', info); ringWin.showInactive(); return true; }
  ringWin = new BrowserWindow({
    ...ringBounds(), frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, backgroundColor: '#05070a', title: 'Appel – Ma Voix Mobile',
    webPreferences: {
      preload: path.join(__dirname, 'ring-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  ringWin.setAlwaysOnTop(true, 'screen-saver');
  ringWin.loadFile(path.join(__dirname, 'renderer', 'ring.html'));
  ringWin.webContents.on('did-finish-load', () => { if (ringInfo) ringWin.webContents.send('ring:info', ringInfo); });
  ringWin.once('ready-to-show', () => ringWin.showInactive());
  ringWin.on('closed', () => { ringWin = null; });
  return true;
});
handle('ring:hide', () => {
  ringInfo = null;
  if (win && !win.isDestroyed()) win.flashFrame(false);
  if (ringWin && !ringWin.isDestroyed()) ringWin.close();
  return true;
});
ipcMain.on('ring:action', (e, action) => {
  if (!ringWin || e.sender !== ringWin.webContents) return;
  if (action === 'open') focusMain();
  send('ring:action', String(action));
});

// ---------- barre de boutons à côté de l'écran du téléphone ----------
// Taille de la barre : grands boutons par défaut, la barre envoie la taille choisie dans « Accessibilité ».
let TOOLBAR_W = 92;
let TOOLBAR_H_MAX = 13 * 72 + 16; // 13 gros boutons de 64 px (barre de l'écran complet)
const toolbarHeight = () => screen.getPrimaryDisplay().workArea.height - 40;
const HINT_W = 250; // place prise à droite par la bulle d'aide au survol
const toolbars = new Map(); // serial -> BrowserWindow
const followers = new Map(); // serial -> suivi de la fenêtre scrcpy

/** Place l'écran du téléphone au centre et garde la place de la barre à sa droite. */
const mirrorRatio = new Map(); // serial -> largeur/hauteur de l'écran du téléphone (portrait)
const mirrorLandscape = new Map(); // serial -> téléphone affiché en paysage

async function mirrorLayout(serial, maxSize) {
  const area = screen.getPrimaryDisplay().workArea;
  let size = null;
  try { size = await adb.screenSize(serial); } catch { /* taille inconnue */ }
  const ratio = size && size.width && size.height ? Math.min(size.width, size.height) / Math.max(size.width, size.height) : 0.46;
  let h = area.height - 90;
  if (maxSize > 0) h = Math.min(h, maxSize);
  mirrorRatio.set(serial, ratio);
  adb.currentRotation(serial).then(r => mirrorLandscape.set(serial, r === 1 || r === 3), () => {});
  const w = Math.round(h * ratio);
  const x = area.x + Math.round((area.width - w - TOOLBAR_W - 24) / 2);
  const y = area.y + 40;
  return { windowX: x, windowY: y, windowHeight: h, toolbarX: x + w, toolbarY: y };
}

function openToolbar(serial, x, y) {
  closeToolbar(serial);
  const t = new BrowserWindow({
    x, y, width: TOOLBAR_W, height: toolbarHeight(),
    frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, transparent: true, backgroundColor: '#00000000', show: false,
    webPreferences: {
      preload: path.join(__dirname, 'toolbar-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      additionalArguments: [`--mobil-serial=${serial}`],
    },
  });
  t.loadFile(path.join(__dirname, 'renderer', 'toolbar.html'));
  // macOS : la barre doit rester visible même quand la fenêtre du téléphone passe en plein écran.
  if (process.platform === 'darwin') t.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  t.once('ready-to-show', () => t.showInactive());
  t.on('closed', () => { if (toolbars.get(serial) === t) toolbars.delete(serial); });
  toolbars.set(serial, t);
  attachToolbar(serial, t);
}

/** Garde la barre collée au bord droit de la fenêtre du téléphone, même quand on la déplace. */
/**
 * Où mettre la barre par rapport à la fenêtre du téléphone (d, en DIP) :
 * 1. fenêtre agrandie ou plein écran avec bandes noires : dans la fenêtre, juste à droite de l'image ;
 * 2. sinon à l'extérieur à droite, 3. à l'extérieur à gauche, 4. dans la fenêtre contre le bord droit.
 * Toujours entièrement visible sur l'écran qui contient la fenêtre (barre des tâches comprise en plein écran).
 */
const toolbarHeights = new WeakMap(); // fenêtre de barre -> hauteur voulue

function toolbarPlace(d, ratio, landscape = false, wantH = TOOLBAR_H_MAX) {
  const disp = screen.getDisplayMatching({ x: Math.round(d.x), y: Math.round(d.y), width: Math.max(1, Math.round(d.width)), height: Math.max(1, Math.round(d.height)) });
  const full = d.width >= disp.bounds.width - 2 && d.height >= disp.bounds.height - 2;
  const area = full ? disp.bounds : disp.workArea;
  const W = TOOLBAR_W, gap = 8;
  const height = Math.min(wantH, area.height - 16);
  const right = area.x + area.width, bottom = area.y + area.height;
  const imgH = Math.max(0, d.height - (full ? 0 : 32));
  // Téléphone tourné en paysage : l'image est plus large que haute.
  // Rotation faite sur le téléphone lui-même : une fenêtre normale plus large que haute est en paysage.
  const wide = landscape || (!full && d.width < area.width - 40 && d.width > d.height * 1.2);
  const imgW = Math.round(imgH * (wide ? 1 / ratio : ratio));
  let x;
  if (d.width - imgW >= 2 * (W + gap * 2)) x = d.x + (d.width + imgW) / 2 + gap; // bandes noires : à côté de l'image
  else if (d.x + d.width + W <= right) x = d.x + d.width; // dehors à droite
  else if (d.x - W >= area.x) x = d.x - W; // dehors à gauche
  else x = Math.min(d.x + d.width, right) - W - gap; // dedans, contre le bord droit
  x = Math.max(area.x, Math.min(Math.round(x), right - W));
  let y = Math.max(area.y + 8, Math.round(d.y + (full ? 8 : 40)));
  y = Math.min(y, bottom - height);
  return { x, y, height };
}

function attachToolbar(serial, t) {
  const h = t.getNativeWindowHandle();
  const hwnd = h.length >= 8 ? h.readBigUInt64LE(0).toString() : h.readUInt32LE(0).toString();
  const f = followWindow(mirror.pid(serial), hwnd);
  followers.set(serial, f);
  f.on('rect', r => {
    if (t.isDestroyed()) return;
    if (r.minimized || r.width <= 0) { t.hide(); return; }
    const d = process.platform === 'win32' ? screen.screenToDipRect(null, r) : r;
    const isApp = String(serial).includes('#');
    const p = toolbarPlace(d, mirrorRatio.get(String(serial).split('#')[0]) || 0.46, !isApp && mirrorLandscape.get(serial) === true, toolbarHeights.get(t) || TOOLBAR_H_MAX);
    t.setBounds({ x: p.x, y: p.y, width: t.getBounds().width, height: p.height });
    // Au-dessus même d'une fenêtre scrcpy en plein écran.
    if (r.foreground) t.setAlwaysOnTop(true, 'screen-saver'); else t.setAlwaysOnTop(false);
    if (!t.isVisible()) t.showInactive();
    if (r.foreground) t.moveTop();
  });
  f.on('log', m => console.error('[barre]', m.trim()));
}

function closeToolbar(serial) {
  const f = followers.get(serial);
  followers.delete(serial);
  if (f) f.stop();
  const t = toolbars.get(serial);
  toolbars.delete(serial);
  if (t && !t.isDestroyed()) t.close();
}

mirror.on('stopped', e => closeToolbar(e.key || e.serial));

// La bulle d'aide s'affiche à droite de la barre : on élargit la fenêtre le temps du survol.
ipcMain.on('toolbar:hint', (e, on) => {
  const t = BrowserWindow.fromWebContents(e.sender);
  if (!t || t.isDestroyed() || ![...toolbars.values()].includes(t)) return;
  const b = t.getBounds();
  const width = on ? TOOLBAR_W + HINT_W : TOOLBAR_W;
  if (b.width !== width) t.setBounds({ x: b.x, y: b.y, width, height: b.height });
});

ipcMain.on('toolbar:size', (e, width, height) => {
  const t = BrowserWindow.fromWebContents(e.sender);
  if (!t || t.isDestroyed() || ![...toolbars.values()].includes(t)) return;
  if (!(width >= 48 && width <= 200 && height >= 200 && height <= 2000)) return;
  TOOLBAR_W = Math.round(width);
  // Hauteur propre à chaque barre : celle d'une app seule a moins de boutons.
  toolbarHeights.set(t, Math.round(height));
  for (const b of toolbars.values()) {
    if (b.isDestroyed()) continue;
    const r = b.getBounds();
    b.setBounds({ x: r.x, y: r.y, width: TOOLBAR_W, height: Math.min(toolbarHeights.get(b) || TOOLBAR_H_MAX, toolbarHeight()) });
  }
});

handle('mirror:start', async (serial, opts, title) => {
  const o = { ...opts };
  if (o.record) {
    const dir = app.getPath('videos');
    o.recordPath = path.join(dir, `Mobil-${stamp()}.mp4`);
  }
  const layout = await mirrorLayout(serial, Number(o.maxSize) || 0);
  Object.assign(o, { windowX: layout.windowX, windowY: layout.windowY, windowHeight: layout.windowHeight });
  const started = mirror.start(serial, o, title);
  if (started) openToolbar(serial, layout.toolbarX, layout.toolbarY);
  return started;
});

// Boutons de la barre : mêmes actions que les raccourcis de la fenêtre principale.
// Chaque fenêtre a sa barre : « key » vaut le numéro du téléphone (écran complet) ou « numéro#paquet » (app seule,
// sur son écran virtuel : les touches, le défilement et « Accueil » visent alors cet écran).
const TOOLBAR_ACTIONS = new Set(['back', 'home', 'recents', 'voldown', 'volup', 'power', 'ring', 'stopRing', 'shot', 'rotate', 'scrollUp', 'scrollDown', 'close', 'write']);
handle('toolbar:action', async (key, action) => {
  if (!TOOLBAR_ACTIONS.has(action) || !mirror.running().includes(key)) throw new Error('Action impossible');
  if (action === 'close') return mirror.stop(key);
  if (action === 'write') return openWriter(key);
  const [serial, appPkg] = String(key).split('#');
  if (appPkg) {
    const did = mirror.displayId(key);
    if (!did) throw new Error("L'écran de l'app n'est pas encore prêt");
    if (action === 'scrollUp') return adb.scroll(serial, 'up', did);
    if (action === 'scrollDown') return adb.scroll(serial, 'down', did);
    if (action === 'home') return adb.relaunchApp(serial, appPkg, did);
    if (['back', 'voldown', 'volup', 'recents'].includes(action)) return adb.key(serial, action === 'recents' ? 'back' : action, did);
    if (action === 'rotate' || action === 'shot' || action === 'power') throw new Error('Pas disponible dans la fenêtre d\'une app seule');
  }
  if (action === 'rotate') {
    const r = await adb.rotate(serial);
    mirrorLandscape.set(serial, r === 'paysage');
    return r;
  }
  if (action === 'scrollUp') return adb.scroll(serial, 'up');
  if (action === 'scrollDown') return adb.scroll(serial, 'down');
  if (action === 'shot') {
    const dir = path.join(app.getPath('pictures'), 'Mobil');
    fs.mkdirSync(dir, { recursive: true });
    const out = await adb.screenshot(serial, path.join(dir, `capture-${stamp()}.png`));
    shell.showItemInFolder(out);
    return out;
  }
  if (action === 'ring') {
    const l = links.get(serial);
    if (!l || !l.connected) throw new Error("Faire sonner demande l'app Ma Voix Compagnon reliée");
    return l.request('phone.ring');
  }
  if (action === 'stopRing') {
    const l = links.get(serial);
    return l && l.connected ? l.request('phone.stopRing') : null;
  }
  return adb.key(serial, action);
});
// ---------- « ✍ Écrire » : une vraie zone de texte du PC, collée ensuite dans le champ actif du téléphone ----------
const { typeText } = require('./src/typing');
const writers = new Map(); // key -> BrowserWindow
function openWriter(key) {
  const old = writers.get(key);
  if (old && !old.isDestroyed()) { old.show(); old.focus(); return true; }
  const area = screen.getPrimaryDisplay().workArea;
  const w = new BrowserWindow({
    width: 720, height: 380, x: area.x + Math.round((area.width - 720) / 2), y: area.y + area.height - 420,
    title: 'Écrire au téléphone', alwaysOnTop: true, minimizable: false, maximizable: false, fullscreenable: false,
    backgroundColor: '#10131b', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'writer-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  w.loadFile(path.join(__dirname, 'renderer', 'writer.html'));
  w.on('closed', () => { if (writers.get(key) === w) writers.delete(key); });
  writers.set(key, w);
  return true;
}
const writerKey = sender => { for (const [k, w] of writers) if (!w.isDestroyed() && w.webContents === sender) return k; return null; };
ipcMain.handle('writer:send', async (e, text) => {
  try {
    const key = writerKey(e.sender);
    if (!key || !mirror.running().includes(key)) throw new Error("La fenêtre du téléphone n'est plus ouverte");
    const t = String(text).slice(0, 5000);
    if (!t) throw new Error('Rien à envoyer');
    const serial = key.split('#')[0];
    // Les accents et emojis passent par le presse-papiers du téléphone (Ma Voix Compagnon), s'il le permet.
    const setClipboard = v => getLink(serial).request('clipboard.set', { text: v });
    const r = await typeText((args, o) => adb.run(args, o), serial, mirror.displayId(key), t, setClipboard);
    return { ok: true, degraded: r.degraded };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('writer:key', async (e, name) => {
  try {
    const key = writerKey(e.sender);
    if (!key || !mirror.running().includes(key)) throw new Error("La fenêtre du téléphone n'est plus ouverte");
    const code = { enter: 'KEYCODE_ENTER', del: 'KEYCODE_DEL' }[name];
    if (!code) throw new Error('Touche inconnue');
    const did = mirror.displayId(key);
    await adb.run(['shell', 'input', ...(did > 0 ? ['-d', String(did)] : []), 'keyevent', code], { serial: key.split('#')[0] });
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});
mirror.on('stopped', e => { const w = writers.get(e.key || e.serial); if (w && !w.isDestroyed()) w.close(); });

handle('mirror:stop', serial => mirror.stop(serial));
handle('mirror:running', () => mirror.running().filter(k => !k.includes('#')));

// ---------- applications : une seule app sur un écran virtuel, le téléphone reste libre ----------
const appsCache = new Map(); // serial -> [{ label, pkg, system }]
const appsLib = require('./src/apps');
// Toutes les applications du tiroir (lanceur Android), avec leur vrai nom :
// Ma Voix Compagnon (apps.labels) d'abord, puis scrcpy, sinon un nom tiré du paquet.
async function listAllApps(serial) {
  let pkgs = [];
  try {
    pkgs = appsLib.parseLauncherActivities(await adb.run(['shell', 'cmd', 'package', 'query-activities', '--brief',
      '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER'], { serial, timeout: 30000 }));
  } catch { /* repli sur scrcpy ci-dessous */ }
  let scrcpyApps = [];
  try { scrcpyApps = await mirror.listApps(serial); } catch { /* facultatif */ }
  if (!pkgs.length) return scrcpyApps;
  const labels = {};
  for (const a of scrcpyApps) labels[a.pkg] = a.label;
  try {
    for (let i = 0; i < pkgs.length; i += 400) {
      const got = await getLink(serial).request('apps.labels', { packages: pkgs.slice(i, i + 400) });
      for (const [pkg, label] of Object.entries(got || {})) if (label) labels[pkg] = label;
    }
  } catch { /* compagnon absent ou ancien : noms scrcpy / paquet */ }
  let userPkgs = null;
  try {
    const out = await adb.run(['shell', 'pm', 'list', 'packages', '-3'], { serial });
    userPkgs = new Set(String(out).split(/\r?\n/).map(l => l.replace(/^package:/, '').trim()).filter(Boolean));
  } catch { /* facultatif */ }
  return appsLib.buildAppList(pkgs, labels, userPkgs);
}

handle('apps:list', async (serial, force) => {
  if (force || !appsCache.has(serial)) appsCache.set(serial, await listAllApps(serial));
  return appsCache.get(serial);
});
handle('apps:open', (serial, pkg, label) => {
  const known = (appsCache.get(serial) || []).find(a => a.pkg === pkg);
  if (!known) throw new Error('Application inconnue');
  const opts = { app: pkg, maxSize: 1600, stayAwake: false };
  const key = `${serial}#${pkg}`;
  const started = mirror.start(serial, opts, String(label || known.label).slice(0, 80), key);
  // La barre de boutons de cette fenêtre ; elle se colle à la fenêtre dès que scrcpy l'a ouverte.
  if (started) { const a = screen.getPrimaryDisplay().workArea; openToolbar(key, a.x + a.width - TOOLBAR_W - 20, a.y + 40); }
  return started;
});
handle('apps:close', (serial, pkg) => mirror.stop(`${serial}#${pkg}`));
handle('apps:write', (serial, pkg) => {
  const key = `${serial}#${pkg}`;
  if (!mirror.running().includes(key)) throw new Error("L'app n'est pas ouverte");
  return openWriter(key);
});
handle('mirror:write', serial => {
  if (!mirror.running().includes(serial)) throw new Error("L'écran du téléphone n'est pas affiché");
  return openWriter(serial);
});
handle('apps:running', serial => mirror.running()
  .filter(k => k.startsWith(`${serial}#`)).map(k => k.slice(serial.length + 1)));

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
// ---------- photos : copie de plusieurs photos et glisser-déposer vers l'Explorateur ----------
const { safeName, uniqueName } = require('./src/photos');
const photoCacheRoot = path.join(app.getPath('temp'), 'mobil-photos');
const photoCache = new Map(); // `${serial}:${id}` -> chemin local (fichier prêt)
const photoFetching = new Map(); // même clé -> promesse en cours

function cleanPhoto(p) {
  const id = Number(p && p.id);
  if (!Number.isSafeInteger(id) || id < 0) throw new Error('Photo inconnue');
  const remote = String((p && p.path) || '');
  return { id, path: /^\/(storage|sdcard)\//.test(remote) && !remote.includes('..') ? remote : '', name: safeName(p && p.name, `photo-${id}.jpg`) };
}

/** Met la photo dans le cache local (original par adb, sinon grande image de l'app compagnon). */
async function fetchPhoto(serial, photo) {
  const p = cleanPhoto(photo);
  const key = `${serial}:${p.id}`;
  const ready = photoCache.get(key);
  if (ready && fs.existsSync(ready)) return ready;
  if (photoFetching.has(key)) return photoFetching.get(key);
  const job = (async () => {
    const dir = path.join(photoCacheRoot, String(p.id));
    fs.mkdirSync(dir, { recursive: true });
    let out;
    if (!/^(bt|net):/.test(serial) && p.path) {
      out = await adb.pullFile(serial, p.path, dir);
    } else {
      const b64 = await getLink(serial).request('photos.thumb', { photoId: p.id, size: 1024 });
      out = path.join(dir, p.name.replace(/\.[^.]*$/, '') + '.jpg');
      fs.writeFileSync(out, Buffer.from(String(b64), 'base64'));
    }
    photoCache.set(key, out);
    return out;
  })();
  photoFetching.set(key, job);
  try { return await job; } finally { photoFetching.delete(key); }
}

handle('photos:fetch', (serial, photo) => fetchPhoto(serial, photo).then(() => true));

handle('photos:copy', async (serial, photos) => {
  const list = (Array.isArray(photos) ? photos : []).slice(0, 500);
  if (!list.length) throw new Error('Aucune photo choisie');
  const def = path.join(app.getPath('pictures'), 'Mobil');
  fs.mkdirSync(def, { recursive: true });
  const r = await dialog.showOpenDialog(win, {
    title: 'Où copier les photos ?', defaultPath: def, buttonLabel: 'Copier ici',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const folder = r.filePaths[0];
  let done = 0;
  const failed = [];
  for (const photo of list) {
    try {
      const src = await fetchPhoto(serial, photo);
      const name = uniqueName(path.basename(src), n => fs.existsSync(path.join(folder, n)));
      fs.copyFileSync(src, path.join(folder, name), fs.constants.COPYFILE_EXCL);
      done++;
    } catch (err) { failed.push(err.message); }
    send('photos:progress', { done, total: list.length });
  }
  shell.openPath(folder);
  return { folder, done, failed: failed.length };
});

// Supprimer : les photos vont dans le dossier Mobil/Corbeille du téléphone (rien n'est effacé). adb seulement.
handle('photos:trash', async (serial, photos) => {
  if (/^(bt|net):/.test(serial)) throw new Error('Supprimer des photos demande le câble ou le Wi‑Fi adb');
  const list = (Array.isArray(photos) ? photos : []).slice(0, 500);
  if (!list.length) throw new Error('Aucune photo choisie');
  const moved = [];
  const failed = [];
  for (const p of list) {
    try {
      await adb.trashPhoto(serial, cleanPhoto(p).path);
      moved.push(Number(p.id));
      photoCache.delete(`${serial}:${Number(p.id)}`);
    } catch (err) { failed.push(err.message); }
    send('photos:progress', { done: moved.length + failed.length, total: list.length, trash: true });
  }
  return { moved, failed, folder: adb.TRASH_DIR.replace(/^\/sdcard\//, '') };
});

// ---------- corbeille : photos (dossier Mobil/Corbeille du téléphone) et contacts (copies gardées par Ma Voix Mobile) ----------
const adbOnly = serial => { if (/^(bt|net):/.test(serial)) throw new Error('La corbeille des photos demande le câble ou le Wi‑Fi adb'); };
const nameList = names => (Array.isArray(names) ? names : []).slice(0, 500).map(String);
handle('trash:photos', serial => { adbOnly(serial); return adb.listTrash(serial); });
handle('trash:thumb', async (serial, name) => {
  adbOnly(serial);
  const dir = path.join(photoCacheRoot, 'corbeille');
  fs.mkdirSync(dir, { recursive: true });
  const local = await adb.pullTrash(serial, name, dir);
  try {
    const img = await nativeImage.createThumbnailFromPath(local, { width: 256, height: 256 });
    return img.isEmpty() ? null : img.toDataURL();
  } catch { return null; }
});
handle('trash:restorePhotos', async (serial, names) => {
  adbOnly(serial);
  const done = [], failed = [];
  for (const n of nameList(names)) {
    try { await adb.restoreTrash(serial, n); done.push(n); } catch (err) { failed.push(err.message); }
  }
  return { done, failed };
});
handle('trash:purgePhotos', async (serial, names) => {
  adbOnly(serial);
  const done = [], failed = [];
  for (const n of nameList(names)) {
    try { await adb.purgeTrash(serial, n); done.push(n); } catch (err) { failed.push(err.message); }
  }
  return { done, failed };
});
handle('trash:contacts', () => store.contactTrash());
handle('trash:restoreContacts', async (serial, keys) => {
  const want = new Set(nameList(keys));
  const done = [], failed = [];
  for (const e of store.contactTrash().filter(x => want.has(x.key))) {
    try {
      await getLink(serial).request('contacts.add', { name: cleanName(e.name), numbers: cleanNumbers(e.numbers) });
      done.push(e.key);
    } catch (err) { failed.push(err.message); }
  }
  store.removeContactTrash(done);
  return { done, failed };
});
handle('trash:purgeContacts', (serial, keys) => { store.removeContactTrash(nameList(keys)); return true; });

// Glisser vers l'Explorateur : seules les photos déjà copiées dans le cache peuvent partir.
ipcMain.on('photos:startDrag', (e, serial, ids) => {
  const files = (Array.isArray(ids) ? ids : []).slice(0, 500)
    .map(id => photoCache.get(`${serial}:${Number(id)}`)).filter(f => f && fs.existsSync(f));
  if (!files.length) return;
  let icon = nativeImage.createFromPath(files[0]);
  icon = icon.isEmpty() ? nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
    : icon.resize({ width: 72 });
  e.sender.startDrag({ files, file: files[0], icon });
});

app.on('will-quit', () => {
  try { fs.rmSync(photoCacheRoot, { recursive: true, force: true }); } catch { /* fichier encore ouvert */ }
});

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

// ---------- raccourcis du bureau : « --mobil-app=<paquet> » ouvre directement une app du téléphone ----------
const PKG_RE = /^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/;
const appArg = argv => {
  const a = (argv || []).find(x => typeof x === 'string' && x.startsWith('--mobil-app='));
  const pkg = a ? a.slice('--mobil-app='.length) : '';
  return PKG_RE.test(pkg) ? pkg : null;
};

/** Ouvre l'app demandée par un raccourci dès qu'un téléphone relié par adb la propose (jusqu'à 1 minute d'attente). */
async function openAppFromShortcut(pkg) {
  for (let i = 0; i < 30; i++) {
    try {
      const devices = (await adb.listDevices()).filter(d => d.state === 'device');
      for (const d of devices) {
        if (!appsCache.has(d.serial)) appsCache.set(d.serial, await mirror.listApps(d.serial));
        const known = appsCache.get(d.serial).find(a => a.pkg === pkg);
        if (!known) continue;
        const key = `${d.serial}#${pkg}`;
        if (!mirror.running().includes(key) && mirror.start(d.serial, { app: pkg, maxSize: 1600 }, known.label, key)) {
          const a = screen.getPrimaryDisplay().workArea;
          openToolbar(key, a.x + a.width - TOOLBAR_W - 20, a.y + 40);
        }
        return;
      }
    } catch { /* téléphone pas encore prêt */ }
    await new Promise(r => setTimeout(r, 2000));
  }
  if (win && !win.isDestroyed()) send('app:toast', { text: "L'application du raccourci n'a pas été trouvée sur le téléphone", err: true });
}

/** Icône Windows (.ico) à partir d'un PNG : un .ico peut contenir directement une image PNG. */
function pngToIco(png) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
  head.writeUInt8(0, 6); head.writeUInt8(0, 7); head.writeUInt8(0, 8); head.writeUInt8(0, 9);
  head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
}

handle('apps:shortcut', (serial, pkg, label, iconPng) => {
  const known = (appsCache.get(serial) || []).find(a => a.pkg === pkg);
  if (!known || !PKG_RE.test(pkg)) throw new Error('Application inconnue');
  const name = safeName(`${String(label || known.label).slice(0, 60)} (téléphone)`, 'Application (téléphone)').replace(/\.(lnk|command)$/i, '');
  if (process.platform === 'darwin') return macShortcut(name, pkg, known.label);
  if (process.platform !== 'win32') throw new Error('Raccourcis disponibles sous Windows et macOS seulement');
  const lnk = path.join(app.getPath('desktop'), `${name}.lnk`);
  let icon = process.execPath;
  if (typeof iconPng === 'string' && /^[A-Za-z0-9+/=]+$/.test(iconPng) && iconPng.length < 400000) {
    const dir = path.join(app.getPath('userData'), 'icones');
    fs.mkdirSync(dir, { recursive: true });
    icon = path.join(dir, `${pkg}.ico`);
    fs.writeFileSync(icon, pngToIco(Buffer.from(iconPng, 'base64')));
  }
  const args = app.isPackaged ? `--mobil-app=${pkg}` : `"${app.getAppPath()}" --mobil-app=${pkg}`;
  const ok = shell.writeShortcutLink(lnk, 'create', {
    target: process.execPath, args, icon, iconIndex: 0,
    description: `Ouvre ${known.label} du téléphone avec Ma Voix Mobile`, cwd: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath(),
  });
  if (!ok) throw new Error('Impossible de créer le raccourci');
  return lnk;
});

/** Raccourcis de Ma Voix Mobile sur le bureau : { paquet: [chemins .lnk] } (seulement ceux qui lancent Ma Voix Mobile). */
// macOS : un petit fichier « .command » sur le Bureau, qui relance Ma Voix Mobile avec l'app demandée.
const MAC_MARK = '# mobil-app=';
function macLaunchLine(pkg) {
  const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  if (app.isPackaged) {
    const bundle = path.resolve(process.execPath, '../../..'); // …/Mobil.app/Contents/MacOS/Mobil -> …/Mobil.app
    return `open -n -a ${q(bundle)} --args --mobil-app=${pkg}`;
  }
  return `${q(process.execPath)} ${q(app.getAppPath())} --mobil-app=${pkg} >/dev/null 2>&1 &`;
}
function macShortcut(name, pkg, label) {
  const file = path.join(app.getPath('desktop'), `${name}.command`);
  const body = `#!/bin/sh\n${MAC_MARK}${pkg}\n# Ouvre ${String(label).replace(/[\r\n]/g, ' ')} du téléphone avec Ma Voix Mobile.\n${macLaunchLine(pkg)}\n` +
    `osascript -e 'tell application "Terminal" to close (every window whose name contains ".command")' >/dev/null 2>&1 &\n`;
  fs.writeFileSync(file, body, { mode: 0o755 });
  return file;
}
function macShortcuts() {
  const out = {};
  const dir = app.getPath('desktop');
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /\.command$/i.test(f)); } catch { return out; }
  for (const f of files) {
    const p = path.join(dir, f);
    try {
      const m = new RegExp(`^${MAC_MARK}([\\w.]+)$`, 'm').exec(fs.readFileSync(p, 'utf8').slice(0, 2000));
      if (m && PKG_RE.test(m[1])) (out[m[1]] = out[m[1]] || []).push(p);
    } catch { /* illisible */ }
  }
  return out;
}

function desktopShortcuts() {
  const out = {};
  if (process.platform === 'darwin') return macShortcuts();
  if (process.platform !== 'win32') return out;
  const dir = app.getPath('desktop');
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /\.lnk$/i.test(f)); } catch { return out; }
  for (const f of files) {
    const p = path.join(dir, f);
    try {
      const l = shell.readShortcutLink(p);
      const m = /--mobil-app=([\w.]+)/.exec(l.args || '');
      if (!m || path.resolve(l.target) !== path.resolve(process.execPath) || !PKG_RE.test(m[1])) continue;
      (out[m[1]] = out[m[1]] || []).push(p);
    } catch { /* pas un raccourci lisible */ }
  }
  return out;
}
handle('apps:shortcuts', () => Object.keys(desktopShortcuts()));
handle('apps:removeShortcut', pkgs => {
  const all = desktopShortcuts();
  let n = 0;
  for (const pkg of (Array.isArray(pkgs) ? pkgs : []).slice(0, 100)) {
    for (const f of all[pkg] || []) { try { fs.unlinkSync(f); n++; } catch { /* déjà supprimé */ } }
  }
  return n;
});

// Désinstaller du téléphone : apps installées par l'utilisateur seulement, une à la fois, résultat par app.
handle('apps:uninstall', async (serial, pkgs) => {
  if (/^(bt|net):/.test(serial)) throw new Error('Désinstaller demande le câble ou le Wi‑Fi adb');
  const results = [];
  for (const pkg of (Array.isArray(pkgs) ? pkgs : []).slice(0, 20)) {
    const label = ((appsCache.get(serial) || []).find(a => a.pkg === pkg) || {}).label || pkg;
    try { await adb.uninstallApp(serial, pkg); results.push({ pkg, label, ok: true }); }
    catch (err) { results.push({ pkg, label, ok: false, error: err.message }); }
  }
  appsCache.delete(serial);
  return results;
});

// Une seule fenêtre Ma Voix Mobile : un raccourci lancé pendant que Ma Voix Mobile tourne lui transmet sa demande.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const pkg = appArg(argv);
    if (pkg) openAppFromShortcut(pkg);
    else if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });
}

// Nom affiché dans les notifications Windows.
if (process.platform === 'win32') app.setAppUserModelId('app.mobil.desktop');
app.whenReady().then(() => {
  // Expose tous les boutons à la commande vocale de Windows (Accès vocal) et aux lecteurs d'écran.
  app.setAccessibilitySupportEnabled(true);
  createWindow();
  ensureStartMenuShortcut();
  startLien();
  startMaVoixBridge();
  setTimeout(autoConnect, 1500);
  setInterval(autoConnect, 12000);
  const pkg = appArg(process.argv);
  if (pkg) openAppFromShortcut(pkg);
});
// ---------- « Relier mes appareils » : le code unique de Ma Voix ----------
// Lecture seule : contacts du profil et abréviations. Jeton et clé chiffrés par Windows (safeStorage).
let lien = null;
function startLien() {
  lien = new Lien({
    file: path.join(app.getPath('userData'), 'lien-mavoix.json'),
    protect: {
      encrypt: s => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('Chiffrement de Windows indisponible');
        return safeStorage.encryptString(s);
      },
      decrypt: b => safeStorage.decryptString(b),
    },
  });
  lien.on('change', () => {
    if (lien.status().linked) fs.rm(leftMarker(), { force: true }, () => {});
    shareWithKeyboard();
    send('lien:state', lien.status());
    for (const w of writers.values()) if (!w.isDestroyed()) w.webContents.send('lien:abbr', lienAbbr());
  });
  const tick = () => lien.sync().catch(() => {});
  // Pas encore relié, mais Ma Voix Clavier l'est sur ce PC : on reprend son lien, sans code à taper.
  // (Sauf si la personne a choisi « Délier » : on ne la relie pas contre son gré.)
  if (!lien.status().linked && keyboardLink() && !fs.existsSync(leftMarker())) setTimeout(() => adoptKeyboard().catch(() => {}), 2000);
  else setTimeout(tick, 3000);
  setInterval(tick, 60000);
  setTimeout(shareWithKeyboard, 4000);
}
// Ma Voix Mobile relié, Ma Voix Clavier installé mais pas relié : on relie aussi le clavier (il relit
// lien.json toutes les 30 s). Une seule fois par profil : si la personne délie ensuite le clavier, on la laisse.
const keyboardSharedFile = () => path.join(app.getPath('userData'), 'lien-clavier-partage.json');
function shareWithKeyboard() {
  try {
    const id = lien && lien.identity();
    if (!id) return;
    const groupe = crypto.createHash('sha256').update(id.id).digest('hex');
    let done = null;
    try { done = JSON.parse(fs.readFileSync(keyboardSharedFile(), 'utf8')).groupe; } catch { /* jamais fait */ }
    if (done === groupe) return;
    const k = keyboardLink();
    if (k) { if (k.id === id.id) fs.writeFileSync(keyboardSharedFile(), JSON.stringify({ groupe })); return; }
    if (!writeKeyboardLink(keyboardLinkFile(), id)) return;
    fs.writeFileSync(keyboardSharedFile(), JSON.stringify({ groupe, at: new Date().toISOString() }));
    send('app:toast', { text: `✓ Ma Voix Clavier relié aussi (${id.profileName})` });
  } catch (err) { console.error('Lien du clavier :', err.message); }
}
// Dictionnaire envoyé aux zones de texte : rien tant que Ma Voix Mobile n'est pas relié.
const lienAbbr = () => (lien && lien.status().linked ? lien.abbreviations() : null);
const leftMarker = () => path.join(app.getPath('userData'), 'lien-mavoix.delie');
const keyboardLinkFile = () => path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'MaVoix', 'ClavierVisuel', 'lien.json');
const keyboardLink = () => readKeyboardLink(keyboardLinkFile());
function adoptKeyboard() {
  const k = keyboardLink();
  if (!k) throw new Error("Ma Voix Clavier n'est pas relié sur ce PC.");
  return lien.adopt(k, 'Ma Voix Clavier');
}
handle('lien:status', () => ({ ...lien.status(), keyboard: keyboardLink() ? keyboardLink().profileName : null }));
handle('lien:fromKeyboard', () => adoptKeyboard());
// Un code copié (dans Ma Voix : « Copier le code ») se colle tout seul.
handle('lien:clipboardCode', () => findCode(clipboard.readText()));
handle('lien:join', async code => {
  try { return await lien.join(String(code || '')); }
  catch (err) { throw new Error(err.code ? err.message : 'Liaison impossible. Vérifie Internet et réessaie.'); }
});
handle('lien:leave', () => {
  lien.leave();
  try { fs.writeFileSync(leftMarker(), new Date().toISOString()); } catch { /* sans importance */ }
  return lien.status();
});
handle('lien:sync', async () => { await lien.sync().catch(() => {}); return lien.status(); });
handle('lien:contacts', () => lien.contacts());
handle('lien:abbr', () => lienAbbr());

// ---------- pont Ma Voix : SMS et appels demandés par Ma Voix (Windows) et Ma Voix Clavier ----------
let bridge = null;
// Dossier commun aux applis Ma Voix du PC (%LOCALAPPDATA%\MaVoix), sinon le dossier de l'app.
function bridgeFile() {
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'MaVoix') : app.getPath('userData');
  return path.join(base, 'Mobile', 'pont.json');
}
// Le téléphone utilisé : le premier relié à l'app compagnon (câble, Wi‑Fi ou Bluetooth).
function bridgePhone() {
  for (const l of links.values()) if (l.connected) return l;
  return null;
}
async function askWebPermission(origin) {
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  const r = await dialog.showMessageBox(win, {
    type: 'question', title: 'Ma Voix Mobile', noLink: true, defaultId: 1, cancelId: 1,
    buttons: ['✓ Autoriser Ma Voix', '✕ Refuser'],
    message: 'Autoriser Ma Voix à envoyer des SMS et à appeler avec ton téléphone ?',
    detail: `Demande venue de ${origin}. Tu n'auras à répondre qu'une fois.`,
  });
  return r.response === 0;
}
async function startMaVoixBridge() {
  try {
    bridge = await startBridge({
      file: bridgeFile(), phone: bridgePhone, askWeb: askWebPermission,
      extraContacts: () => (lien ? lien.contacts().map(c => ({ name: c.name, numbers: c.numbers })) : []),
      lienState: () => (lien ? { linked: lien.status().linked, id: lien.state ? lien.state.id : '', left: fs.existsSync(leftMarker()) } : null),
      onLien: async code => {
        const st = await lien.join(code);
        send('app:toast', { text: `✓ Relié à Ma Voix (${st.profileName})` });
        return { profileName: st.profileName };
      },
      webTokens: { get: o => store.webToken(o), set: (o, t) => store.setWebToken(o, t) },
      onUse: e => send('app:toast', { text: e.kind === 'sms' ? `✓ SMS envoyé à ${e.to} (demandé par Ma Voix)` : `📞 Appel vers ${e.to} (demandé par Ma Voix)` }),
    });
  } catch (err) { console.error('Pont Ma Voix indisponible :', err.message); }
}
handle('pont:status', () => ({ actif: !!bridge, port: bridge ? bridge.port : null, autorises: store.webOrigins() }));
handle('pont:oublier', () => { store.clearWebTokens(); return true; });

app.on('window-all-closed', () => {
  if (ringWin && !ringWin.isDestroyed()) ringWin.destroy();
  if (bridge) bridge.close();
  mirror.stopAll();
  for (const s of [...toolbars.keys()]) closeToolbar(s);
  for (const l of links.values()) l.close();
  app.quit();
});
