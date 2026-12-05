const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Lien, deriveFromCode, seal, open, isCode, parseProfile, parseAbbreviations } = require('../src/lien');
const { activeDictionary, expandAtCaret, expandFinal } = require('../src/abreviations');

// Vecteurs produits par ma-voix-windows/src/features/sync/linkCrypto.ts (code de Ma Voix, WebCrypto).
const TS = {
  lookup: 'ab4d965f41798916ab6dc8f108f42ca9de25b0e6d041a31a78347eb0693b313d',
  wrapKey: 'd37921fbf4a638ecd26306e77262e33399b104c35d454ab4a6e860b0a70ef8c5',
  box: 'AWuQTz//NkThPMjQjVlJfctNzvKAmrwgbzwVNe+JzKoqcGx6zjzgTjIz3C3gGaME8c4xXJi3+u8tahmlwOOsuMQgf6aTQ+Wc2fRgrsBt3ufY7dpPLhcT7QSHt/lgcenVrc7tJOTfJOW401A4ADothMDuez50KiWh+tdLPMDG6EaMdZITz9B2PwpRpHmTT5hv7xH/FElk+nSjlBbdaoeckQaSLRCk7EWYXJYbeG7kQZ5oAvWJ8fgwBL9fFkSi+kh3k1E8mhcLpXBqPGVcciohjSb8CoLPkck+f1Camb4s5jChi1gCMU9Z/R7I8J0GKbdr/ffX70TZrBesjOR2zC7owNLMLbtjug+kZ7TXdzvejyBW',
  env: 'Ab/s3zmRryu2uDYtcsy4HUYDvNE33onoqc8sWwlB/IK8FlysyT5kJOxV1O+9K3tBLjPBXssKpzXFrjrk+B1OAle2pezG118RRwnyXxK4xM8UMrT/ZIhori9fZcmhL9n+VjFy73RWYs4PufZyTMM0rp/SE9icRSVDI7vo100DK+Pk9xyNwv5OT8rtkrsQL/AQsAHTCBfQ3d1h+O/mP6LrSI29xax/GPlZkNmUlINATbZO',
};
const KEY = Buffer.from([...Array(32).keys()]);

test('dérivation du code identique à Ma Voix (avec ou sans tiret, minuscules)', async () => {
  for (const code of ['ABCDE-23456', 'abcde23456', ' ABCDE 23456 ']) {
    const d = await deriveFromCode(code);
    assert.strictEqual(d.lookup, TS.lookup);
    assert.strictEqual(d.wrapKey.toString('hex'), TS.wrapKey);
  }
  assert.ok(isCode('ABCDE-23456'));
  assert.ok(!isCode('ABCDE-2345O')); // O n'existe pas dans l'alphabet
});

test('ouvre les paquets chiffrés par Ma Voix et refuse un paquet modifié', () => {
  const joined = JSON.parse(open(Buffer.from(TS.wrapKey, 'hex'), TS.box));
  assert.strictEqual(joined.profileName, 'Léa');
  assert.strictEqual(joined.key, KEY.toString('base64'));
  const env = JSON.parse(open(KEY, TS.env));
  assert.deepStrictEqual(env.value.custom, { stp: "s'il te plaît" });
  const bad = Buffer.from(TS.env, 'base64'); bad[20] ^= 1;
  assert.throws(() => open(KEY, bad.toString('base64')), /integrity/);
  assert.throws(() => open(Buffer.alloc(32, 7), TS.env));
});

test('aller-retour Node (le code TS de Ma Voix ouvre aussi ces paquets, vérifié à la main)', () => {
  const s = seal(KEY, 'Bonjour « é » 🙂');
  assert.strictEqual(Buffer.from(s, 'base64')[0], 1);
  assert.strictEqual(open(KEY, s), 'Bonjour « é » 🙂');
});

test('profil : seuls les contacts avec un numéro sont gardés, sans le reste du profil', () => {
  const p = parseProfile({
    name: 'Léa', socialSecurityNumber: '1 85 …', medicalInfo: { allergies: 'x' },
    emergencyContacts: [
      { id: '1', name: 'Maman', phone: '06 01 02 03 04', relation: 'mère' },
      { id: '2', name: 'Maman', phone: '+33 7 00 00 00 00' },
      { id: '3', name: 'Sans numéro', phone: '' },
      null,
    ],
  });
  assert.strictEqual(p.name, 'Léa');
  assert.deepStrictEqual(p.contacts, [{ name: 'Maman', relation: 'mère', numbers: ['06 01 02 03 04', '+33 7 00 00 00 00'] }]);
  assert.ok(!JSON.stringify(p).includes('allergies'));
  assert.deepStrictEqual(parseProfile(null).contacts, []);
});

