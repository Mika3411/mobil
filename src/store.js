// Petit fichier de réglages : téléphones connus (clé de liaison, port COM Bluetooth, adresse Wi‑Fi).
const fs = require('fs');
const path = require('path');

class Store {
  constructor(file) {
    this.file = file;
    this.data = { phones: {} };
    try { this.data = { phones: {}, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* premier lancement */ }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  phones() {
    return Object.entries(this.data.phones).map(([id, p]) => ({
      id, name: p.name, btPort: p.btPort || null, hasKey: !!p.key, lanHost: p.lanHost || null,
    }));
  }

  phone(id) { return this.data.phones[id] || null; }

  rememberKey(id, key, name) {
    const p = this.data.phones[id] || {};
    this.data.phones[id] = { ...p, key, name: name || p.name || 'Téléphone' };
    this.save();
  }

  setPort(id, btPort) {
    if (!this.data.phones[id]) throw new Error('Téléphone inconnu');
    this.data.phones[id].btPort = btPort;
    this.save();
  }

  /** Dernière adresse Wi‑Fi connue du téléphone, pour s'y reconnecter sans attendre la recherche. */
  setLan(id, host, port) {
    const p = this.data.phones[id];
    if (!p || (p.lanHost === host && p.lanPort === port)) return;
    p.lanHost = host;
    p.lanPort = port;
    this.save();
  }

  /** Adresses « ip:port » d'adb en Wi‑Fi, pour se reconnecter tout seul après un redémarrage du PC. */
  adbHosts() { return Array.isArray(this.data.adbHosts) ? [...this.data.adbHosts] : []; }

  addAdbHost(host) {
    const list = this.adbHosts().filter(h => h !== host && h.split(':')[0] !== host.split(':')[0]);
    this.data.adbHosts = [host, ...list].slice(0, 5);
    this.save();
  }

  removeAdbHost(host) {
    const list = this.adbHosts();
    if (!list.includes(host)) return;
    this.data.adbHosts = list.filter(h => h !== host);
    this.save();
  }

  /** Corbeille des contacts : copie gardée par Mobil avant chaque suppression. */
  contactTrash() { return Array.isArray(this.data.contactTrash) ? [...this.data.contactTrash] : []; }

  addContactTrash(entry) {
    const key = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.data.contactTrash = [{ ...entry, key, deletedAt: Date.now() }, ...this.contactTrash()].slice(0, 500);
    this.save();
    return key;
  }

  removeContactTrash(keys) {
    const drop = new Set(keys);
    this.data.contactTrash = this.contactTrash().filter(e => !drop.has(e.key));
    this.save();
  }

  // Jetons donnés aux pages Ma Voix autorisées à passer par le pont local (origine -> jeton).
  webToken(origin) { return (this.data.webTokens && this.data.webTokens[origin]) || null; }

  setWebToken(origin, token) {
    this.data.webTokens = { ...(this.data.webTokens || {}), [origin]: token };
    this.save();
  }

  webOrigins() { return Object.keys(this.data.webTokens || {}); }

  clearWebTokens() { delete this.data.webTokens; this.save(); }

  forget(id) {
    delete this.data.phones[id];
    this.save();
  }
}

module.exports = { Store };
