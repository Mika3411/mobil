// Fine couche autour d'ADB : liste des appareils, infos, Wi‑Fi, fichiers, touches.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

let ADB = 'adb';
function setAdbPath(p) { ADB = p; }
function getAdbPath() { return ADB; }

const SERIAL_RE = /^[\w.:\-\[\]%]+$/;
const HOST_RE = /^[\w.\-\[\]:%]+$/;

function checkSerial(serial) {
  if (typeof serial !== 'string' || !SERIAL_RE.test(serial)) throw new Error('Appareil invalide');
}

// Met une chaîne entre apostrophes pour le shell du téléphone.
function shQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function run(args, { serial, timeout = 20000, buffer = false } = {}) {
  if (serial) { checkSerial(serial); args = ['-s', serial, ...args]; }
  return new Promise((resolve, reject) => {
    execFile(ADB, args, {
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      encoding: buffer ? 'buffer' : 'utf8',
      windowsHide: true,
      // Découverte Wi‑Fi (mDNS) intégrée à adb, sans Bonjour.
      env: { ...process.env, ADB_MDNS_OPENSCREEN: '1' },
    }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr && stderr.toString().trim()) || err.message;
        if (err.code === 'ENOENT') return reject(new Error("ADB introuvable. Lance « npm run setup » pour l'installer."));
        return reject(new Error(msg));
      }
      resolve(stdout);
    });
  });
}

