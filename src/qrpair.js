// Association Wi‑Fi par QR code (Android 11+).
// Le PC affiche un QR code ; le téléphone le scanne, annonce un service d'association en mDNS,
// le PC s'y associe avec le mot de passe du QR code, puis se connecte au téléphone.
const crypto = require('crypto');
const { EventEmitter } = require('events');
const adb = require('./adb');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const rand = n => Array.from(crypto.randomBytes(n), b => ALNUM[b % ALNUM.length]).join('');

class QrPairing extends EventEmitter {
  constructor({ timeoutMs = 120000, pollMs = 1000 } = {}) {
    super();
    this.name = `mobil-${rand(6)}`;
    this.password = rand(10);
    this.text = adb.qrPairingText(this.name, this.password);
    this.timeoutMs = timeoutMs;
    this.pollMs = pollMs;
    this.cancelled = false;
  }

  cancel() { this.cancelled = true; }

  /** Résout avec l'adresse ip:port du téléphone connecté. */
  async run() {
    const deadline = Date.now() + this.timeoutMs;
    let pairing = null;
    this.emit('status', 'waiting');
    while (!pairing) {
      if (this.cancelled) throw new Error('Annulé');
      if (Date.now() > deadline) throw new Error("Le téléphone n'a pas scanné le QR code à temps. Réessaie.");
      const services = await adb.mdnsServices().catch(() => []);
      pairing = services.find(s => s.type.startsWith('_adb-tls-pairing') && s.name === this.name);
      if (!pairing) await sleep(this.pollMs);
    }

    this.emit('status', 'pairing');
    await adb.pair(pairing.address, this.password);

    // Après l'association, le téléphone annonce son service de connexion sur la même IP.
    this.emit('status', 'connecting');
    const ip = pairing.address.replace(/:\d+$/, '');
    const until = Date.now() + 30000;
    while (Date.now() < until) {
      if (this.cancelled) throw new Error('Annulé');
      const services = await adb.mdnsServices().catch(() => []);
      const svc = services.find(s => s.type.startsWith('_adb-tls-connect') && s.address.startsWith(ip + ':'));
      if (svc) {
        await adb.connect(svc.address).catch(() => {}); // adb peut s'être déjà connecté tout seul
        return svc.address;
      }
      await sleep(this.pollMs);
    }
    throw new Error("Associé, mais le téléphone n'est pas visible sur le réseau. Vérifie qu'il est sur le même Wi‑Fi que le PC.");
  }
}

module.exports = { QrPairing };
