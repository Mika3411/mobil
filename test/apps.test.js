const test = require('node:test');
const assert = require('node:assert');
const { parseLauncherActivities, nameFromPackage, buildAppList, fold } = require('../src/apps');

test('liste du lanceur : paquets uniques', () => {
  const out = '163 activities found:\n    com.android.chrome/com.google.android.apps.chrome.Main\n    com.alibaba.aliexpresshd/com.aliexpress.Main\n    com.android.chrome/.Other\nfoo\n';
  assert.deepStrictEqual(parseLauncherActivities(out), ['com.android.chrome', 'com.alibaba.aliexpresshd']);
});

test('nom de repli tiré du paquet', () => {
  assert.strictEqual(nameFromPackage('com.alibaba.aliexpresshd'), 'Aliexpresshd');
});

test('liste : vrais noms, tri, système', () => {
  const l = buildAppList(['b.x.zeta', 'fr.gouv.amendes'], { 'fr.gouv.amendes': 'Amendes.gouv' }, new Set(['fr.gouv.amendes']));
  assert.deepStrictEqual(l.map(a => [a.label, a.system]), [['Amendes.gouv', false], ['Zeta', true]]);
});

test('recherche sans accents ni majuscules', () => {
  assert.ok(fold('Âge Légal').includes('age'));
  assert.ok(fold('AliExpress').includes(fold('aliexpress')));
});