function parseDevices(out) {
  return out.split(/\r?\n/).slice(1).map(l => l.trim()).filter(Boolean).map(line => {
    const [serial, state, ...rest] = line.split(/\s+/);
    const props = {};
    for (const kv of rest) {
      const i = kv.indexOf(':');
      if (i > 0) props[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return {
      serial,
      state, // device | unauthorized | offline
      model: (props.model || '').replace(/_/g, ' '),
      wifi: /:\d+$/.test(serial) || serial.includes('._adb-tls-connect.'),
    };
  });
}

/** Adresses « ip:port » des téléphones reliés en Wi‑Fi adb (après « Passer en Wi‑Fi »), prêts à l'emploi. */
function tcpipHosts(devices) {
  return devices
    .filter(d => d.state === 'device' && /^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(d.serial))
    .map(d => d.serial);
}

async function listDevices() {
  return parseDevices(await run(['devices', '-l'], { timeout: 8000 }));
}

function parseBattery(out) {
  const level = /level:\s*(\d+)/.exec(out);
  const status = /status:\s*(\d+)/.exec(out);
  return {
    level: level ? Number(level[1]) : null,
    charging: status ? ['2', '5'].includes(status[1]) : false,
  };
}

function parseWlanIp(out) {
  const m = /inet\s+(\d+\.\d+\.\d+\.\d+)/.exec(out);
  return m ? m[1] : null;
}

function parseDf(out) {
  // Dernière ligne de « df -k /sdcard » : Filesystem 1K-blocks Used Available Use% Mounted
  const lines = out.trim().split(/\r?\n/);
  const cols = lines[lines.length - 1].trim().split(/\s+/);
  const total = Number(cols[1]) * 1024, used = Number(cols[2]) * 1024;
  if (!Number.isFinite(total) || !Number.isFinite(used)) return null;
  return { total, used };
}

async function deviceInfo(serial) {
  const sh = cmd => run(['shell', cmd], { serial }).catch(() => '');
  const [manufacturer, model, android, battery, wlan, df] = await Promise.all([
    sh('getprop ro.product.manufacturer'),
    sh('getprop ro.product.model'),
    sh('getprop ro.build.version.release'),
    sh('dumpsys battery'),
    sh('ip -f inet addr show wlan0'),
    sh('df -k /sdcard'),
  ]);
  return {
    serial,
    manufacturer: manufacturer.trim(),
    model: model.trim(),
    android: android.trim(),
    battery: parseBattery(battery),
    ip: parseWlanIp(wlan),
    storage: df ? parseDf(df) : null,
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Passe un appareil branché en USB sur une connexion Wi‑Fi (même réseau requis).
async function switchToWifi(serial) {
  const ip = parseWlanIp(await run(['shell', 'ip -f inet addr show wlan0'], { serial }));
  if (!ip) throw new Error("Le téléphone n'est pas connecté au Wi‑Fi.");
  await run(['tcpip', '5555'], { serial });
  await sleep(2000);
  return connect(`${ip}:5555`);
}

async function connect(host) {
  if (!HOST_RE.test(host)) throw new Error('Adresse invalide');
  const out = await run(['connect', host], { timeout: 15000 });
  if (/cannot|failed|unable/i.test(out)) throw new Error(out.trim());
  return out.trim();
}

// Appairage sans fil Android 11+ (Options développeur > Débogage sans fil > Associer avec un code).
async function pair(host, code) {
  if (!HOST_RE.test(host)) throw new Error('Adresse invalide');
  if (!/^\d{6}$/.test(code)) throw new Error('Le code doit contenir 6 chiffres');
  const out = await run(['pair', host, code], { timeout: 20000 });
  if (!/success/i.test(out)) throw new Error(out.trim() || "Échec de l'appairage");
  return out.trim();
}

async function disconnect(serial) {
  checkSerial(serial);
  return (await run(['disconnect', serial])).trim();
}

// ---------- découverte Wi‑Fi (mDNS) et association par QR code ----------

// « adb mdns services » : nom<TAB>type<TAB>ip:port
function parseMdns(out) {
  return out.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^List of/i.test(l)).map(l => {
    const [name, type, address] = l.split(/\s+/);
    return { name, type: (type || '').replace(/\.$/, ''), address };
  }).filter(s => s.name && s.address && /:\d+$/.test(s.address));
}

async function mdnsServices() {
  return parseMdns(await run(['mdns', 'services'], { timeout: 8000 }));
}

// Texte du QR code attendu par Android 11+ (Débogage sans fil › Associer avec un code QR).
function qrPairingText(name, password) {
  return `WIFI:T:ADB;S:${name};P:${password};;`;
}

const REMOTE_DIR = '/sdcard/Download/';

async function sendFile(serial, localPath) {
  if (/\.apk$/i.test(localPath)) {
    await run(['install', '-r', localPath], { serial, timeout: 180000 });
    return { installed: true, name: path.basename(localPath) };
  }
  await run(['push', localPath, REMOTE_DIR], { serial, timeout: 600000 });
  return { installed: false, name: path.basename(localPath), to: REMOTE_DIR };
}

function parseLs(out) {
  return out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).filter(n => !n.startsWith('ls:')).map(n => ({
    name: n.replace(/\/$/, ''),
    dir: n.endsWith('/'),
  })).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
}

function normRemote(dir) {
  const p = path.posix.normalize('/' + String(dir || '/sdcard'));
  if (!p.startsWith('/sdcard') && !p.startsWith('/storage')) throw new Error('Dossier non autorisé');
  return p;
}

const TRASH_DIR = '/sdcard/Mobil/Corbeille';
const TRASH_INDEX = `${TRASH_DIR}/.mobil-index.json`;

/** Chemin de photo autorisé : un fichier du stockage interne, hors de la corbeille de Ma Voix Mobile. */
function trashablePath(p) {
  const s = String(p || '');
  if (!/^\/(sdcard|storage\/emulated\/0)\/.+/.test(s) || s.includes('/../') || s.endsWith('/..') || /[\0\n\r]/.test(s)) {
    throw new Error('Photo non autorisée');
  }
  const n = path.posix.normalize(s);
  if (n !== s || n.startsWith(TRASH_DIR + '/') || n.startsWith('/storage/emulated/0/Mobil/Corbeille/')) throw new Error('Photo non autorisée');
  return n;
}

/** Nom d'un fichier de la corbeille (pas de dossier, pas de fichier caché). */
function trashName(name) {
  const n = String(name || '');
  if (!n || n !== path.posix.basename(n) || n.startsWith('.') || /[\0\n\r/]/.test(n)) throw new Error('Élément de corbeille inconnu');
  return n;
}

const isFile = async (serial, p) => /OUI/.test(await run(['shell', `[ -f ${shQuote(p)} ] && [ ! -L ${shQuote(p)} ] && echo OUI || echo NON`], { serial }));
const exists = async (serial, p) => /OUI/.test(await run(['shell', `[ -e ${shQuote(p)} ] && echo OUI || echo NON`], { serial }));
const rescan = (serial, f) => run(['shell', `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d ${shQuote('file://' + f)}`], { serial }).catch(() => {});

/** Index de la corbeille sur le téléphone : { nom: { original, date } }. */
async function readTrashIndex(serial) {
  try {
    const out = await run(['shell', `[ -f ${shQuote(TRASH_INDEX)} ] && cat ${shQuote(TRASH_INDEX)} || true`], { serial });
    const data = JSON.parse(out || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

async function writeTrashIndex(serial, index) {
  const tmp = path.join(require('os').tmpdir(), `mobil-corbeille-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(tmp, JSON.stringify(index));
  try { await run(['push', tmp, TRASH_INDEX], { serial }); } finally { fs.rmSync(tmp, { force: true }); }
}

/** Met une photo dans la corbeille de Ma Voix Mobile (dossier Mobil/Corbeille du téléphone) : rien n'est effacé. */
async function trashPhoto(serial, remotePath) {
  const src = trashablePath(remotePath);
  const name = path.posix.basename(src);
  if (!(await isFile(serial, src))) throw new Error(`Photo introuvable sur le téléphone : ${name}`);
  await run(['shell', `mkdir -p ${shQuote(TRASH_DIR)}`], { serial });
  const taken = new Set(parseLs(await run(['shell', `ls -1pa ${shQuote(TRASH_DIR)}`], { serial })).map(e => e.name));
  const { uniqueName } = require('./photos');
  const inTrash = uniqueName(name, n => taken.has(n));
  const dest = `${TRASH_DIR}/${inTrash}`;
  await run(['shell', `mv -n ${shQuote(src)} ${shQuote(dest)}`], { serial });
  if (!(await isFile(serial, dest)) || (await exists(serial, src))) throw new Error(`Impossible de déplacer ${name}`);
  const index = await readTrashIndex(serial);
  index[inTrash] = { original: src, date: Date.now() };
  await writeTrashIndex(serial, index);
  await rescan(serial, src);
  await rescan(serial, dest);
  return dest;
}

/** Contenu de la corbeille : [{ name, original, date }], le plus récent d'abord. */
async function listTrash(serial) {
  const out = await run(['shell', `[ -d ${shQuote(TRASH_DIR)} ] && ls -1p ${shQuote(TRASH_DIR)} || true`], { serial }).catch(() => '');
  const index = await readTrashIndex(serial);
  return parseLs(out).filter(e => !e.dir && !e.name.startsWith('.'))
    .map(e => ({ name: e.name, original: (index[e.name] || {}).original || null, date: (index[e.name] || {}).date || 0 }))
    .sort((a, b) => b.date - a.date || a.name.localeCompare(b.name));
}

/** Remet une photo à sa place d'origine (« (2) » si le nom est pris), sinon dans Pictures/Mobil. */
async function restoreTrash(serial, name) {
  const n = trashName(name);
  const src = `${TRASH_DIR}/${n}`;
  if (!(await isFile(serial, src))) throw new Error(`Introuvable dans la corbeille : ${n}`);
  const index = await readTrashIndex(serial);
  let original = '/sdcard/Pictures/Mobil/' + n;
  try { if (index[n] && index[n].original) original = trashablePath(index[n].original); } catch { /* chemin refusé : dossier par défaut */ }
  const dir = path.posix.dirname(original);
  await run(['shell', `mkdir -p ${shQuote(dir)}`], { serial });
  const taken = new Set(parseLs(await run(['shell', `ls -1pa ${shQuote(dir)}`], { serial })).map(e => e.name));
  const { uniqueName } = require('./photos');
  const dest = `${dir}/${uniqueName(path.posix.basename(original), x => taken.has(x))}`;
  await run(['shell', `mv -n ${shQuote(src)} ${shQuote(dest)}`], { serial });
  if (!(await isFile(serial, dest)) || (await exists(serial, src))) throw new Error(`Impossible de restaurer ${n}`);
  delete index[n];
  await writeTrashIndex(serial, index);
  await rescan(serial, src);
  await rescan(serial, dest);
  return dest;
}

/** Efface pour de bon un fichier de la corbeille de Ma Voix Mobile, et seulement de là. */
async function purgeTrash(serial, name) {
  const n = trashName(name);
  const f = `${TRASH_DIR}/${n}`;
  if (!(await isFile(serial, f))) throw new Error(`Introuvable dans la corbeille : ${n}`);
  await run(['shell', `rm -f ${shQuote(f)}`], { serial });
  if (await exists(serial, f)) throw new Error(`Impossible de supprimer ${n}`);
  const index = await readTrashIndex(serial);
  delete index[n];
  await writeTrashIndex(serial, index);
  await rescan(serial, f);
  return true;
}

/** Copie un fichier de la corbeille sur le PC (pour sa miniature). */
async function pullTrash(serial, name, localDir) {
  const n = trashName(name);
  await run(['pull', `${TRASH_DIR}/${n}`, localDir], { serial, timeout: 120000 });
  return path.join(localDir, n);
}
const COMPANION_PKG = 'app.mobil.companion';
const APP_PKG_RE = /^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/;

/** « package:com.exemple.app » par ligne -> ensemble des paquets. */
function parsePmList(out) {
  return new Set(String(out).split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('package:'))
    .map(l => l.slice(8).trim()).filter(p => APP_PKG_RE.test(p)));
}

/** Pourquoi une app ne peut pas être désinstallée par Ma Voix Mobile (null si elle le peut). */
function uninstallRefusal(pkg, userPkgs) {
  if (!APP_PKG_RE.test(String(pkg || ''))) return 'Application inconnue';
  if (pkg === COMPANION_PKG) return 'Ma Voix Compagnon ne se désinstalle pas depuis Mobil';
  if (!userPkgs.has(pkg)) return 'Application du système : elle ne peut pas être désinstallée';
  return null;
}

/** Désinstalle une application installée par l'utilisateur (jamais une app système ni Ma Voix Compagnon). */
async function uninstallApp(serial, pkg) {
  const userPkgs = parsePmList(await run(['shell', 'pm list packages -3'], { serial }));
  const why = uninstallRefusal(pkg, userPkgs);
  if (why) throw new Error(why);
  const out = await run(['uninstall', pkg], { serial, timeout: 60000 }).catch(err => String(err.message || err));
  if (!/Success/.test(out)) throw new Error(`Désinstallation refusée par le téléphone : ${out.trim().split(/\r?\n/).pop()}`);
  return true;
}

async function listFiles(serial, dir) {
  const d = normRemote(dir);
  return { dir: d, entries: parseLs(await run(['shell', `ls -1p ${shQuote(d)}`], { serial })) };
}

async function pullFile(serial, remotePath, localDir) {
  const r = normRemote(remotePath);
  await run(['pull', r, localDir], { serial, timeout: 600000 });
  return path.join(localDir, path.posix.basename(r));
}

async function screenshot(serial, outPath) {
  const png = await run(['exec-out', 'screencap', '-p'], { serial, buffer: true, timeout: 20000 });
  fs.writeFileSync(outPath, png);
  return outPath;
}

const KEYS = {
  home: 'KEYCODE_HOME', back: 'KEYCODE_BACK', recents: 'KEYCODE_APP_SWITCH',
  power: 'KEYCODE_POWER', volup: 'KEYCODE_VOLUME_UP', voldown: 'KEYCODE_VOLUME_DOWN',
  mute: 'KEYCODE_VOLUME_MUTE',
};

/** Taille de l'écran (« wm size »), la taille forcée l'emporte sur la physique. */
function parseWmSize(out) {
  const pick = re => { const m = re.exec(out); return m ? { width: Number(m[1]), height: Number(m[2]) } : null; };
  return pick(/Override size:\s*(\d+)x(\d+)/) || pick(/Physical size:\s*(\d+)x(\d+)/);
}

async function screenSize(serial) {
  return parseWmSize(await run(['shell', 'wm', 'size'], { serial }));
}

/** Bascule le téléphone entre portrait et paysage (coupe la rotation automatique). */
/** « mCurrentRotation=ROTATION_90 » (dumpsys window displays) -> 0, 1, 2 ou 3 ; null si introuvable. */
function parseRotation(out) {
  const m = /mCurrentRotation=(?:ROTATION_)?(\d+)/.exec(String(out));
  if (!m) return null;
  const v = Number(m[1]);
  return v >= 4 ? Math.round(v / 90) % 4 : v;
}

async function currentRotation(serial) {
  return parseRotation(await run(['shell', 'dumpsys window displays'], { serial }).catch(() => ''));
}

const autoRotateBefore = new Map(); // serial -> rotation automatique active avant le premier appui

/**
 * Bascule portrait / paysage selon la rotation réellement affichée (et non le dernier réglage),
 * puis vérifie que l'écran a tourné : une app verrouillée (accueil Samsung, certains jeux) refuse.
 * En revenant en portrait, la rotation automatique est remise si elle était active au départ.
 */
async function rotate(serial) {
  const cur = await currentRotation(serial);
  if (!autoRotateBefore.has(serial)) {
    const auto = (await run(['shell', 'settings', 'get', 'system', 'accelerometer_rotation'], { serial }).catch(() => '')).trim();
    autoRotateBefore.set(serial, auto === '1');
  }
  const next = cur === 1 || cur === 3 ? 0 : 1;
  const viaCmd = await run(['shell', `cmd window user-rotation lock ${next}`], { serial }).then(() => true, () => false);
  if (!viaCmd) {
    await run(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0'], { serial });
    await run(['shell', 'settings', 'put', 'system', 'user_rotation', String(next)], { serial });
  }
  let now = cur;
  for (let i = 0; i < 6 && now === cur; i++) {
    await sleep(250);
    now = await currentRotation(serial);
  }
  if (next === 0 && autoRotateBefore.get(serial)) {
    await run(['shell', 'cmd window user-rotation free'], { serial }).catch(() =>
      run(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '1'], { serial }));
    autoRotateBefore.delete(serial);
  }
  if (cur !== null && now === cur) {
    throw new Error(`Cette application reste en ${cur === 1 || cur === 3 ? 'paysage' : 'portrait'}`);
  }
  return next === 1 ? 'paysage' : 'portrait';
}

/** Coordonnées d'un glissement de doigt pour faire défiler vers le haut ou le bas.
 *  On reste dans le carré du petit côté pour que ça marche en portrait comme en paysage. */
function scrollSwipe(size, dir) {
  const side = size ? Math.min(size.width, size.height) : 1000;
  const x = Math.round(side / 2);
  const top = Math.round(side * 0.3), bottom = Math.round(side * 0.75);
  // « bas » : le doigt monte, le contenu descend vers la suite de la page.
  return dir === 'down' ? [x, bottom, x, top] : [x, top, x, bottom];
}

async function scroll(serial, dir, displayId = 0) {
  let size = null;
  try { size = await screenSize(serial); } catch { /* taille inconnue */ }
  const [x1, y1, x2, y2] = scrollSwipe(size, dir);
  await run(['shell', 'input', ...displayArgs(displayId), 'swipe', String(x1), String(y1), String(x2), String(y2), '250'], { serial });
}

/**
 * Sortie de « content query » (contact_id, display_name, data1, starred) -> même forme que la commande
 * « contacts.list » de l'app compagnon : [{ id, name, starred, numbers: [...] }], favoris d'abord puis par nom.
 */
function parseContacts(out) {
  const byId = new Map();
  for (const line of String(out).split(/\r?\n/)) {
    const m = /^Row:\s*\d+\s+contact_id=(\d+), display_name=(.*), data1=(.*), starred=(\d)$/.exec(line.trim());
    if (!m) continue;
    const [, id, rawName, rawNumber, starred] = m;
    const name = rawName.trim();
    const number = rawNumber.trim();
    if (!name || name === 'NULL' || !number || number === 'NULL') continue;
    let c = byId.get(id);
    if (!c) { c = { id: Number(id), name, starred: starred === '1', numbers: [] }; byId.set(id, c); }
    if (starred === '1') c.starred = true;
    const digits = number.replace(/[^\d+]/g, '');
    if (!c.numbers.some(n => n.replace(/[^\d+]/g, '') === digits)) c.numbers.push(number);
  }
  return [...byId.values()].sort((a, b) =>
    (b.starred - a.starred) || a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
}

/** Contacts du téléphone qui ont un numéro (lecture par adb, sans l'app compagnon). */
async function contacts(serial) {
  const out = await run(['shell', 'content', 'query', '--uri', 'content://com.android.contacts/data/phones',
    '--projection', 'contact_id:display_name:data1:starred'], { serial, timeout: 30000 });
  return parseContacts(out);
}
// « input -d N » vise un écran précis (écran virtuel d'une app seule) ; 0 = écran du téléphone.
function displayArgs(id) { return Number.isInteger(id) && id > 0 ? ['-d', String(id)] : []; }

async function key(serial, name, displayId = 0) {
  const code = KEYS[name];
  if (!code) throw new Error('Touche inconnue');
  await run(['shell', 'input', ...displayArgs(displayId), 'keyevent', code], { serial });
}

/** Relance une app au premier plan de son écran virtuel (le bouton Accueil d'une fenêtre d'app seule). */
async function relaunchApp(serial, pkg, displayId) {
  if (!/^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/.test(String(pkg))) throw new Error('Application inconnue');
  const out = await run(['shell', `cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${pkg}`], { serial });
  const comp = String(out).trim().split(/\r?\n/).pop().trim();
  if (!/^[\w.]+\/[\w.$]+$/.test(comp)) throw new Error('Application introuvable');
  await run(['shell', 'am', 'start', '--display', String(displayId), '-n', comp], { serial });
}

module.exports = {
  setAdbPath, getAdbPath, run, listDevices, mdnsServices, qrPairingText, parseMdns, deviceInfo, switchToWifi, connect, pair, disconnect,
  sendFile, listFiles, pullFile, screenshot, key, relaunchApp, screenSize, rotate, currentRotation, contacts, trashPhoto, TRASH_DIR, listTrash, restoreTrash, purgeTrash, pullTrash, uninstallApp, scroll,
  // exportés pour les tests
  parseDevices, tcpipHosts, parseWmSize, parseContacts, parseRotation, trashablePath, trashName, parsePmList, uninstallRefusal, scrollSwipe, parseBattery, parseWlanIp, parseDf, parseLs, shQuote, normRemote,
};
