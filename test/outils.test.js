const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { secureTools, cleanOldTools } = require('../src/outils');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'outils-')); }

test('copie les outils, puis sert la copie même si l’original disparaît', () => {
  const res = tmp(), safe = path.join(tmp(), '0.8.7');
  fs.mkdirSync(path.join(res, 'scrcpy'));
  fs.writeFileSync(path.join(res, 'scrcpy', 'scrcpy.exe'), 'x');
  fs.writeFileSync(path.join(res, 'companion.apk'), 'apk');
  assert.strictEqual(secureTools(res, safe, ['scrcpy', 'companion.apk']), safe);
  fs.rmSync(path.join(res, 'scrcpy'), { recursive: true });
  fs.rmSync(path.join(res, 'companion.apk'));
  assert.strictEqual(secureTools(res, safe, ['scrcpy', 'companion.apk']), safe);
  assert.ok(fs.existsSync(path.join(safe, 'scrcpy', 'scrcpy.exe')));
  assert.ok(fs.existsSync(path.join(safe, 'companion.apk')));
});

test('rien à copier ni de copie : null', () => {
  assert.strictEqual(secureTools(tmp(), path.join(tmp(), 'v'), ['scrcpy']), null);
});

test('supprime les copies des anciennes versions', () => {
  const root = tmp();
  for (const v of ['0.8.5', '0.8.6', '0.8.7']) fs.mkdirSync(path.join(root, v));
  cleanOldTools(root, '0.8.7');
  assert.deepStrictEqual(fs.readdirSync(root), ['0.8.7']);
});
