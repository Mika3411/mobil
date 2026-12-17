const test = require('node:test');
const assert = require('node:assert');
const { cleanParams, COMMANDS } = require('../src/ecran');
const { withAccess, prepare, ACCESS } = require('../src/sansdebogage');

test('écran : positions bornées entre 0 et 1, valeurs invalides refusées', () => {
  assert.deepEqual(cleanParams('screen.tap', { x: 1.4, y: -2 }), { x: 1, y: 0 });
  assert.throws(() => cleanParams('screen.tap', { x: 'a', y: 0 }));
  const s = cleanParams('screen.swipe', { x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.2, ms: 99999 });
  assert.equal(s.ms, 3000);
});

test('écran : touches et texte vérifiés, aucun paramètre en trop', () => {
  assert.deepEqual(cleanParams('screen.key', { key: 'home', id: 3 }), { key: 'home' });
  assert.throws(() => cleanParams('screen.key', { key: 'reboot' }));
  assert.throws(() => cleanParams('screen.text', { text: '' }));
  assert.throws(() => cleanParams('screen.text', { text: 'x'.repeat(5001) }));
  assert.deepEqual(cleanParams('screen.text', { text: 'Ça va ? 😀' }), { text: 'Ça va ? 😀' });
  assert.deepEqual(cleanParams('screen.erase', { cmd: 'x' }), {});
  assert.ok(!COMMANDS.has('contacts.delete'));
});

test('sans débogage : ajoute notre service sans retirer les autres', () => {
  assert.equal(withAccess('null'), ACCESS);
  assert.equal(withAccess(''), ACCESS);
  assert.equal(withAccess('com.a/.X'), `com.a/.X:${ACCESS}`);
  assert.equal(withAccess(`com.a/.X:${ACCESS}`), null);
  assert.equal(withAccess('com.a/.X:app.mobil.companion/.ScreenAccess'), null);
});

test('sans débogage : commandes adb envoyées', async () => {
  const calls = [];
  const adb = { run: async args => { calls.push(args.join(' ')); return args.includes('get') ? 'com.a/.X\n' : ''; } };
  const r = await prepare(adb, 'S');
  assert.deepEqual(r, { projection: true, access: true, noExpiry: true });
  assert.ok(calls.includes('shell appops set app.mobil.companion PROJECT_MEDIA allow'));
  assert.ok(calls.includes(`shell settings put secure enabled_accessibility_services 'com.a/.X:${ACCESS}'`));
  assert.ok(calls.includes('shell settings put secure accessibility_enabled 1'));
  assert.ok(calls.includes('shell settings put global adb_allowed_connection_time 0'));
});
