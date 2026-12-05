const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { startBridge } = require('../src/pont');

function call(port, method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => resolve({ code: res.statusCode, body: JSON.parse(d) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test('pont : jeton, envoi de SMS et d\'appel, refus des pages web', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pont-')), 'pont.json');
  const sent = [];
  let linked = true;
  const link = { info: { model: 'Pixel' }, request: async (cmd, p) => { sent.push([cmd, p]); return cmd === 'contacts.list' ? [{ name: 'Maman', numbers: [{ number: '0601020304' }] }] : true; } };
  const b = await startBridge({ file, phone: () => (linked ? link : null), port: 0 });
  const conf = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(conf.port, b.port);
  const h = { 'X-MaVoix-Jeton': conf.jeton, 'Content-Type': 'application/json' };

  assert.equal((await call(b.port, 'GET', '/etat', {})).code, 401);
  assert.equal((await call(b.port, 'GET', '/etat', { ...h, Origin: 'https://exemple.fr' })).code, 403);
  assert.deepEqual((await call(b.port, 'GET', '/etat', h)).body.data, { relie: true, telephone: 'Pixel', maVoix: { relie: false, groupe: null, delie: false } });
  assert.deepEqual((await call(b.port, 'GET', '/contacts', h)).body.data, [{ name: 'Maman', numbers: ['0601020304'] }]);

  assert.equal((await call(b.port, 'POST', '/sms', h, { to: '06 01 02 03 04', body: 'Bonjour' })).code, 200);
  assert.equal((await call(b.port, 'POST', '/sms', h, { to: 'abc', body: 'x' })).code, 400);
  assert.equal((await call(b.port, 'POST', '/sms', h, { to: '0601', body: '  ' })).code, 400);
  assert.equal((await call(b.port, 'POST', '/appel', h, { number: '+33601020304' })).code, 200);
  assert.deepEqual(sent.slice(1), [['sms.send', { to: '06 01 02 03 04', body: 'Bonjour' }], ['call.dial', { number: '+33601020304' }]]);

  linked = false;
  assert.equal((await call(b.port, 'POST', '/sms', h, { to: '0601', body: 'x' })).code, 503);
  b.close();
  assert.equal(fs.existsSync(file), false);
});

test('pont : Ma Voix (page web) doit être autorisé une fois', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pont-')), 'pont.json');
  const tokens = new Map();
  let answer = false, asked = 0;
  const link = { info: {}, request: async () => true };
  const b = await startBridge({ file, port: 0, phone: () => link, askWeb: async () => { asked++; return answer; },
    webTokens: { get: o => tokens.get(o) || null, set: (o, t) => tokens.set(o, t) } });
  const O = { Origin: 'https://mavoix.netlify.app', 'Content-Type': 'application/json' };

  const pre = await new Promise(r => http.request({ host: '127.0.0.1', port: b.port, method: 'OPTIONS', path: '/sms', headers: O }, r).end());
  assert.equal(pre.statusCode, 204);
  assert.equal(pre.headers['access-control-allow-origin'], 'https://mavoix.netlify.app');
  assert.equal(pre.headers['access-control-allow-private-network'], 'true');

  assert.equal((await call(b.port, 'POST', '/sms', O, { to: '0601', body: 'x' })).code, 401);
  assert.equal((await call(b.port, 'POST', '/autoriser', O, {})).code, 403);
  answer = true;
  const ok = await call(b.port, 'POST', '/autoriser', O, {});
  assert.equal(ok.code, 200);
  assert.equal(asked, 2);
  const h = { ...O, 'X-MaVoix-Jeton': ok.body.data.jeton };
  assert.equal((await call(b.port, 'POST', '/sms', h, { to: '0601', body: 'x' })).code, 200);
  // Le jeton du fichier (applis du PC) ne marche pas depuis une page web.
  assert.equal((await call(b.port, 'POST', '/sms', { ...O, 'X-MaVoix-Jeton': b.token }, { to: '0601', body: 'x' })).code, 401);
  b.close();
});

test('pont : contacts du profil Ma Voix quand le téléphone n\'en donne pas', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pont-')), 'pont.json');
  let phoneList = [];
  let linked = true;
  const link = { info: {}, request: async () => phoneList };
  const extra = [{ name: 'Papa', numbers: ['0611111111'] }, { name: 'Vide', numbers: [] }];
  const b = await startBridge({ file, phone: () => (linked ? link : null), extraContacts: () => extra, port: 0 });
  const h = { 'X-MaVoix-Jeton': JSON.parse(fs.readFileSync(file, 'utf8')).jeton };
  assert.deepEqual((await call(b.port, 'GET', '/contacts', h)).body.data, [{ name: 'Papa', numbers: ['0611111111'] }]);
  phoneList = [{ name: 'Maman', numbers: ['0601020304'] }];
  assert.deepEqual((await call(b.port, 'GET', '/contacts', h)).body.data, [{ name: 'Maman', numbers: ['0601020304'] }]);
  linked = false;
  assert.deepEqual((await call(b.port, 'GET', '/contacts', h)).body.data, [{ name: 'Papa', numbers: ['0611111111'] }]);
  b.close();
});

test('pont : Ma Voix envoie son code de liaison (POST /lien)', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pont-')), 'pont.json');
  const codes = [];
  const b = await startBridge({ file, phone: () => null, onLien: async c => { codes.push(c); return { profileName: 'Léa' }; }, port: 0 });
  const h = { 'X-MaVoix-Jeton': JSON.parse(fs.readFileSync(file, 'utf8')).jeton, 'Content-Type': 'application/json' };
  assert.equal((await call(b.port, 'POST', '/lien', {}, { code: 'ABCDE-23456' })).code, 401);
  assert.equal((await call(b.port, 'POST', '/lien', h, { code: 'pas un code' })).code, 400);
  const r = await call(b.port, 'POST', '/lien', h, { code: 'abcde-23456' });
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.data, { profileName: 'Léa' });
  assert.deepEqual(codes, ['ABCDE23456']);
  b.close();
});

test('pont : /etat dit à Ma Voix si Ma Voix Mobile est déjà relié à son groupe', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pont-')), 'pont.json');
  let st = { linked: false, left: true };
  const b = await startBridge({ file, phone: () => null, lienState: () => st, port: 0 });
  const h = { 'X-MaVoix-Jeton': JSON.parse(fs.readFileSync(file, 'utf8')).jeton };
  assert.deepEqual((await call(b.port, 'GET', '/etat', h)).body.data.maVoix, { relie: false, groupe: null, delie: true });
  st = { linked: true, id: 'a'.repeat(32), left: true };
  const m = (await call(b.port, 'GET', '/etat', h)).body.data.maVoix;
  assert.deepEqual(m, { relie: true, groupe: require('crypto').createHash('sha256').update('a'.repeat(32)).digest('hex'), delie: false });
  b.close();
});
