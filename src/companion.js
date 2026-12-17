// Liaison avec l'app « Mobil Compagnon » installée sur le téléphone.
// Deux transports, même protocole (lignes JSON) :
//  - adb (câble ou Wi‑Fi) : le PC démarre le service, ouvre un tunnel « adb forward » et s'authentifie
//    avec un jeton à usage unique ; il récupère au passage la clé de liaison permanente du téléphone ;
//  - Bluetooth : port série (SPP) vers le téléphone appairé, authentifié avec cette clé de liaison.
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const { EventEmitter } = require('events');
const adb = require('./adb');
const { grantScreenAccess } = require('./ecran-acces');

const PKG = 'app.mobil.companion';
const PHONE_PORT = 28183;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Protocole commun : requêtes avec id, réponses et événements. */
class LinkBase extends EventEmitter {
  constructor(serial) {
    super();
    this.serial = serial;
    this.stream = null;
    this.nextId = 1;
    this.pending = new Map();
    this.info = null;
    this.connected = false;
  }

  // Compatibilité : l'ancien nom de la connexion.
  get socket() { return this.stream; }

  attach(stream) {
    let buf = '';
    this.stream = stream;
    stream.setEncoding && stream.setEncoding('utf8');
    stream.on('data', chunk => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim()) this.onMessage(line);
      }
    });
    stream.on('error', () => {});
    stream.on('close', () => {
      if (this.stream !== stream) return;
      this.stream = null;
      this.failPending('Connexion au téléphone perdue');
      if (this.connected) {
        this.connected = false;
        this.emit('state', { connected: false });
      }
    });
  }

  onMessage(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.event) { this.emit('event', msg.event, msg.data); return; }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.data); else p.reject(new Error(msg.error || 'Erreur sur le téléphone'));
  }

  request(cmd, params = {}, timeout = 20000) {
    if (!this.stream) return Promise.reject(new Error("Le téléphone n'est pas relié"));
    // « id » et « cmd » sont réservés à l'enveloppe : un paramètre du même nom serait écrasé
    // en silence (c'est ce qui a envoyé le numéro de requête à la place d'un contact).
    if (params && (Object.hasOwn(params, 'id') || Object.hasOwn(params, 'cmd'))) {
      return Promise.reject(new Error(`Paramètre réservé dans « ${cmd} » : id ou cmd`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Le téléphone met trop de temps à répondre'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.stream.write(JSON.stringify({ ...params, id, cmd }) + '\n');
    });
  }

  failPending(reason) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(reason)); }
    this.pending.clear();
  }

  dropSocket() {
    const s = this.stream;
    this.stream = null;
    if (s) (s.destroy ? s.destroy() : s.close());
  }

  async close() {
    const was = this.connected;
    this.connected = false;
    this.dropSocket();
    this.failPending('Déconnecté');
    if (was) this.emit('state', { connected: false });
  }
}

/** Liaison par adb (câble USB ou Wi‑Fi). */
// versionCode de android/app/build.gradle.kts : à garder identique.
const COMPANION_VERSION = 16;

function parseVersionCode(dumpsys) {
  const m = /versionCode=(\d+)/.exec(dumpsys || '');
  return m ? Number(m[1]) : 0;
}

class CompanionLink extends LinkBase {
  constructor(serial, apkPath) {
    super(serial);
    this.apkPath = apkPath;
    this.port = null;
  }

  async isInstalled() {
    const out = await adb.run(['shell', 'pm', 'list', 'packages', PKG], { serial: this.serial });
    return out.split(/\r?\n/).some(l => l.trim() === `package:${PKG}`);
  }

  async install() {
    if (!this.apkPath || !fs.existsSync(this.apkPath)) {
      throw new Error("L'app compagnon n'est pas installée sur le téléphone et son fichier .apk est introuvable sur le PC.");
    }
    await adb.run(['install', '-r', '-g', this.apkPath], { serial: this.serial, timeout: 180000 });
  }

  /** Version installée de l'app compagnon (versionCode), ou 0 si inconnue. */
  async installedVersion() {
    const out = await adb.run(['shell', 'dumpsys', 'package', PKG], { serial: this.serial }).catch(() => '');
    return parseVersionCode(out);
  }

