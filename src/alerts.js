// Tri des notifications du téléphone pour Windows : importante ou non, appel qui sonne ou non.
// Fichier sans dépendance, utilisé par l'interface (balise <script>) et par les tests node.
(function (root) {
  'use strict';

  // Messageries.
  const MESSAGING = new Set([
    'com.whatsapp', 'com.whatsapp.w4b',
    'com.facebook.orca', 'com.facebook.mlite',
    'org.thoughtcrime.securesms',
    'org.telegram.messenger', 'org.telegram.messenger.web', 'org.thunderdog.challegram',
    'com.instagram.android', 'com.instagram.barcelona', 'com.snapchat.android',
    'com.viber.voip', 'com.discord', 'com.microsoft.teams', 'com.skype.raider',
    'com.google.android.apps.dynamite', 'ch.threema.app', 'im.vector.app', 'com.wire',
  ]);
  // Applis SMS : même message que l'événement « sms.received », à ne pas montrer deux fois.
  const SMS_APPS = new Set([
    'com.google.android.apps.messaging', 'com.samsung.android.messaging',
    'com.android.mms', 'com.android.messaging', 'com.oneplus.mms', 'com.motorola.messaging',
    'com.huawei.message', 'com.miui.mms',
  ]);
  // Mails.
  const MAIL = new Set([
    'com.google.android.gm', 'com.google.android.gm.lite',
    'com.microsoft.office.outlook', 'com.samsung.android.email.provider', 'com.android.email',
    'com.yahoo.mobile.client.android.mail', 'ch.protonmail.android', 'me.proton.android.mail',
    'com.fsck.k9', 'net.thunderbird.android', 'com.google.android.apps.inbox',
    'com.orange.mail.fr', 'com.orange.mail', 'fr.sfr.android.mail', 'net.free.mail', 'com.laposte.mail',
    'com.gmx.mobile.android.mail', 'de.web.mobile.android.mail', 'com.easilydo.mail', 'com.mail.mobile.android.mail',
  ]);
  // Applis d'appel audio / vidéo (en plus du téléphone).
  const CALL_APPS = new Set([
    'com.whatsapp', 'com.whatsapp.w4b', 'com.facebook.orca', 'com.facebook.mlite', 'com.facebook.katana',
    'org.thoughtcrime.securesms', 'org.telegram.messenger', 'org.telegram.messenger.web',
    'com.google.android.apps.tachyon', 'com.google.android.apps.meetings',
    'com.microsoft.teams', 'com.skype.raider', 'com.viber.voip', 'com.discord',
    'com.instagram.android', 'com.snapchat.android', 'us.zoom.videomeetings', 'ch.threema.app', 'com.wire',
  ]);
  // Téléphone d'Android : l'appel est déjà signalé par « call.state ».
  const DIALERS = new Set([
    'com.google.android.dialer', 'com.android.dialer', 'com.samsung.android.dialer',
    'com.samsung.android.incallui', 'com.android.incallui', 'com.android.server.telecom',
    'com.android.phone', 'com.oneplus.dialer', 'com.miui.voip', 'com.asus.contacts',
  ]);
  const NAMES = {
    'com.whatsapp': 'WhatsApp', 'com.whatsapp.w4b': 'WhatsApp Business', 'com.facebook.orca': 'Messenger',
    'com.facebook.mlite': 'Messenger', 'com.facebook.katana': 'Facebook', 'org.thoughtcrime.securesms': 'Signal',
    'org.telegram.messenger': 'Telegram', 'org.telegram.messenger.web': 'Telegram',
    'com.google.android.apps.tachyon': 'Google Meet', 'com.google.android.apps.meetings': 'Google Meet',
    'com.microsoft.teams': 'Teams', 'com.skype.raider': 'Skype', 'com.viber.voip': 'Viber', 'com.discord': 'Discord',
    'com.instagram.android': 'Instagram', 'com.snapchat.android': 'Snapchat', 'us.zoom.videomeetings': 'Zoom',
    'ch.threema.app': 'Threema', 'com.wire': 'Wire',
  };

  const isMaVoix = pkg => /^com\.(ma\.voix|mavoix)(\.|$)/.test(pkg || '');

  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const VIDEO = /\bvid[eé]o|\bvisio|\bfacetime|\bvideo/i;
  const RINGING = /appel(?:\s+\w+){0,2}\s+entrant|entrant|incoming|vous appelle|t'appelle|vous invite|is calling|calling you|is ringing|sonne|appel de groupe|ringing|rejoindre l'appel|wants to (?:video )?(?:call|chat)/;
  const NOT_RINGING = /en cours|ongoing|manque|missed|termine|ended|appel sortant|outgoing|calling\.\.\.|appel en attente|on hold|en attente|connexion|connecting|duree|duration|\d+:\d\d/;

  /** Nom lisible de l'appli. */
  function appName(n) {
    return NAMES[n && n.package] || (n && n.app) || 'le téléphone';
  }

  /**
   * Cette notification est-elle un appel en train de sonner ?
   * Renvoie null, ou { video, phone } (phone : appel du téléphone, déjà signalé par « call.state »).
   */
  function ringingCall(n) {
    if (!n) return null;
    const pkg = n.package || '';
    const text = norm(`${n.title || ''} ${n.text || ''}`);
    const isCall = n.category === 'call' || n.callType === 1 || (CALL_APPS.has(pkg) && !!n.fullScreen && RINGING.test(text));
    if (!isCall || n.category === 'missed_call') return null;
    // CallStyle (Android 12+) : 1 = entrant, 2 = en cours, 3 = filtrage.
    if (n.callType === 2 || n.callType === 3) return null;
    const ringing = n.callType === 1 || !!n.fullScreen || RINGING.test(text);
    if (!ringing || (n.callType !== 1 && NOT_RINGING.test(text))) return null;
    return { video: VIDEO.test(text), phone: DIALERS.has(pkg) };
  }

  /**
   * Classe une notification pour Windows.
   * mode : 'important' (par défaut), 'all' ou 'none'.
   * Renvoie { kind: 'call' | 'toast' | 'skip', reason, sms, video, phone }.
   */
  function classify(n, mode = 'important') {
    if (!n || (!n.title && !n.text)) return { kind: 'skip', reason: 'vide' };
    const call = ringingCall(n);
    if (call) return { kind: 'call', ...call };
    if (n.category === 'call') return { kind: 'skip', reason: 'appel en cours ou terminé' };
    if (n.groupSummary) return { kind: 'skip', reason: 'résumé de groupe' };
    if (n.ongoing) return { kind: 'skip', reason: 'en cours' };
    if (n.silent) return { kind: 'skip', reason: 'silencieuse' };
    if (/^(progress|service|status|transport|sys|navigation|location_sharing|stopwatch|workout)$/.test(n.category || '')) {
      return { kind: 'skip', reason: 'technique' };
    }
    const pkg = n.package || '';
    const sms = SMS_APPS.has(pkg);
    if (mode === 'none') return { kind: 'skip', reason: 'aucune', sms };
    if (mode === 'all') return { kind: 'toast', reason: 'toutes', sms };
    if (sms || MESSAGING.has(pkg)) return { kind: 'toast', reason: 'messagerie', sms };
    if (MAIL.has(pkg)) return { kind: 'toast', reason: 'mail', sms };
    if (isMaVoix(pkg)) return { kind: 'toast', reason: 'Ma Voix', sms };
    if (n.category === 'msg' || n.category === 'email' || n.category === 'missed_call') {
      return { kind: 'toast', reason: n.category, sms };
    }
    return { kind: 'skip', reason: 'pas importante', sms };
  }

  /** Empreinte d'un message pour ne pas l'annoncer deux fois (SMS + appli SMS, mises à jour). */
  function fingerprint(text) {
    return norm(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 60);
  }

  /** Retient ce qui a déjà été annoncé pendant `ms` millisecondes. */
  class Deduper {
    constructor(ms = 20000) { this.ms = ms; this.seen = new Map(); }
    /** true si déjà annoncé récemment ; sinon le retient et renvoie false. */
    check(key, now = Date.now()) {
      for (const [k, t] of this.seen) if (now - t > this.ms) this.seen.delete(k);
      if (!key) return false;
      if (this.seen.has(key)) return true;
      this.seen.set(key, now);
      return false;
    }
  }

  /** Titre de la bannière d'appel : « Appel vidéo de Léa sur WhatsApp ». */
  function callTitle(n, call) {
    const who = (n.title || '').replace(/^(appel|call)[^:]*:\s*/i, '').trim() || 'quelqu’un';
    const kind = call.video ? 'Appel vidéo' : 'Appel';
    return call.phone ? `${kind} de ${who}` : `${kind} de ${who} sur ${appName(n)}`;
  }

  const api = { classify, ringingCall, appName, fingerprint, Deduper, callTitle, isMaVoix };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MobilAlerts = api;
})(typeof window !== 'undefined' ? window : globalThis);
