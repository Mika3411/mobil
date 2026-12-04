const test = require('node:test');
const assert = require('node:assert');
const a = require('../src/adb');
const { Mirror } = require('../src/mirror');

test('parseDevices : USB, Wi‑Fi, non autorisé', () => {
  const out = `List of devices attached
R58M123ABC             device usb:1-1 product:beyond1 model:SM_G973F device:beyond1 transport_id:1
192.168.1.42:5555      device product:beyond1 model:SM_G973F device:beyond1 transport_id:2
emulator-5554          unauthorized transport_id:3

`;
  const d = a.parseDevices(out);
  assert.equal(d.length, 3);
  assert.deepEqual(d[0], { serial: 'R58M123ABC', state: 'device', model: 'SM G973F', wifi: false });
  assert.equal(d[1].wifi, true);
  assert.equal(d[2].state, 'unauthorized');
});

test('parseBattery', () => {
  assert.deepEqual(a.parseBattery('  AC powered: false\n  status: 2\n  level: 87\n'), { level: 87, charging: true });
  assert.deepEqual(a.parseBattery('  status: 3\n  level: 12\n'), { level: 12, charging: false });
});

test('parseWlanIp', () => {
  const out = '30: wlan0: <BROADCAST,MULTICAST,UP> mtu 1500\n    inet 192.168.1.42/24 brd 192.168.1.255 scope global wlan0\n';
  assert.equal(a.parseWlanIp(out), '192.168.1.42');
  assert.equal(a.parseWlanIp(''), null);
});

test('parseDf', () => {
  const out = 'Filesystem     1K-blocks     Used Available Use% Mounted on\n/dev/fuse     115000000 60000000  55000000  53% /storage/emulated\n';
  assert.deepEqual(a.parseDf(out), { total: 115000000 * 1024, used: 60000000 * 1024 });
});

test('parseLs trie dossiers puis fichiers', () => {
  const r = a.parseLs('photo.jpg\nDCIM/\nAndroid/\nnote.txt\n');
  assert.deepEqual(r.map(e => e.name), ['Android', 'DCIM', 'note.txt', 'photo.jpg']);
  assert.equal(r[0].dir, true);
});

test('shQuote échappe les apostrophes', () => {
  assert.equal(a.shQuote("l'été"), "'l'\\''été'");
});

test('normRemote reste dans le stockage', () => {
  assert.equal(a.normRemote('/sdcard/DCIM/../Download'), '/sdcard/Download');
  assert.throws(() => a.normRemote('/sdcard/../../data'));
  assert.throws(() => a.normRemote('/system'));
});

test('Mirror.buildArgs', () => {
  const m = new Mirror();
  const args = m.buildArgs('abc', { maxSize: 1600, bitrate: 8, screenOff: true, stayAwake: true }, 'Pixel');
  assert.deepEqual(args, ['-s', 'abc', '--window-title', 'Pixel', '--max-size', '1600', '--video-bit-rate', '8M', '--turn-screen-off', '--stay-awake']);
});

test('parseContacts : regroupé par contact, favoris en premier, numéros sans doublon', () => {
  const out = [
    'Row: 0 contact_id=7, display_name=Zoé, data1=06 11 22 33 44, starred=0',
    'Row: 1 contact_id=3, display_name=Alain Dupont, Fils, data1=+33 6 55 66 77 88, starred=0',
    'Row: 2 contact_id=7, display_name=Zoé, data1=0611223344, starred=0',
    'Row: 3 contact_id=7, display_name=Zoé, data1=01 02 03 04 05, starred=0',
    'Row: 4 contact_id=9, display_name=Maman, data1=06 00 00 00 01, starred=1',
    'Row: 5 contact_id=4, display_name=NULL, data1=12, starred=0',
    'No result found.',
  ].join('\n');
  assert.deepEqual(a.parseContacts(out), [
    { id: 9, name: 'Maman', starred: true, numbers: ['06 00 00 00 01'] },
    { id: 3, name: 'Alain Dupont, Fils', starred: false, numbers: ['+33 6 55 66 77 88'] },
    { id: 7, name: 'Zoé', starred: false, numbers: ['06 11 22 33 44', '01 02 03 04 05'] },
  ]);
});
test('parseAppList : libellés avec espaces, apps système et installées, tri', () => {
  const { parseAppList } = require('../src/mirror');
  const out = [
    '[server] INFO: List of apps:',
    ' * Horloge                        com.sec.android.app.clockpackage',
    ' - AirDroid Cast                  com.sand.aircast',
    ' * Appareil photo                 com.sec.android.app.camera',
    'INFO: rien',
  ].join('\n');
  assert.deepEqual(parseAppList(out), [
    { label: 'AirDroid Cast', pkg: 'com.sand.aircast', system: false },
    { label: 'Appareil photo', pkg: 'com.sec.android.app.camera', system: true },
    { label: 'Horloge', pkg: 'com.sec.android.app.clockpackage', system: true },
  ]);
});