  async connect() {
    if (this.connected) return this.info;
    if (!(await this.isInstalled())) await this.install();
    // Ancienne version sur le téléphone : on la met à jour par adb (pas de blocage Play Protect).
    else if (this.apkPath && fs.existsSync(this.apkPath) && (await this.installedVersion()) < COMPANION_VERSION) {
      await this.install().catch(() => {});
    }

    const token = crypto.randomBytes(24).toString('hex');
    await adb.run(['shell', 'am', 'start-foreground-service', '-n', `${PKG}/.BridgeService`, '--es', 'token', token],
      { serial: this.serial });
    const out = await adb.run(['forward', 'tcp:0', `tcp:${PHONE_PORT}`], { serial: this.serial });
    this.port = Number(out.trim());
    if (!this.port) throw new Error("Impossible d'ouvrir le tunnel adb");

    let lastErr;
    for (let i = 0; i < 6; i++) {
      await sleep(i === 0 ? 400 : 700);
      try {
        await this.openSocket();
        this.info = await this.request('hello', { token }, 8000);
        if (this.info.permissions && !this.info.permissions.notifications) {
          // Autorisé depuis adb : évite à l'utilisateur d'aller dans les réglages.
          await adb.run(['shell', 'cmd', 'notification', 'allow_listener', `${PKG}/${PKG}.NotifListener`],
            { serial: this.serial }).catch(() => {});
          this.info.permissions = await this.request('permissions').catch(() => this.info.permissions);
        }
        // Une seule fois par le câble : l'écran pourra ensuite s'afficher et se commander sans débogage.
        await grantScreenAccess(adb, this.serial).catch(() => {});
        // Clé de liaison permanente, pour pouvoir se reconnecter plus tard en Bluetooth.
        const link = await this.request('link.key').catch(() => null);
        if (link && link.key) this.emit('key', { ...link, name: [this.info.manufacturer, this.info.model].filter(Boolean).join(' ') });
        this.connected = true;
        this.emit('state', { connected: true, info: this.info });
        return this.info;
      } catch (err) {
        lastErr = err;
        this.dropSocket();
      }
    }
    await this.removeForward();
    throw new Error(`Le téléphone ne répond pas (${lastErr ? lastErr.message : 'inconnu'}). Ouvre une fois l'app Mobil Compagnon sur le téléphone puis réessaie.`);
  }

  openSocket() {
    return new Promise((resolve, reject) => {
      const s = net.createConnection({ host: '127.0.0.1', port: this.port });
      s.once('connect', () => { s.removeListener('error', reject); this.attach(s); resolve(); });
      s.once('error', reject);
    });
  }

  async removeForward() {
    if (!this.port) return;
    await adb.run(['forward', '--remove', `tcp:${this.port}`], { serial: this.serial }).catch(() => {});
    this.port = null;
  }

  async close() {
    await super.close();
    await this.removeForward();
  }
}

/**
 * Liaison Bluetooth : « openPort » ouvre le port série et renvoie un flux duplex.
 * Il est injecté pour pouvoir tester sans matériel.
 */
class BluetoothLink extends LinkBase {
  constructor(serial, { path, key, openPort }) {
    super(serial);
    this.path = path;
    this.key = key;
    this.openPort = openPort;
  }

  async connect() {
    if (this.connected) return this.info;
    if (!this.key) {
      throw new Error("Relie d'abord ce téléphone une fois par câble ou Wi‑Fi : Mobil y récupère la clé de liaison Bluetooth.");
    }
    let lastErr;
    for (let i = 0; i < 3; i++) {
      try {
        const stream = await this.openPort(this.path);
        this.attach(stream);
        this.info = await this.request('hello', { token: this.key }, 10000);
        this.connected = true;
        this.emit('state', { connected: true, info: this.info });
        return this.info;
      } catch (err) {
        lastErr = err;
        this.dropSocket();
        await sleep(1000);
      }
    }
    const reason = lastErr ? lastErr.message : 'inconnu';
    if (/Jeton refusé/.test(reason)) {
      throw new Error('Le téléphone a refusé la clé de liaison. Relie-le une fois par câble ou Wi‑Fi pour la mettre à jour.');
    }
    throw new Error(`Pas de réponse en Bluetooth (${reason}). Vérifie que la liaison Bluetooth est activée dans l'app Mobil Compagnon et que le téléphone est à portée.`);
  }
}

module.exports = { CompanionLink, BluetoothLink, LinkBase, PKG, PHONE_PORT, COMPANION_VERSION, parseVersionCode };
