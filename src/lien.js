// « Relier mes appareils » de Ma Voix : Ma Voix Mobile rejoint le groupe avec le code à 10 caractères
// et lit (sans jamais rien envoyer) le profil (contacts) et les abréviations.
// Chiffrement identique à ma-voix-windows/src/features/sync/linkCrypto.ts et ClavierVisuel/Lien.cs :
// code → PBKDF2-SHA256 (sel « MaVoix-lien-v1 », 100 000 tours, 64 o) = 32 o de recherche + 32 o de clé d'emballage ;
// paquets : base64( 0x01 | iv(16) | AES-256-CBC | HMAC-SHA256 ), clés HMAC(K,"enc") et HMAC(K,"mac").
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const ENDPOINT = 'https://kahpboskcxwzcrviqwix.supabase.co/functions/v1/mavoix-sync';
const SALT = 'MaVoix-lien-v1';
const ITERATIONS = 100000;
const VERSION = 1;
const PROFILE_ITEM = 'profil';
const ABBR_ITEM = 'abreviations';

// ---------- chiffrement ----------
const normalizeCode = v => String(v || '').toUpperCase().replace(/[\s-]/g, '');
const isCode = v => /^[2-9A-HJ-NP-Z]{10}$/.test(normalizeCode(v));

function deriveFromCode(code) {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(Buffer.from(normalizeCode(code), 'utf8'), Buffer.from(SALT, 'utf8'), ITERATIONS, 64, 'sha256', (err, bits) => {
      if (err) reject(err);
      else resolve({ lookup: bits.subarray(0, 32).toString('hex'), wrapKey: bits.subarray(32, 64) });
    });
  });
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const subKeys = key => ({ enc: hmac(key, 'enc'), mac: hmac(key, 'mac') });

function seal(key, text) {
  const { enc, mac } = subKeys(key);
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-cbc', enc, iv);
  const body = Buffer.concat([Buffer.from([VERSION]), iv, c.update(Buffer.from(text, 'utf8')), c.final()]);
  return Buffer.concat([body, hmac(mac, body)]).toString('base64');
}

function open(key, sealed) {
  const bytes = Buffer.from(String(sealed || ''), 'base64');
  if (bytes.length < 1 + 16 + 16 + 32 || bytes[0] !== VERSION) throw new Error('format');
  const { enc, mac } = subKeys(key);
  const body = bytes.subarray(0, bytes.length - 32);
  const tag = bytes.subarray(bytes.length - 32);
  if (!crypto.timingSafeEqual(tag, hmac(mac, body))) throw new Error('integrity');
  const d = crypto.createDecipheriv('aes-256-cbc', enc, body.subarray(1, 17));
  return Buffer.concat([d.update(body.subarray(17)), d.final()]).toString('utf8');
}

// ---------- lecture des éléments partagés ----------
/** Contacts du profil Ma Voix : contacts d'urgence / proches avec un numéro. */
function parseProfile(value) {
  const p = value && typeof value === 'object' ? value : {};
  const name = String(p.name || [p.firstName, p.lastName].filter(Boolean).join(' ') || '').trim();
  const byName = new Map();
  for (const c of Array.isArray(p.emergencyContacts) ? p.emergencyContacts : []) {
    if (!c || typeof c !== 'object') continue;
    const number = String(c.phone || '').trim();
    if (number.replace(/\D/g, '').length < 3) continue;
    const label = String(c.name || '').trim() || number;
    const relation = String(c.relation || '').trim();
    const key = label.toLowerCase();
    const entry = byName.get(key) || { name: label, relation, numbers: [] };
    if (!entry.numbers.includes(number)) entry.numbers.push(number);
    byName.set(key, entry);
  }
  return { name, contacts: [...byName.values()].slice(0, 500) };
}

const normKey = v => String(v || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '');
const normExp = v => String(v || '').trim().replace(/\s+/g, ' ');

