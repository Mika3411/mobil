// Recherche « autour de moi » et liaison Wi‑Fi chiffrée, avec un faux téléphone écrit en JS
// (même calcul que SecureChannel.kt ; la compatibilité réelle a été vérifiée contre le code Kotlin).
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const dgram = require('dgram');
const crypto = require('crypto');
const { deriveSession, seal, open, proof, newKeyPair } = require('../src/secure');
const { discover, parseReply, broadcastAddresses, LanLink } = require('../src/lan');

const LINK_KEY = 'b'.repeat(64);

/** Faux téléphone : échange de clés, puis hello (preuve) ou pair (accepte ou refuse). */
function fakePhone({ accept = true, onCode } = {}) {
  const server = net.createServer(sock => {
    let buf = '';
    let session = null;
    let recv = 0, sent = 0;
    const me = newKeyPair();
    const reply = obj => sock.write(seal(session.p2c, sent++, JSON.stringify(obj)) + '\n');
    sock.on('data', chunk => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!session) {
          const m = JSON.parse(line);
          const pcPub = Buffer.from(m.pub, 'base64');
          const shared = crypto.diffieHellman({
            privateKey: me.privateKey,
            publicKey: crypto.createPublicKey({ key: pcPub, format: 'der', type: 'spki' }),
          });
          session = deriveSession(shared, pcPub, me.der);
          if (onCode) onCode(session.code);
          sock.write(JSON.stringify({ mobil: 1, pub: me.der.toString('base64'), name: 'Pixel test', id: 'dev1' }) + '\n');
          continue;
        }
        const req = JSON.parse(open(session.c2p, recv++, line));
        if (req.cmd === 'hello') {
          if (req.proof === proof(LINK_KEY, 'pc', session.k)) {
            reply({ id: req.id, ok: true, data: { model: 'Pixel', proof: proof(LINK_KEY, 'phone', session.k) } });
          } else {
            reply({ id: req.id, ok: false, error: 'Jeton refusé' });
            sock.end();
          }
        } else if (req.cmd === 'pair') {
          if (accept) reply({ id: req.id, ok: true, data: { key: LINK_KEY, deviceId: 'dev1', info: { model: 'Pixel', pc: req.pc } } });
          else { reply({ id: req.id, ok: false, error: 'Liaison refusée sur le téléphone (ou sans réponse).' }); sock.end(); }
        } else {
          reply({ id: req.id, ok: true, data: { echo: req.cmd, txt: 'é✓' } });
        }
      }
    });
    sock.on('error', () => {});
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

test('chiffrement : aller-retour, et rejet si le compteur ne correspond pas', () => {
  const key = crypto.randomBytes(32);
  const box = seal(key, 3, 'bonjour é');
  assert.strictEqual(open(key, 3, box), 'bonjour é');
  assert.throws(() => open(key, 4, box));
  assert.throws(() => open(crypto.randomBytes(32), 3, box));
});

test('première liaison : même code des deux côtés, puis commandes chiffrées', async () => {
  let phoneCode;
  const server = await fakePhone({ onCode: c => { phoneCode = c; } });
  const link = new LanLink('net:dev1', { host: '127.0.0.1', port: server.address().port });
  let pcCode, key;
  link.on('key', k => { key = k; });
  const info = await link.pair('MON-PC', c => { pcCode = c; });
  assert.match(pcCode, /^\d{6}$/);
  assert.strictEqual(pcCode, phoneCode);
  assert.strictEqual(info.pc, 'MON-PC');
  assert.deepStrictEqual(key, { key: LINK_KEY, deviceId: 'dev1' });
  assert.ok(link.connected);
  const r = await link.request('status');
  assert.deepStrictEqual(r, { echo: 'status', txt: 'é✓' });
  await link.close();
  server.close();
});

test('reconnexion avec la clé de liaison, et refus avec une mauvaise clé', async () => {
  const server = await fakePhone();
  const port = server.address().port;
  const ok = new LanLink('net:dev1', { host: '127.0.0.1', port, key: LINK_KEY });
  const info = await ok.connect();
  assert.strictEqual(info.model, 'Pixel');
  assert.strictEqual(info.proof, undefined);
  await ok.close();

  const bad = new LanLink('net:dev1', { host: '127.0.0.1', port, key: 'c'.repeat(64) });
  await assert.rejects(bad.connect(), /ne reconnaît plus ce PC/);
  server.close();
});

test('liaison refusée sur le téléphone', async () => {
  const server = await fakePhone({ accept: false });
  const link = new LanLink('net:dev1', { host: '127.0.0.1', port: server.address().port });
  await assert.rejects(link.pair('PC'), /refusée/);
  assert.ok(!link.connected);
  server.close();
});

test('recherche : réponses valides gardées, le reste ignoré', async () => {
  assert.strictEqual(parseReply(Buffer.from('nimporte'), '1.2.3.4'), null);
  assert.strictEqual(parseReply(Buffer.from('{"mobil":1,"type":"here"}'), '1.2.3.4'), null);
  assert.deepStrictEqual(parseReply(Buffer.from('{"mobil":1,"type":"here","id":"x","name":"A","port":28184}'), '1.2.3.4'),
    { id: 'x', name: 'A', host: '1.2.3.4', port: 28184 });

  const phone = dgram.createSocket('udp4');
  phone.on('message', (msg, rinfo) => {
    const m = JSON.parse(msg);
    if (m.type !== 'discover') return;
    phone.send(JSON.stringify({ mobil: 1, type: 'here', id: 'dev9', name: 'Galaxy', port: 28184 }), rinfo.port, rinfo.address);
  });
  await new Promise(r => phone.bind(0, '127.0.0.1', r));
  const found = await discover({ timeout: 500, port: phone.address().port, addresses: ['127.0.0.1'] });
  phone.close();
  assert.deepStrictEqual(found, [{ id: 'dev9', name: 'Galaxy', host: '127.0.0.1', port: 28184 }]);
});

test('adresses de diffusion calculées depuis le masque', () => {
  const list = broadcastAddresses({
    wifi: [{ family: 'IPv4', address: '192.168.1.37', netmask: '255.255.255.0', internal: false }],
    lo: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
    v6: [{ family: 'IPv6', address: 'fe80::1', netmask: 'ffff::', internal: false }],
  });
  assert.deepStrictEqual(list.sort(), ['192.168.1.255', '255.255.255.255']);
});
