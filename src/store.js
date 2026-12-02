// Petit fichier de réglages : téléphones connus (clé de liaison Bluetooth, port COM).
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
    return Object.entries(this.data.phones).map(([id, p]) => ({ id, name: p.name, btPort: p.btPort || null, hasKey: !!p.key }));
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

  forget(id) {
    delete this.data.phones[id];
    this.save();
  }
}

module.exports = { Store };