test('abréviations : format Ma Voix, ancien format et valeurs invalides', () => {
  assert.deepStrictEqual(parseAbbreviations({ custom: { ' STP ': " s'il  te plaît " }, disabled: ['MDR'], plurals: { ami: { expansion: 'amis' } } }),
    { custom: { stp: "s'il te plaît" }, disabled: ['mdr'], plurals: { ami: 'amis' } });
  assert.deepStrictEqual(parseAbbreviations({ bjr: 'bonjour' }).custom, { bjr: 'bonjour' });
  assert.deepStrictEqual(parseAbbreviations([1, 2]), { custom: {}, disabled: [], plurals: {} });
});

test('développement à l’espace, comme dans Ma Voix', () => {
  const dict = activeDictionary({ custom: { stp: "s'il te plaît", kn: 'quelqu’un', ami: 'ami' }, disabled: ['mdr'], plurals: { ami: 'amis' } });
  const type = (text) => expandAtCaret(text, text.length, dict);
  assert.deepStrictEqual(type('bjr '), { value: 'bonjour ', caret: 8 });
  assert.strictEqual(type('Bjr,').value, 'Bonjour,');
  assert.strictEqual(type('merci stp ').value, "merci s'il te plaît ");
  assert.strictEqual(type('mdr '), null); // désactivée dans Ma Voix
  assert.strictEqual(type('bonjour '), null);
  assert.strictEqual(type("l'bjr "), null); // pas au milieu d'un mot
  assert.strictEqual(type('mes ami ').value, 'mes amis ');
  assert.strictEqual(type('3 ami ').value, '3 amis ');
  assert.strictEqual(type('un ami '), null);
  // Développement au milieu du texte (curseur pas à la fin).
  assert.deepStrictEqual(expandAtCaret('a bjr b', 6, dict), { value: 'a bonjour b', caret: 10 });
  assert.strictEqual(expandFinal('cv', dict), 'ça va');
  assert.strictEqual(expandFinal('ok ', dict), 'ok ');
});

// Faux serveur mavoix-sync : mêmes réponses que la fonction Supabase.
function fakeServer(groupKey, items) {
  const calls = [];
  const request = async (url, init) => {
    const b = JSON.parse(init.body);
    calls.push(b.action);
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (b.action === 'join') return b.lookup === TS.lookup ? reply(200, { box: TS.box }) : reply(404, { error: 'invalid_code' });
    if (b.token !== 'ab'.repeat(32)) return reply(403, { error: 'forbidden' });
    if (b.action === 'status') return reply(200, { items: Object.fromEntries(Object.entries(items).map(([k, v]) => [k, v.rev])) });
    if (b.action === 'get') return reply(200, { items: Object.fromEntries(b.items.filter(n => items[n]).map(n => [n, items[n]])) });
    return reply(400, { error: 'invalid_request' });
  };
  return { request, calls };
}
const fakeProtect = { encrypt: s => Buffer.from('X' + s), decrypt: b => b.toString().slice(1) };
const envelope = value => seal(KEY, JSON.stringify({ v: 1, at: new Date().toISOString(), value }));

test('relier avec un code, lire le profil et les abréviations, sans jamais rien envoyer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lien-'));
  const items = {
    profil: { rev: 3, data: envelope({ name: 'Léa', emergencyContacts: [{ id: '1', name: 'Papa', phone: '0611111111' }] }) },
    abreviations: { rev: 2, data: envelope({ custom: { stp: "s'il te plaît" }, disabled: [], plurals: {} }) },
  };
  const srv = fakeServer(KEY, items);
  const file = path.join(dir, 'lien.json');
  const lien = new Lien({ file, protect: fakeProtect, request: srv.request });
  await assert.rejects(lien.join('ZZZZZ-ZZZZZ'), /expiré/);
  assert.strictEqual(lien.status().linked, false);
  const st = await lien.join('abcde-23456');
  assert.strictEqual(st.linked, true);
  assert.strictEqual(lien.status().profileName, 'Léa');
  assert.deepStrictEqual(lien.contacts(), [{ name: 'Papa', relation: '', numbers: ['0611111111'] }]);
  assert.deepStrictEqual(lien.abbreviations().custom, { stp: "s'il te plaît" });
  assert.ok(!srv.calls.includes('put') && !srv.calls.includes('open') && !srv.calls.includes('invite'));
  // Le jeton et la clé ne sont jamais en clair sur le disque.
  const disk = fs.readFileSync(file, 'utf8');
  assert.ok(!disk.includes('ab'.repeat(32)) && !disk.includes('0611111111'));
  // Rien de nouveau : pas de « get ».
  srv.calls.length = 0;
  assert.strictEqual(await new Lien({ file, protect: fakeProtect, request: srv.request }).sync(), false);
  assert.deepStrictEqual(srv.calls, ['status']);
  // Nouvelle version des abréviations.
  items.abreviations = { rev: 5, data: envelope({ custom: { bjr2: 'bonjour à tous' } }) };
  const again = new Lien({ file, protect: fakeProtect, request: srv.request });
  assert.strictEqual(await again.sync(), true);
  assert.deepStrictEqual(again.abbreviations().custom, { bjr2: 'bonjour à tous' });
  again.leave();
  assert.ok(!fs.existsSync(file));
});