/** Dictionnaire d'abréviations au format Ma Voix : { custom, disabled, plurals } (ou ancien format plat). */
function parseAbbreviations(value) {
  const out = { custom: {}, disabled: [], plurals: {} };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const legacy = !('custom' in value) && !('disabled' in value);
  const custom = legacy ? value : value.custom;
  if (custom && typeof custom === 'object' && !Array.isArray(custom)) {
    for (const [k, v] of Object.entries(custom)) {
      const key = normKey(k), exp = normExp(v);
      if (key && exp && key.length <= 40 && exp.length <= 500) out.custom[key] = exp;
    }
  }
  if (Array.isArray(value.disabled)) out.disabled = [...new Set(value.disabled.map(normKey).filter(Boolean))];
  if (value.plurals && typeof value.plurals === 'object' && !Array.isArray(value.plurals)) {
    for (const [k, v] of Object.entries(value.plurals)) {
      const key = normKey(k), exp = normExp(v && typeof v === 'object' ? v.expansion : v);
      if (key && exp) out.plurals[key] = exp;
    }
  }
  return out;
}

/** Lien de Ma Voix Clavier sur ce PC (%LOCALAPPDATA%\MaVoix\ClavierVisuel\lien.json), ou null. */
function readKeyboardLink(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    const i = j && j.identite;
    if (!i || !/^[a-f0-9]{32}$/.test(i.id) || !/^[a-f0-9]{64}$/.test(i.token) || Buffer.from(String(i.key || ''), 'base64').length !== 32) return null;
    return { id: i.id, token: i.token, key: i.key, profileId: String(i.profileId || ''), profileName: String(i.profileName || 'Mon profil') };
  } catch { return null; }
}

/**
 * Relie Ma Voix Clavier au même profil en écrivant son lien.json au format qu'il écrit lui-même
 * (LienClavier.Ecrire : JSON en clair, UTF-8 sans BOM, { identite, rev: 0, hash: "" } comme après un code).
 * N'écrit rien si le clavier n'est pas installé (dossier absent) ou s'il a déjà un lien valide.
 * @returns {boolean} true si le lien a été écrit
 */
function writeKeyboardLink(file, identity) {
  const i = identity || {};
  if (!/^[a-f0-9]{32}$/.test(i.id) || !/^[a-f0-9]{64}$/.test(i.token) || Buffer.from(String(i.key || ''), 'base64').length !== 32) return false;
  if (!fs.existsSync(path.dirname(file))) return false;
  if (readKeyboardLink(file)) return false;
  if (fs.existsSync(file)) {
    // Fichier illisible : le clavier le considère comme « pas relié » ; on le garde à côté.
    try { fs.copyFileSync(file, file + '.illisible'); } catch { /* sans importance */ }
  }
  const data = { identite: { id: i.id, token: i.token, key: i.key, profileId: String(i.profileId || ''), profileName: String(i.profileName || 'Mon profil') }, rev: 0, hash: '' };
  const tmp = file + '.mobile.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  try {
    // Dernière vérification : le clavier a pu se relier entre-temps.
    if (readKeyboardLink(file)) { fs.unlinkSync(tmp); return false; }
    fs.renameSync(tmp, file);
  } catch (err) { try { fs.unlinkSync(tmp); } catch { /* déjà parti */ } throw err; }
  return true;
}

/** Un code « Relier mes appareils » dans un texte (presse-papiers), ou null. */
function findCode(text) {
  const m = /(?:^|[^0-9A-Za-z])([2-9A-HJ-NP-Za-hj-np-z]{5})[\s-]?([2-9A-HJ-NP-Za-hj-np-z]{5})(?![0-9A-Za-z])/.exec(String(text || '').slice(0, 200));
  return m ? (m[1] + m[2]).toUpperCase() : null;
}

class LienError extends Error {
  constructor(message, code = '') { super(message); this.code = code; }
}

// ---------- liaison ----------
/**
 * @param {object} o
 * @param {string} o.file  fichier d'état (dossier de données de l'app)
 * @param {{encrypt(s: string): Buffer, decrypt(b: Buffer): string}} o.protect  chiffrement local (safeStorage d'Electron)
 * @param {typeof fetch} [o.request]
 */
