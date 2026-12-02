// Téléphones « autour de moi » : Mobil Compagnon répond aux recherches envoyées sur le Wi‑Fi,
// puis le PC s'y relie par un canal chiffré (voir secure.js). Pas d'adb, pas de câble.
const dgram = require('dgram');
const net = require('net');
const os = require('os');
const { LinkBase } = require('./companion');
const { clientHandshake, proof, proofsEqual } = require('./secure');

const DISCOVERY_PORT = 28185;
const LAN_PORT = 28184;

/** Adresses de diffusion de chaque carte réseau IPv4 (Wi‑Fi, Ethernet…), plus la diffusion générale. */
function broadcastAddresses(ifaces = os.networkInterfaces()) {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(ifaces)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || !a.netmask) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.add(ip.map((b, i) => (b | (~mask[i] & 255)) & 255).join('.'));
    }
  }
  return [...out];
}

/** Lit une réponse de téléphone ; renvoie null si ce n'en est pas une. */
function parseReply(buf, address) {
  let m;
  try { m = JSON.parse(buf.toString('utf8')); } catch { return null; }
  if (!m || m.mobil !== 1 || m.type !== 'here' || typeof m.id !== 'string' || !m.id) return null;
  const port = Number(m.port) || LAN_PORT;
  if (port < 1 || port > 65535) return null;
  return { id: m.id.slice(0, 64), name: String(m.name || 'Téléphone').slice(0, 80), host: address, port };
}

/** Cherche les téléphones pendant « timeout » ms. */
function discover({ timeout = 1500, port = DISCOVERY_PORT, addresses } = {}) {
  return new Promise(resolve => {
    const found = new Map();
    let sock;
    try { sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }); } catch { resolve([]); return; }
    const finish = () => { try { sock.close(); } catch { /* déjà fermé */ } resolve([...found.values()]); };
    sock.on('error', finish);
    sock.on('message', (buf, rinfo) => {
      const p = parseReply(buf, rinfo.address);
      if (p) found.set(p.id, p);
    });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch { /* pas de diffusion possible */ }
      const msg = Buffer.from(JSON.stringify({ mobil: 1, type: 'discover' }));
      const targets = addresses || broadcastAddresses();
      // Deux envois espacés : un paquet UDP peut se perdre en Wi‑Fi.
      const shoot = () => targets.forEach(a => sock.send(msg, port, a, () => {}));
      shoot();
      setTimeout(shoot, Math.min(400, timeout / 3));
      setTimeout(finish, timeout);
    });
  });
}

/** Liaison directe en Wi‑Fi avec Mobil Compagnon. */
class LanLink extends LinkBase {
  constructor(serial, { host, port = LAN_PORT, key = null, connectSocket } = {}) {
    super(serial);
    this.host = host;
    this.port = port;
    this.key = key;
    this.connectSocket = connectSocket || ((h, p) => new Promise((resolve, reject) => {
      const s = net.createConnection({ host: h, port: p });
      s.setTimeout(6000, () => s.destroy(new Error('Délai dépassé')));
      s.once('connect', () => { s.setTimeout(0); s.setKeepAlive(true, 15000); s.removeAllListeners('error'); resolve(s); });
      s.once('error', reject);
    }));
  }

  async openSecure() {
    let socket;
    try {
      socket = await this.connectSocket(this.host, this.port);
    } catch (err) {
      throw new Error(`Impossible de joindre le téléphone sur le Wi‑Fi (${err.message}).`);
    }
    socket.on('error', () => {});
    return clientHandshake(socket);
  }

  /** Reconnexion avec la clé de liaison enregistrée. */
  async connect() {
    if (this.connected) return this.info;
    if (!this.key) throw new Error("Ce téléphone n'est pas encore relié à ce PC.");
    const hs = await this.openSecure();
    this.attach(hs.stream);
    try {
      const info = await this.request('hello', { proof: proof(this.key, 'pc', hs.k) }, 10000);
      if (!info || !proofsEqual(info.proof, proof(this.key, 'phone', hs.k))) {
        throw new Error("Le téléphone n'a pas prouvé son identité");
      }
      delete info.proof;
      this.info = info;
    } catch (err) {
      this.dropSocket();
      if (/Jeton refusé|preuve/i.test(err.message)) {
        throw new Error('Le téléphone ne reconnaît plus ce PC. Relie-le à nouveau.');
      }
      throw err;
    }
    this.connected = true;
    this.emit('state', { connected: true, info: this.info });
    return this.info;
  }

  /**
   * Première liaison : le téléphone demande l'accord de l'utilisateur.
   * onCode(code) est appelé dès que le code à comparer est connu.
   */
  async pair(pcName, onCode) {
    if (this.connected) return this.info;
    const hs = await this.openSecure();
    this.attach(hs.stream);
    if (onCode) onCode(hs.code);
    let data;
    try {
      data = await this.request('pair', { pc: String(pcName || 'PC').slice(0, 60) }, 120000);
    } catch (err) {
      this.dropSocket();
      throw err;
    }
    if (!data || typeof data.key !== 'string' || data.key.length < 32) {
      this.dropSocket();
      throw new Error('Réponse du téléphone invalide');
    }
    this.key = data.key;
    this.info = data.info || {};
    this.connected = true;
    this.emit('key', { key: data.key, deviceId: data.deviceId || this.info.deviceId });
    this.emit('state', { connected: true, info: this.info });
    return this.info;
  }
}

module.exports = { discover, parseReply, broadcastAddresses, LanLink, DISCOVERY_PORT, LAN_PORT };
