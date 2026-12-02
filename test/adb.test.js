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