test('Mirror.buildArgs : une app seule sur un écran virtuel, paquet vérifié', () => {
  const args = new Mirror().buildArgs('X', { app: 'com.sec.android.app.clockpackage' }, 'Horloge');
  assert.deepEqual(args.slice(-4), ['--new-display', '--start-app=com.sec.android.app.clockpackage', '--no-vd-destroy-content', '--display-ime-policy=local']);
  assert.throws(() => new Mirror().buildArgs('X', { app: 'com.x;rm -rf' }, 'T'));
});

test('photos : noms sûrs et sans écrasement', () => {
  const { safeName, uniqueName } = require('../src/photos');
  assert.equal(safeName('/sdcard/DCIM/a:b?.jpg'), 'a_b_.jpg');
  assert.equal(safeName('CON.jpg'), 'photo.jpg');
  assert.equal(safeName(''), 'photo.jpg');
  const taken = new Set(['IMG.jpg', 'IMG (2).jpg']);
  assert.equal(uniqueName('IMG.jpg', n => taken.has(n)), 'IMG (3).jpg');
  assert.equal(uniqueName('new.jpg', n => taken.has(n)), 'new.jpg');
});

test('corbeille : chemins de photos et noms de fichiers vérifiés', () => {
  assert.equal(a.trashablePath('/sdcard/DCIM/Camera/IMG_1.jpg'), '/sdcard/DCIM/Camera/IMG_1.jpg');
  assert.equal(a.trashablePath('/storage/emulated/0/Pictures/x.jpg'), '/storage/emulated/0/Pictures/x.jpg');
  for (const bad of ['/system/x.jpg', '/sdcard/../data/x', '/sdcard/Mobil/Corbeille/x.jpg', 'sdcard/x.jpg', '/sdcard/a\nb']) {
    assert.throws(() => a.trashablePath(bad), bad);
  }
  assert.equal(a.trashName('IMG (2).jpg'), 'IMG (2).jpg');
  for (const bad of ['../x.jpg', 'a/b.jpg', '.mobil-index.json', '']) assert.throws(() => a.trashName(bad), bad);
});

test('désinstallation : jamais une app système ni Ma Voix Compagnon', () => {
  const user = a.parsePmList('package:com.sand.aircast\npackage:app.mobil.companion\r\npackage:com.test.demo\nbruit\n');
  assert.deepEqual([...user].sort(), ['app.mobil.companion', 'com.sand.aircast', 'com.test.demo']);
  assert.equal(a.uninstallRefusal('com.sand.aircast', user), null);
  assert.match(a.uninstallRefusal('app.mobil.companion', user), /Compagnon/);
  assert.match(a.uninstallRefusal('com.android.chrome', user), /système/);
  assert.match(a.uninstallRefusal('com.x;rm -rf /', user), /inconnue/);
});

test('parseRotation : rotation réellement affichée', () => {
  assert.equal(a.parseRotation('  mCurrentRotation=ROTATION_90 mLastOrientation=-1'), 1);
  assert.equal(a.parseRotation('mCurrentRotation=ROTATION_0'), 0);
  assert.equal(a.parseRotation('mCurrentRotation=3'), 3);
  assert.equal(a.parseRotation('rien'), null);
});

test('écrire : découpage du texte et échappement pour « input text »', () => {
  const { splitText, inputTextArg, asciiFallback, typeText } = require('../src/typing');
  assert.deepEqual(splitText('Bonjour été\nOK'), [
    { type: 'ascii', value: 'Bonjour ' }, { type: 'unicode', value: 'é' }, { type: 'ascii', value: 't' },
    { type: 'unicode', value: 'é' }, { type: 'enter', value: '' }, { type: 'ascii', value: 'OK' },
  ]);
  assert.equal(inputTextArg("l'heure & 50%"), "'l'\\''heure%s&%s50\\%'");
  assert.equal(asciiFallback('Noël, œuf… « ça »'), 'Noel, oeuf... " ca "');
  const calls = [];
  return typeText(async a => { calls.push(a[1]); }, 'X', 42, 'a b\né', null).then(r => {
    assert.deepEqual(calls, ["input -d 42 text 'a%sb'", 'input -d 42 keyevent KEYCODE_ENTER', "input -d 42 text 'e'"]);
    assert.equal(r.degraded, true);
  });
});
