const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Duplex } = require('stream');
const a = require('../src/adb');
const { Store } = require('../src/store');
const { BluetoothLink } = require('../src/companion');
const { isBluetoothPort } = require('../src/bluetooth');

test('parseMdns', () => {
  const out = `List of discovered mdns services
adb-R58M123-AbCdEf\t_adb-tls-connect._tcp\t192.168.1.42:41245
mobil-XyZ123\t_adb-tls-pairing._tcp.\t192.168.1.42:37011
`;
  assert.deepEqual(a.parseMdns(out), [
    { name: 'adb-R58M123-AbCdEf', type: '_adb-tls-connect._tcp', address: '192.168.1.42:41245' },
    { name: 'mobil-XyZ123', type: '_adb-tls-pairing._tcp', address: '192.168.1.42:37011' },
  ]);
});

test('texte du QR code Android', () => {
  assert.equal(a.qrPairingText('mobil-abc', 'secret'), 'WIFI:T:ADB;S:mobil-abc;P:secret;;');
});

test('Store garde la clé, le port et l\'adresse Wi‑Fi', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobil-')), 'mobil.json');
  const s = new Store(file);
  s.rememberKey('dev1', 'k'.repeat(64), 'Google Pixel 8');
  s.setPort('dev1', 'COM7');
  s.setLan('dev1', '192.168.1.37', 28184);
  const again = new Store(file);
  assert.deepEqual(again.phones(), [{ id: 'dev1', name: 'Google Pixel 8', btPort: 'COM7', hasKey: true, lanHost: '192.168.1.37' }]);
  assert.equal(again.phone('dev1').lanPort, 28184);
  assert.equal(again.phone('dev1').key, 'k'.repeat(64));
  again.forget('dev1');
  assert.deepEqual(new Store(file).phones(), []);
});

test('reconnaît les ports Bluetooth Windows', () => {
  assert.ok(isBluetoothPort({ path: 'COM7', pnpId: 'BTHENUM\\{00001101-0000-1000-8000-00805F9B34FB}_LOCALMFG&0002\\7&1' }));
  assert.ok(!isBluetoothPort({ path: 'COM3', pnpId: 'USB\\VID_2341&PID_0043\\1' }));
});

// Faux téléphone Bluetooth : flux duplex qui répond au protocole.
function fakeBtPhone(expectedKey) {
  const phone = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      for (const line of chunk.toString().split('\n').filter(Boolean)) {
        const r = JSON.parse(line);
        let reply;
        if (r.cmd === 'hello') reply = r.token === expectedKey
          ? { id: r.id, ok: true, data: { model: 'Pixel 8' } }
          : { id: r.id, ok: false, error: 'Jeton refusé' };
        else reply = { id: r.id, ok: true, data: { battery: { level: 50 } } };
        this.push(JSON.stringify(reply) + '\n');
      }
      cb();
    },
  });
  phone.close = () => phone.destroy();
  return phone;
}

test('BluetoothLink : clé acceptée', async () => {
  const link = new BluetoothLink('bt:dev1', { path: 'COM7', key: 'abc', openPort: async () => fakeBtPhone('abc') });
  const info = await link.connect();
  assert.equal(info.model, 'Pixel 8');
  assert.equal((await link.request('status')).battery.level, 50);
  await link.close();
});

test('BluetoothLink : sans clé, message clair', async () => {
  const link = new BluetoothLink('bt:x', { path: 'COM7', key: null, openPort: async () => fakeBtPhone('abc') });
  await assert.rejects(link.connect(), /une fois par câble ou Wi‑Fi/);
});

test('BluetoothLink : clé refusée', async () => {
  const link = new BluetoothLink('bt:x', { path: 'COM7', key: 'mauvaise', openPort: async () => fakeBtPhone('abc') });
  await assert.rejects(link.connect(), /refusé la clé/);
});

test("taille de l'écran et position de la fenêtre du téléphone", () => {
  const a = require('../src/adb');
  assert.deepEqual(a.parseWmSize('Physical size: 1080x2340\n'), { width: 1080, height: 2340 });
  assert.deepEqual(a.parseWmSize('Physical size: 1080x2340\nOverride size: 720x1560\n'), { width: 720, height: 1560 });
  assert.equal(a.parseWmSize('rien'), null);
  const { Mirror } = require('../src/mirror');
  const args = new Mirror().buildArgs('X', { windowX: 100.4, windowY: 40, windowHeight: 900 });
  assert.deepEqual(args.slice(-6), ['--window-x', '100', '--window-y', '40', '--window-height', '900']);
});

test('défilement : glissement vers le haut ou le bas', () => {
  const a = require('../src/adb');
  assert.deepEqual(a.scrollSwipe({ width: 1080, height: 2340 }, 'down'), [540, 810, 540, 324]);
  assert.deepEqual(a.scrollSwipe({ width: 2340, height: 1080 }, 'up'), [540, 324, 540, 810]);
});

test('suivi de la fenêtre : lecture des lignes', () => {
  const f = require('../src/follow');
  assert.deepEqual(f.parseLine('746 71 427 961 0 1'), { x: 746, y: 71, width: 427, height: 961, minimized: false, foreground: true });
  assert.equal(f.parseLine('bla'), null);
  assert.match(f.script(1234, '5678', 99), /\[IntPtr\]5678/);
});

test('adresses Wi‑Fi adb à mémoriser', () => {
  const a = require('../src/adb');
  const devices = a.parseDevices(`List of devices attached
RFCX90VPBHV            device usb:1-1 product:e1sxeea model:SM_S921B device:e1s transport_id:1
192.168.1.106:5555     device product:e1sxeea model:SM_S921B device:e1s transport_id:3
192.168.1.20:5555      offline
adb-R58M123-AbCdEf._adb-tls-connect._tcp device
`);
  assert.deepEqual(a.tcpipHosts(devices), ['192.168.1.106:5555']);
});

test('mémorise les adresses adb en Wi‑Fi', () => {
  const { Store } = require('../src/store');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobil-')), 's.json');
  const s = new Store(f);
  s.addAdbHost('192.168.1.106:5555');
  s.addAdbHost('192.168.1.106:5555');
  s.addAdbHost('192.168.1.20:5555');
  assert.deepEqual(new Store(f).adbHosts(), ['192.168.1.20:5555', '192.168.1.106:5555']);
  s.removeAdbHost('192.168.1.20:5555');
  assert.deepEqual(new Store(f).adbHosts(), ['192.168.1.106:5555']);
});

test('version de l\'app compagnon lue dans dumpsys', () => {
  const c = require('../src/companion');
  assert.equal(c.parseVersionCode('    versionCode=3 minSdk=26 targetSdk=35\n'), 3);
  assert.equal(c.parseVersionCode(''), 0);
  assert.ok(c.COMPANION_VERSION >= 4);
});
