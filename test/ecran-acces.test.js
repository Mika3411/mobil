const test = require('node:test');
const assert = require('node:assert');
const { withService, grantScreenAccess, SERVICE } = require('../src/ecran-acces');

test('ajoute notre service sans retirer ceux déjà actifs', () => {
  const samsung = 'com.samsung.accessibility/com.samsung.accessibility.assistantmenu.serviceframework.AssistantMenuService';
  assert.strictEqual(withService(samsung), `${samsung}:${SERVICE}`);
  assert.strictEqual(withService('null'), SERVICE);
  assert.strictEqual(withService(''), SERVICE);
});

test('ne l’ajoute pas deux fois (forme longue ou courte)', () => {
  assert.strictEqual(withService(SERVICE), SERVICE);
  assert.strictEqual(withService('a/b:app.mobil.companion/.EcranAccessibilite'), 'a/b:app.mobil.companion/.EcranAccessibilite');
});

test('commandes adb envoyées une fois par le câble', async () => {
  const calls = [];
  const fake = { run: async (args) => { calls.push(args.slice(1).join(' ')); return args.includes('get') ? 'x/y\n' : ''; } };
  await grantScreenAccess(fake, 'S1');
  assert.deepStrictEqual(calls, [
    'appops set app.mobil.companion PROJECT_MEDIA allow',
    'appops set app.mobil.companion SYSTEM_ALERT_WINDOW allow',
    'settings get secure enabled_accessibility_services',
    `settings put secure enabled_accessibility_services x/y:${SERVICE}`,
    'settings put secure accessibility_enabled 1',
    'settings put global adb_allowed_connection_time 0',
  ]);
});