class Lien extends EventEmitter {
  constructor({ file, protect, request = (u, i) => fetch(u, i) }) {
    super();
    this.file = file;
    this.protect = protect;
    this.request = request;
    this.state = null;   // { id, profileId, profileName, items: {nom: rev}, lastSync }
    this.secret = null;  // { token, key, contacts, abbr } — chiffré sur le disque
    this.message = '';
    this.busy = null;
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const secret = JSON.parse(this.protect.decrypt(Buffer.from(raw.secret, 'base64')));
      if (!/^[a-f0-9]{32}$/.test(raw.id) || !/^[a-f0-9]{64}$/.test(secret.token)) throw new Error('état');
      this.state = { id: raw.id, profileId: raw.profileId || '', profileName: raw.profileName || '', items: raw.items || {}, lastSync: raw.lastSync || 0 };
      this.secret = { token: secret.token, key: secret.key, contacts: secret.contacts || [], abbr: parseAbbreviations(secret.abbr) };
    } catch { this.state = null; this.secret = null; }
  }

  save() {
    if (!this.state) { try { fs.unlinkSync(this.file); } catch { /* déjà absent */ } return; }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const secret = this.protect.encrypt(JSON.stringify(this.secret)).toString('base64');
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, ...this.state, secret }));
    fs.renameSync(tmp, this.file);
  }

  /** Ce que l'interface affiche (jamais le jeton ni la clé). */
  status() {
    return {
      linked: !!this.state,
      profileName: this.state ? this.state.profileName : '',
      contacts: this.state ? this.secret.contacts.length : 0,
      abbreviations: this.state ? Object.keys(this.secret.abbr.custom).length : 0,
      lastSync: this.state ? this.state.lastSync : 0,
      message: this.message,
    };
  }

  /** Identité complète du groupe (avec jeton et clé) : seulement pour relier Ma Voix Clavier sur ce PC. */
  identity() {
    if (!this.state) return null;
    const { id, profileId, profileName } = this.state;
    return { id, token: this.secret.token, key: this.secret.key, profileId, profileName };
  }

  contacts() { return this.state ? this.secret.contacts : []; }
  abbreviations() { return this.state ? this.secret.abbr : parseAbbreviations(null); }

  async call(action, extra = {}, withCredential = true) {
    const body = withCredential ? { action, id: this.state.id, token: this.secret.token, ...extra } : { action, ...extra };
    let res;
    try {
      res = await this.request(ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      });
    } catch { throw new LienError('Pas de connexion Internet. Nouvel essai automatique.', 'offline'); }
    const result = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = String(result.error || '');
      if (code === 'rate_limit') throw new LienError("Trop d'essais. Réessaie dans dix minutes.", code);
      if (code === 'invalid_code') throw new LienError("Ce code n'existe pas ou a expiré. Crée un nouveau code dans Ma Voix.", code);
      if (code === 'not_linked' || code === 'forbidden') throw new LienError("Ma Voix Mobile n'est plus relié. Entre un nouveau code.", 'unlinked');
      throw new LienError('Liaison indisponible. Nouvel essai automatique.', code || 'unavailable');
    }
    return result;
  }

  /** Rejoint le groupe du code tapé (créé dans Ma Voix : Sécurité → Relier mes appareils). */
  async join(code) {
    if (!isCode(code)) throw new LienError('Le code fait 10 caractères, par exemple ABCDE-23456.', 'invalid_code');
    const { lookup, wrapKey } = await deriveFromCode(code);
    const prev = { state: this.state, secret: this.secret };
    this.state = null;
    let joined;
    try {
      const result = await this.call('join', { lookup }, false);
      joined = JSON.parse(open(wrapKey, result.box));
    } catch (err) {
      Object.assign(this, prev);
      if (err instanceof LienError) throw err;
      throw new LienError('Code illisible. Crée un nouveau code dans Ma Voix.', 'invalid_code');
    }
    if (!/^[a-f0-9]{32}$/.test(joined.id) || !/^[a-f0-9]{64}$/.test(joined.token) || Buffer.from(String(joined.key || ''), 'base64').length !== 32) {
      Object.assign(this, prev);
      throw new LienError('Code illisible. Crée un nouveau code dans Ma Voix.', 'invalid_code');
    }
    this.state = { id: joined.id, profileId: String(joined.profileId || ''), profileName: String(joined.profileName || 'Mon profil'), items: {}, lastSync: 0 };
    this.secret = { token: joined.token, key: joined.key, contacts: [], abbr: parseAbbreviations(null) };
    this.message = `Relié au profil « ${this.state.profileName} ».`;
    this.save();
    this.emit('change');
    await this.sync().catch(() => {});
    return this.status();
  }

  /**
   * Reprend un lien déjà fait sur ce PC (Ma Voix Clavier) : même groupe, même jeton, même clé.
   * Aucun code à taper ; le fichier du clavier n'est jamais modifié.
   */
  async adopt(identity, source = 'Ma Voix Clavier') {
    const i = identity || {};
    if (!/^[a-f0-9]{32}$/.test(i.id) || !/^[a-f0-9]{64}$/.test(i.token) || Buffer.from(String(i.key || ''), 'base64').length !== 32) {
      throw new LienError(`Le lien de ${source} est illisible.`, 'invalid');
    }
    this.state = { id: i.id, profileId: String(i.profileId || ''), profileName: String(i.profileName || 'Mon profil'), items: {}, lastSync: 0 };
    this.secret = { token: i.token, key: i.key, contacts: [], abbr: parseAbbreviations(null) };
    this.message = `Relié au profil « ${this.state.profileName} » (repris de ${source}).`;
    this.save();
    this.emit('change');
    await this.sync().catch(() => {});
    return this.status();
  }

  /** Oublie la liaison sur ce PC seulement (Ma Voix et les autres appareils ne changent pas). */
  leave() {
    this.state = null; this.secret = null;
    this.message = "Ma Voix Mobile n'est plus relié à Ma Voix.";
    this.save();
    this.emit('change');
  }

  /** Lecture seule : récupère le profil et les abréviations s'ils ont changé. */
  sync() {
    if (!this.state) return Promise.resolve(false);
    if (this.busy) return this.busy;
    this.busy = (async () => {
      const linked = this.state;
      try {
        const status = await this.call('status');
        const revs = status.items || {};
        const want = [PROFILE_ITEM, ABBR_ITEM].filter(n => (revs[n] || 0) > (linked.items[n] || 0));
        let changed = false;
        if (want.length) {
          const got = (await this.call('get', { items: want })).items || {};
          const key = Buffer.from(this.secret.key, 'base64');
          for (const name of want) {
            const entry = got[name];
            if (!entry) continue;
            const value = JSON.parse(open(key, entry.data)).value;
            if (this.state !== linked) return false; // délié pendant l'échange
            if (name === PROFILE_ITEM) {
              const p = parseProfile(value);
              this.secret.contacts = p.contacts;
              if (p.name) this.state.profileName = p.name;
            } else this.secret.abbr = parseAbbreviations(value);
            linked.items[name] = Number(entry.rev) || revs[name];
            changed = true;
          }
        }
        if (this.state !== linked) return false;
        linked.lastSync = Date.now();
        this.message = changed ? 'Contacts et abréviations mis à jour depuis Ma Voix.' : 'À jour avec Ma Voix.';
        this.save();
        this.emit('change');
        return changed;
      } catch (err) {
        if (err.code === 'unlinked' && this.state === linked) { this.state = null; this.secret = null; this.save(); }
        this.message = err instanceof LienError ? err.message : 'Synchronisation en attente. Nouvel essai automatique.';
        this.emit('change');
        throw err;
      } finally { this.busy = null; }
    })();
    return this.busy;
  }
}

module.exports = { Lien, LienError, readKeyboardLink, writeKeyboardLink, findCode, deriveFromCode, seal, open, normalizeCode, isCode, parseProfile, parseAbbreviations, ENDPOINT };
