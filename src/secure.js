// Canal chiffré entre le PC et Mobil Compagnon sur le réseau local (Wi‑Fi).
//
// 1. Échange de clés ECDH P‑256 (lignes JSON en clair : {"mobil":1,"pub":…}).
// 2. Clés de session dérivées par SHA‑256, une par sens ; chaque ligne est ensuite chiffrée
//    en AES‑256‑GCM avec un compteur comme nonce (pas de rejeu ni de réordonnancement possible).
// 3. Code à 6 chiffres tiré de la session : affiché sur le PC et sur le téléphone lors de la
//    première liaison, il prouve qu'aucun intermédiaire ne s'est glissé entre les deux.
// 4. Ensuite, chaque côté prouve qu'il connaît la clé de liaison (HMAC lié à la session).
// Le même calcul est fait côté Android dans SecureChannel.kt.
const crypto = require('crypto');
const { EventEmitter } = require('events');

const VERSION = 1;
const sha256 = (...parts) => crypto.createHash('sha256').update(Buffer.concat(parts.map(p => Buffer.from(p)))).digest();

function newKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { privateKey, der: publicKey.export({ type: 'spki', format: 'der' }) };
}

/** Clés de session à partir du secret ECDH et des deux clés publiques (PC d'abord). */
function deriveSession(shared, pcPub, phonePub) {
  const th = sha256('mobil-v1', pcPub, phonePub);
  const k = sha256(shared, th);
  const c = sha256(k, 'code');
  return {
    k,
    c2p: sha256(k, 'c2p'),
    p2c: sha256(k, 'p2c'),
    code: String(c.readUInt32BE(0) % 1000000).padStart(6, '0'),
  };
}

function nonce(counter) {
  const n = Buffer.alloc(12);
  n.writeBigUInt64BE(BigInt(counter), 4);
  return n;
}

function seal(key, counter, text) {
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce(counter));
  const body = Buffer.concat([c.update(text, 'utf8'), c.final(), c.getAuthTag()]);
  return body.toString('base64');
}

function open(key, counter, b64) {
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 16) throw new Error('Message trop court');
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(counter));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]).toString('utf8');
}

const proof = (linkKey, who, k) => crypto.createHmac('sha256', Buffer.from(linkKey, 'utf8'))
  .update(Buffer.concat([Buffer.from(who), k])).digest('hex');

function proofsEqual(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8'), y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Flux de lignes chiffrées posé sur un socket.
 * Il imite ce qu'attend LinkBase : on('data'), on('close'), write(), destroy().
 */
class SecureLineStream extends EventEmitter {
  constructor(socket, session, rest = '') {
    super();
    this.socket = socket;
    this.session = session;
    this.sendCounter = 0;
    this.recvCounter = 0;
    let buf = rest;
    const onData = chunk => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let text;
        try { text = open(session.p2c, this.recvCounter++, line); } catch {
          this.emit('error', new Error('Message altéré ou clé incorrecte'));
          socket.destroy();
          return;
        }
        this.emit('data', text + '\n');
      }
    };
    socket.on('data', onData);
    socket.on('error', err => this.emit('error', err));
    socket.on('close', () => this.emit('close'));
    // Données arrivées avec la fin de l'échange de clés.
    if (rest) process.nextTick(() => onData(''));
  }

  write(text) {
    for (const line of String(text).split('\n')) {
      if (line.trim()) this.socket.write(seal(this.session.c2p, this.sendCounter++, line) + '\n');
    }
    return true;
  }

  destroy() { this.socket.destroy(); }
}

/**
 * Échange de clés côté PC sur un socket déjà connecté.
 * Renvoie { stream, code, k, phone } où phone contient le nom et l'id annoncés.
 */
function clientHandshake(socket, { timeout = 8000 } = {}) {
  const me = newKeyPair();
  return new Promise((resolve, reject) => {
    let buf = '';
    const done = err => {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', done);
      socket.removeListener('close', onClose);
      if (err) { socket.destroy(); reject(err); }
    };
    const onClose = () => done(new Error('Le téléphone a fermé la connexion'));
    const timer = setTimeout(() => done(new Error('Le téléphone ne répond pas')), timeout);
    const onData = chunk => {
      buf += chunk.toString('utf8');
      const i = buf.indexOf('\n');
      if (i < 0) { if (buf.length > 4096) done(new Error('Réponse invalide')); return; }
      const line = buf.slice(0, i);
      const rest = buf.slice(i + 1);
      let msg;
      try {
        msg = JSON.parse(line);
        if (msg.mobil !== VERSION || typeof msg.pub !== 'string') throw new Error();
      } catch {
        done(new Error("Ce n'est pas un téléphone Mobil (ou version incompatible)"));
        return;
      }
      let session;
      try {
        const phonePub = Buffer.from(msg.pub, 'base64');
        const phoneKey = crypto.createPublicKey({ key: phonePub, format: 'der', type: 'spki' });
        const shared = crypto.diffieHellman({ privateKey: me.privateKey, publicKey: phoneKey });
        session = deriveSession(shared, me.der, phonePub);
      } catch {
        done(new Error('Clé du téléphone invalide'));
        return;
      }
      done();
      resolve({
        stream: new SecureLineStream(socket, session, rest),
        code: session.code,
        k: session.k,
        phone: { name: msg.name || 'Téléphone', id: msg.id || null },
      });
    };
    socket.on('data', onData);
    socket.once('error', done);
    socket.once('close', onClose);
    socket.write(JSON.stringify({ mobil: VERSION, pub: me.der.toString('base64') }) + '\n');
  });
}

module.exports = { clientHandshake, deriveSession, seal, open, proof, proofsEqual, newKeyPair, SecureLineStream, VERSION };