test('appareil retiré du groupe dans Ma Voix : délié proprement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lien-'));
  const srv = fakeServer(KEY, {});
  const lien = new Lien({ file: path.join(dir, 'l.json'), protect: fakeProtect, request: srv.request });
  await lien.join('ABCDE-23456');
  lien.secret.token = 'cd'.repeat(32);
  await assert.rejects(lien.sync(), /plus relié/);
  assert.strictEqual(lien.status().linked, false);
});

test('reprend le lien de Ma Voix Clavier (fichier jamais modifié) et trouve un code copié', async () => {
  const { readKeyboardLink, findCode } = require('../src/lien');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lien-'));
  const kb = path.join(dir, 'lien.json');
  const identite = { id: '0123456789abcdef0123456789abcdef', token: 'ab'.repeat(32), key: KEY.toString('base64'), profileId: 'P1', profileName: 'Profil principal' };
  const raw = '﻿' + JSON.stringify({ identite, rev: 4, hash: 'x' }); // comme le clavier (C#)
  fs.writeFileSync(kb, raw);
  assert.deepStrictEqual(readKeyboardLink(kb), identite);
  assert.strictEqual(readKeyboardLink(path.join(dir, 'absent.json')), null);
  fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ identite: { id: 'x' } }));
  assert.strictEqual(readKeyboardLink(path.join(dir, 'bad.json')), null);

  const items = { profil: { rev: 1, data: envelope({ emergencyContacts: [{ name: 'Papa', phone: '0611111111' }] }) } };
  const srv = fakeServer(KEY, items);
  const lien = new Lien({ file: path.join(dir, 'm.json'), protect: fakeProtect, request: srv.request });
  const st = await lien.adopt(readKeyboardLink(kb));
  assert.strictEqual(st.linked, true);
  assert.strictEqual(st.profileName, 'Profil principal');
  assert.strictEqual(lien.contacts()[0].name, 'Papa');
  assert.ok(!srv.calls.includes('join') && !srv.calls.includes('put'));
  assert.strictEqual(fs.readFileSync(kb, 'utf8'), raw);
  await assert.rejects(lien.adopt({ id: 'x' }), /illisible/);

  assert.strictEqual(findCode('ABCDE-23456'), 'ABCDE23456');
  assert.strictEqual(findCode('Code : abcde 23456 (10 min)'), 'ABCDE23456');
  assert.strictEqual(findCode('ABCDE23456'), 'ABCDE23456');
  assert.strictEqual(findCode('Bonjour tout le monde'), null);
  assert.strictEqual(findCode('ABCDE-2345O'), null);
  assert.strictEqual(findCode('XABCDE234567'), null);
});

test('lien : relie Ma Voix Clavier sans jamais remplacer un lien qui marche', () => {
  const { readKeyboardLink, writeKeyboardLink } = require('../src/lien');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clavier-'));
  const id = { id: 'a'.repeat(32), token: 'b'.repeat(64), key: Buffer.alloc(32, 7).toString('base64'), profileId: 'p1', profileName: 'Léa' };

  // Clavier pas installé (dossier absent) : rien n'est créé.
  const absent = path.join(base, 'absent', 'lien.json');
  assert.equal(writeKeyboardLink(absent, id), false);
  assert.equal(fs.existsSync(path.dirname(absent)), false);

  // Clavier installé, pas relié : lien écrit au format de LienClavier (UTF-8 sans BOM).
  const file = path.join(base, 'lien.json');
  assert.equal(writeKeyboardLink(file, id), true);
  const raw = fs.readFileSync(file);
  assert.notEqual(raw[0], 0xef);
  assert.deepEqual(JSON.parse(raw.toString('utf8')), { identite: id, rev: 0, hash: '' });
  assert.deepEqual(readKeyboardLink(file), id);

  // Lien valide déjà là (même autre profil) : jamais remplacé.
  const other = { ...id, id: 'c'.repeat(32), profileName: 'Autre' };
  fs.writeFileSync(file, JSON.stringify({ identite: other, rev: 4, hash: 'x' }));
  const before = fs.readFileSync(file, 'utf8');
  assert.equal(writeKeyboardLink(file, id), false);
  assert.equal(fs.readFileSync(file, 'utf8'), before);

  // Fichier illisible : gardé à côté, puis remplacé par un lien valide.
  fs.writeFileSync(file, '{ pas du json');
  assert.equal(writeKeyboardLink(file, id), true);
  assert.equal(fs.readFileSync(file + '.illisible', 'utf8'), '{ pas du json');

  // Identité incomplète : rien.
  fs.unlinkSync(file);
  assert.equal(writeKeyboardLink(file, { ...id, token: 'court' }), false);
  assert.equal(fs.existsSync(file), false);
});
