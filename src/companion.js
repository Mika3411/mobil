// Liaison avec l'app « Mobil Compagnon » installée sur le téléphone.
// Le PC démarre le service via adb, ouvre un tunnel « adb forward » puis échange des lignes JSON.
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const { EventEmitter } = require('events');
const adb = require('./adb');

const PKG = 'app.mobil.companion';
const PHONE_PORT = 28183;
const sleep = ms => new Promise(r => setTimeout(r, ms));

class CompanionLink extends EventEmitter {
  constructor(serial, apkPath) {
    super();
    this.serial = serial;
    this.apkPath = apkPath;
    this.socket = null;
    this.port = null;
    this.nextId = 1;
    this.pending = new Map();
    this.info = null;
    this.connected = false;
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

  async connect() {
    if (this.connected) return this.info;
    if (!(await this.isInstalled())) await this.install();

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
      let buf = '';
      s.setEncoding('utf8');
      s.once('connect', () => { this.socket = s; resolve(); });
      s.once('error', reject);
      s.on('data', chunk => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (line.trim()) this.onMessage(line);
        }
      });
      s.on('close', () => {
        if (this.socket !== s) return;
        this.socket = null;
        this.failPending('Connexion au téléphone perdue');
        if (this.connected) {
          this.connected = false;
          this.emit('state', { connected: false });
        }
      });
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
    if (!this.socket) return Promise.reject(new Error("Le téléphone n'est pas relié"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Le téléphone met trop de temps à répondre'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(JSON.stringify({ ...params, id, cmd }) + '\n');
    });
  }

  failPending(reason) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(reason)); }
    this.pending.clear();
  }

  dropSocket() {
    const s = this.socket;
    this.socket = null;
    if (s) s.destroy();
  }

  async removeForward() {
    if (!this.port) return;
    await adb.run(['forward', '--remove', `tcp:${this.port}`], { serial: this.serial }).catch(() => {});
    this.port = null;
  }

  async close() {
    const was = this.connected;
    this.connected = false;
    this.dropSocket();
    this.failPending('Déconnecté');
    await this.removeForward();
    if (was) this.emit('state', { connected: false });
  }
}

module.exports = { CompanionLink, PKG, PHONE_PORT };
