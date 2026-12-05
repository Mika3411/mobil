const test = require('node:test');
const assert = require('node:assert');
const { classify, ringingCall, Deduper, fingerprint, callTitle } = require('../src/alerts');

const n = o => ({ key: 'k', title: 'Léa', text: 'Salut', ...o });

test('messageries, mails et Ma Voix Aidant sont importants', () => {
  for (const pkg of ['com.whatsapp', 'com.whatsapp.w4b', 'com.facebook.orca', 'org.thoughtcrime.securesms',
    'org.telegram.messenger', 'com.instagram.android', 'com.snapchat.android',
    'com.google.android.gm', 'com.microsoft.office.outlook', 'com.samsung.android.email.provider',
    'com.yahoo.mobile.client.android.mail', 'ch.protonmail.android', 'com.ma.voix.aidant']) {
    assert.strictEqual(classify(n({ package: pkg })).kind, 'toast', pkg);
  }
});

test('les applis SMS sont importantes et marquées sms', () => {
  const r = classify(n({ package: 'com.google.android.apps.messaging' }));
  assert.strictEqual(r.kind, 'toast');
  assert.strictEqual(r.sms, true);
  assert.strictEqual(classify(n({ package: 'com.samsung.android.messaging' })).sms, true);
});

test('catégorie message ou mail : importante même pour une appli inconnue', () => {
  assert.strictEqual(classify(n({ package: 'x.y', category: 'msg' })).kind, 'toast');
  assert.strictEqual(classify(n({ package: 'x.y', category: 'email' })).kind, 'toast');
  assert.strictEqual(classify(n({ package: 'x.y', category: 'missed_call' })).kind, 'toast');
});

test('les autres notifications ne sont montrées qu’en mode « toutes »', () => {
  const pub = n({ package: 'com.amazon.mShop.android.shopping', category: 'promo' });
  assert.strictEqual(classify(pub).kind, 'skip');
  assert.strictEqual(classify(pub, 'all').kind, 'toast');
  assert.strictEqual(classify(n({ package: 'com.whatsapp' }), 'none').kind, 'skip');
});

test('silencieuses, en cours, résumés de groupe et vides sont ignorées', () => {
  assert.strictEqual(classify(n({ package: 'com.whatsapp', silent: true })).kind, 'skip');
  assert.strictEqual(classify(n({ package: 'com.whatsapp', ongoing: true })).kind, 'skip');
  assert.strictEqual(classify(n({ package: 'com.whatsapp', groupSummary: true })).kind, 'skip');
  assert.strictEqual(classify(n({ package: 'com.spotify.music', category: 'transport' }), 'all').kind, 'skip');
  assert.strictEqual(classify({ package: 'com.whatsapp', title: '', text: '' }).kind, 'skip');
});

test('appel WhatsApp vidéo entrant : sonne, même en mode « aucune »', () => {
  const wa = n({ package: 'com.whatsapp', category: 'call', ongoing: true, fullScreen: true, title: 'Léa', text: 'Appel vidéo entrant' });
  const r = classify(wa, 'none');
  assert.strictEqual(r.kind, 'call');
  assert.strictEqual(r.video, true);
  assert.strictEqual(r.phone, false);
  assert.strictEqual(callTitle(wa, r), 'Appel vidéo de Léa sur WhatsApp');
});

test('appels des autres applis', () => {
  assert.ok(ringingCall(n({ package: 'com.facebook.orca', category: 'call', title: 'Paul', text: 'Paul vous appelle' })));
  assert.ok(ringingCall(n({ package: 'org.thoughtcrime.securesms', category: 'call', title: 'Signal', text: 'Incoming voice call' })));
  assert.ok(ringingCall(n({ package: 'org.telegram.messenger', category: 'call', title: 'Zoé', text: 'Appel entrant' })));
  const meet = ringingCall(n({ package: 'com.google.android.apps.tachyon', category: 'call', title: 'Maman', text: 'Appel vidéo entrant' }));
  assert.strictEqual(meet.video, true);
  // Sans catégorie mais en plein écran et avec le texte d'un appel entrant.
  assert.ok(ringingCall(n({ package: 'com.microsoft.teams', fullScreen: true, title: 'Jean', text: 'Incoming call' })));
  // CallStyle d'Android 12+ : type 1 = entrant.
  assert.ok(ringingCall(n({ package: 'com.viber.voip', category: 'call', callType: 1, text: 'Viber' })));
});

test('appel en cours, manqué ou terminé : ne sonne pas', () => {
  assert.strictEqual(ringingCall(n({ package: 'com.whatsapp', category: 'call', ongoing: true, text: 'Appel vocal en cours' })), null);
  assert.strictEqual(ringingCall(n({ package: 'com.whatsapp', category: 'call', text: 'Appel manqué' })), null);
  assert.strictEqual(ringingCall(n({ package: 'com.whatsapp', category: 'missed_call', text: 'Appel vocal manqué' })), null);
  assert.strictEqual(ringingCall(n({ package: 'com.whatsapp', category: 'call', callType: 2, text: 'Appel vidéo entrant' })), null);
  assert.strictEqual(ringingCall(n({ package: 'com.whatsapp', category: 'call', fullScreen: false, text: '03:12' })), null);
  assert.strictEqual(classify(n({ package: 'com.whatsapp', category: 'call', text: 'Appel en cours' })).kind, 'skip');
  // Un message qui parle d'appel n'est pas un appel.
  assert.strictEqual(classify(n({ package: 'com.whatsapp', text: 'Appel entrant demain ?' })).kind, 'toast');
});

test('appel du téléphone (composeur) : reconnu comme appel du téléphone', () => {
  const r = ringingCall(n({ package: 'com.google.android.dialer', category: 'call', fullScreen: true, title: 'Appel entrant', text: 'Léa' }));
  assert.ok(r && r.phone);
});

test('anti-doublon : même message annoncé une seule fois pendant 20 s', () => {
  const d = new Deduper(20000);
  const fp = fingerprint('Coucou, tu viens ce soir ?');
  assert.strictEqual(d.check(fp, 1000), false);
  assert.strictEqual(d.check(fingerprint('coucou tu viens ce soir'), 5000), true);
  assert.strictEqual(d.check(fp, 30000), false);
});
