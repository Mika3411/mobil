const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { CompanionLink } = require('../src/companion');

// Faux téléphone minimal pour tester le protocole (lignes JSON, réponses par id, événements).
function fakePhone() {
  return new Promise(resolve => {
    const srv = net.createServer(s => {
      let buf = '';
      s.setEncoding('utf8');
      s.on('data', c => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const r = JSON.parse(buf.slice(0, i));
          buf = buf.slice(i + 1);
          if (r.cmd === 'echo') s.write(JSON.stringify({ id: r.id, ok: true, data: r }) + '\n');
          if (r.cmd === 'fail') s.write(JSON.stringify({ id: r.id, ok: false, error: 'non' }) + '\n');
          if (r.cmd === 'push') s.write(JSON.stringify({ event: 'sms.received', data: { body: 'yo' } }) + '\n');
        }
      });
    }).listen(0, '127.0.0.1', () => resolve(srv));
  });
}

test('requêtes, erreurs et événements', async () => {
  const srv = await fakePhone();
  const link = new CompanionLink('x', null);
  link.port = srv.address().port;
  await link.openSocket();

  // Un paramètre nommé « id » ne doit pas écraser l'identifiant de la requête.
  const r = await link.request('echo', { id: 999, photoId: 5 });
  assert.equal(r.cmd, 'echo');
  assert.equal(r.photoId, 5);
  assert.notEqual(r.id, 999);

  await assert.rejects(link.request('fail'), /non/);

  const ev = new Promise(res => link.once('event', (name, data) => res([name, data])));
  link.socket.write(JSON.stringify({ id: 0, cmd: 'push' }) + '\n');
  assert.deepEqual(await ev, ['sms.received', { body: 'yo' }]);

  link.dropSocket();
  srv.close();
});
