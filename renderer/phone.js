// Étape 2 : fonctions qui passent par l'app « Ma Voix Compagnon » du téléphone
// (messages, appels, notifications, photos, faire sonner).
// Utilise api, state, $, el, toast et call définis dans app.js.

const link = { serial: null, connected: false, connecting: null, error: null };
const notifs = new Map();          // key -> notification
let threads = [];
let currentThread = null;          // { threadId, address, name } ou { address } pour un nouveau message
let photoOffset = 0;
const thumbCache = new Map();
let activeTab = 'home';

// ---------- utilitaires ----------
const fmtTime = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtShort = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' });

function when(ts) {
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtTime.format(d);
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Hier';
  return fmtShort.format(d);
}

const digits = n => String(n || '').replace(/\D/g, '').slice(-9);
const sameNumber = (a, b) => digits(a) && digits(a) === digits(b);
const initials = s => (String(s || '?').match(/[\p{L}\d]/u) || ['#'])[0].toUpperCase();

async function phone(cmd, params) {
  if (!(await ensureLink())) throw new Error(link.error || "Le téléphone n'est pas relié");
  const r = await api.phone(link.serial, cmd, params);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

async function tryPhone(cmd, params, okMsg) {
  try {
    const d = await phone(cmd, params);
    if (okMsg) toast(okMsg);
    return d;
  } catch (err) {
    toast(err.message, true);
    return null;
  }
}

// ---------- liaison avec le téléphone ----------
function renderLinkStatus() {
  const s = $('#link-status');
  s.textContent = link.connected ? '● Compagnon relié' : (link.connecting ? '◌ Liaison…' : '○ Compagnon non relié');
  s.classList.toggle('on', link.connected);
  const needs = activeTab !== 'home' && !link.connected;
  $('#link-banner').hidden = !needs;
  if (needs) {
    $('#link-msg').textContent = link.error ||
      "Ces fonctions utilisent l'app Ma Voix Compagnon sur le téléphone. Ma Voix Mobile l'installe et la relie automatiquement.";
    $('#link-connect').disabled = !!link.connecting;
  }
}

async function ensureLink() {
  if (!link.serial) return false;
  if (link.connected) return true;
  if (link.connecting) return link.connecting;
  const serial = link.serial;
  link.connecting = (async () => {
    const r = await api.companionConnect(serial);
    if (serial !== link.serial) return false;
    link.connecting = null;
    link.connected = r.ok;
    link.error = r.ok ? null : r.error;
    renderLinkStatus();
    if (r.ok) onLinked();
    return r.ok;
  })();
  renderLinkStatus();
  return link.connecting;
}

function onLinked() {
  refreshNotifs();
  if (activeTab !== 'home') loadTab(activeTab);
}

window.onDeviceSelected = async serial => {
  if (serial === link.serial) return;
  Object.assign(link, { serial, connected: false, connecting: null, error: null });
  notifs.clear(); threads = []; currentThread = null; photoOffset = 0;
  renderNotifs(); renderThreads(); renderConversation([]);
  $('#photos').replaceChildren();
  $('#call-banner').hidden = true;
  if (ringing) stopRing();
  const st = await api.companionStatus(serial);
  if (st.ok && st.data.connected) { link.connected = true; renderLinkStatus(); onLinked(); }
  else ensureLink(); // liaison automatique, en silence
};

$('#link-connect').addEventListener('click', () => { link.error = null; ensureLink(); });

api.onCompanionState(({ serial, connected }) => {
  if (serial !== link.serial) return;
  link.connected = connected;
  if (!connected) link.error = 'Liaison avec le téléphone perdue.';
  renderLinkStatus();
});

// ---------- onglets ----------
document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

function showTab(name) {
  activeTab = name;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.pane').forEach(p => { p.hidden = p.dataset.pane !== name; });
  renderLinkStatus();
  if (name === 'notifs') $('#count-notifs').hidden = true;
  if (name === 'files') loadFiles();
  else if (name === 'contacts') loadBook();
  else if (name === 'apps') loadApps();
  else if (name !== 'home') loadTab(name);
}

async function loadTab(name) {
  if (!(await ensureLink())) return;
  if (name === 'messages') loadThreads();
  if (name === 'calls') loadCallLog();
  if (name === 'notifs') refreshNotifs();
  if (name === 'photos' && !$('#photos').children.length) loadPhotos(true);
}

// ---------- événements envoyés par le téléphone ----------
api.onCompanionEvent(({ serial, event, data }) => {
  if (serial !== link.serial) return;
  if (event === 'notification.posted') {
    onNotificationPosted(data);
  } else if (event === 'notification.removed') {
    notifs.delete(data.key);
    if (ringing && ringing.id === data.key) stopRing();
    if (data.key === telKey) { telKey = null; if (ringing && ringing.id === 'tel') stopRing(); }
    renderNotifs();
  } else if (event === 'sms.received') {
    if (activeTab !== 'messages') bumpCount('#count-messages');
    loadThreads();
    const open = currentThread && sameNumber(currentThread.address, data.address);
    if (open) openThread(currentThread, true);
    const who = data.name || data.address || 'Numéro inconnu';
    if (!(open && activeTab === 'messages' && document.hasFocus()) && !alreadyAnnounced(`sms|${MobilAlerts.fingerprint(data.body)}`)) {
      desktopToast(`💬 SMS de ${who}`, data.body, null, () => openSmsThread({ address: data.address, name: data.name }));
    }
  } else if (event === 'call.state') {
    showCall(data);
  }
});

function onNotificationPosted(data) {
  const prev = notifs.get(data.key);
  const c = MobilAlerts.classify(data, alertPrefs.mode);
  if (c.kind === 'call') {
    notifs.delete(data.key);
    renderNotifs();
    startAppCall(data, c);
    return;
  }
  // La même notification mise à jour (appel décroché, raccroché…) : on arrête de sonner.
  if (ringing && ringing.id === data.key) stopRing();
  if (data.key === telKey) { telKey = null; if (ringing && ringing.id === 'tel') stopRing(); }
  if (data.category === 'call') { notifs.delete(data.key); renderNotifs(); return; }
  notifs.set(data.key, data);
  renderNotifs();
  // Nouvelle notification, ou nouveau message dans la même (WhatsApp garde la même par conversation).
  const changed = !prev || prev.text !== data.text || prev.title !== data.title;
  if (!changed || (prev && data.alertOnce)) return;
  if (activeTab !== 'notifs') bumpCount('#count-notifs');
  if (c.kind !== 'toast') return;
  if (activeTab === 'notifs' && document.hasFocus()) return;
  const body = lastLine(data.text, c.reason === 'messagerie' || c.sms);
  const fp = c.sms ? `sms|${MobilAlerts.fingerprint(body)}` : `${data.package}|${MobilAlerts.fingerprint(`${data.title} ${body}`)}`;
  if (alreadyAnnounced(fp)) return;
  const icon = c.reason === 'mail' ? '✉️ ' : '';
  const title = data.title ? `${icon}${data.title} · ${data.app}` : `${icon}${data.app}`;
  const onClick = c.sms ? () => openSmsThread({ name: data.title }) : () => showNotif(data.key);
  desktopToast(title, body, data.icon, onClick);
}

// Messageries : le texte long contient souvent toute la conversation, le dernier message est en bas.
function lastLine(text, messaging) {
  const t = String(text || '').trim();
  if (!messaging) return t;
  const lines = t.split('\n').map(l => l.trim()).filter(Boolean);
  return lines[lines.length - 1] || t;
}

function bumpCount(sel) {
  const c = $(sel);
  c.textContent = String((Number(c.textContent) || 0) + 1);
  c.hidden = false;
}

// ---------- notifications Windows ----------
const PREF_MODE = 'mobil.toastMode', PREF_RING = 'mobil.ringOn', PREF_VOL = 'mobil.ringVol';
const readPref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } };
const writePref = (k, v) => { try { localStorage.setItem(k, String(v)); } catch { /* stockage indisponible */ } };
const alertPrefs = {
  mode: ['important', 'all', 'none'].includes(readPref(PREF_MODE, 'important')) ? readPref(PREF_MODE, 'important') : 'important',
  ring: readPref(PREF_RING, '1') !== '0',
  vol: Math.min(100, Math.max(10, Number(readPref(PREF_VOL, '70')) || 70)),
};
const dedup = new MobilAlerts.Deduper(20000);
const alreadyAnnounced = fp => dedup.check(fp);

const toastClicks = new Map(); // id -> action
let toastSeq = 0;
function desktopToast(title, body, icon, onClick) {
  if (alertPrefs.mode === 'none') return;
  const id = `t${++toastSeq}`;
  if (onClick) toastClicks.set(id, onClick);
  if (toastClicks.size > 40) toastClicks.delete(toastClicks.keys().next().value);
  api.notifyShow({ id, title: title || 'Ma Voix Mobile', body: (body || '').slice(0, 250), icon }).catch(() => {});
}
api.onNotifyClick(id => { const f = toastClicks.get(id); if (f) f(); });

async function openSmsThread({ address, name }) {
  showTab('messages');
  const find = () => threads.find(t => (address && sameNumber(t.address, address)) || (name && t.name && t.name === name));
  let t = find();
  if (!t) { await loadThreads(); t = find(); }
  if (t) openThread(t);
}

function showNotif(key) {
  showTab('notifs');
  requestAnimationFrame(() => {
    const li = [...document.querySelectorAll('#notifs li.notif')].find(x => x.dataset.key === key);
    if (!li) return;
    li.scrollIntoView({ block: 'center' });
    li.classList.add('flash');
    setTimeout(() => li.classList.remove('flash'), 4000);
  });
}

// ---------- sonnerie (son créé par Web Audio, aucun fichier) ----------
const RING_MAX_MS = 60000;
let telKey = null;  // notification du composeur pour l'appel téléphonique qui sonne
let ringing = null; // { id, title, sub, icon, video, actions, sounding, stopAt }
let audio = null;   // { ctx, master, timer }

function ringSound(on) {
  if (!on) {
    if (audio) { clearInterval(audio.timer); audio.ctx.close().catch(() => {}); audio = null; }
    return;
  }
  if (audio) return;
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.value = (alertPrefs.vol / 100) ** 2;
  master.connect(ctx.destination);
  // Motif doux : deux arpèges montants (mi, sol#, si, mi), puis un silence. Répété toutes les 3 s.
  const note = (freq, at, len = 0.32) => {
    const o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    o2.type = 'triangle'; o2.frequency.value = freq * 2;
    const g2 = ctx.createGain(); g2.gain.value = 0.15;
    o2.connect(g2).connect(g);
    o.connect(g).connect(master);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.5, at + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    o.start(at); o2.start(at); o.stop(at + len + 0.05); o2.stop(at + len + 0.05);
  };
  const pattern = () => {
    const t = ctx.currentTime + 0.05;
    [659.25, 830.61, 987.77, 1318.5].forEach((f, i) => note(f, t + i * 0.13));
    [659.25, 830.61, 987.77, 1318.5].forEach((f, i) => note(f, t + 0.7 + i * 0.13));
  };
  pattern();
  audio = { ctx, master, timer: setInterval(pattern, 3000) };
}

function pushRing() {
  if (!ringing) return;
  const { id, title, sub, icon, video, actions, sounding } = ringing;
  api.ringShow({ id, title, sub, icon, video, sounding, actions: actions.map(a => ({ id: a.id, label: a.label, kind: a.kind })) }).catch(() => {});
}

function startRing(r) {
  const same = ringing && ringing.id === r.id;
  const sounding = same ? ringing.sounding : alertPrefs.ring;
  ringing = { ...r, sounding, stopAt: same ? ringing.stopAt : Date.now() + RING_MAX_MS };
  ringSound(sounding);
  clearTimeout(startRing.timer);
  startRing.timer = setTimeout(() => { if (ringing) { ringing.sounding = false; ringSound(false); pushRing(); } },
    Math.max(0, ringing.stopAt - Date.now()));
  pushRing();
}

function stopRing() {
  clearTimeout(startRing.timer);
  ringSound(false);
  ringing = null;
  api.ringHide().catch(() => {});
}

api.onRingAction(a => {
  if (!ringing) { api.ringHide().catch(() => {}); return; }
  if (a === 'mute') {
    if (ringing.sounding) { ringing.sounding = false; ringSound(false); pushRing(); }
    else stopRing();
    return;
  }
  if (a === 'open') { showTab(ringing.tab || 'calls'); return; }
  const act = ringing.actions.find(x => x.id === a);
  if (act) { ringing.sounding = false; ringSound(false); pushRing(); act.run(); }
});

function startAppCall(n, c) {
  if (c.phone) {
    // Appel du téléphone vu par sa notification : même bannière que « call.state ».
    telKey = n.key;
    if (ringing && ringing.id === 'tel') return;
    showCall({ state: 'ringing', number: null, name: (n.text || '').split('\n')[0] || n.title });
    return;
  }
  const actions = (n.actions || []).map((a, i) => ({ a, i })).filter(({ a }) => !a.reply).slice(0, 3).map(({ a, i }) => ({
    id: `act${i}`, label: a.title,
    kind: /r[ée]pond|accept|answer|d[ée]croch/i.test(a.title) ? 'ok' : (/refus|decline|reject|raccroch|ignor/i.test(a.title) ? 'danger' : ''),
    run: () => tryPhone('notif.action', { key: n.key, index: i }),
  }));
  startRing({
    id: n.key, title: MobilAlerts.callTitle(n, c), icon: n.icon, video: c.video, actions, tab: 'notifs',
    sub: 'Ça sonne sur le téléphone',
  });
}

// ---------- appels ----------
let callState = 'idle';
function showCall({ state: st, number, name }) {
  const banner = $('#call-banner');
  callState = st;
  if (st !== 'ringing' && ringing && ringing.id === 'tel') stopRing();
  if (st === 'idle') { banner.hidden = true; loadCallLog(); return; }
  banner.hidden = false;
  $('#call-state').textContent = st === 'ringing' ? 'Appel entrant' : 'En communication';
  const who = name || number || 'Numéro masqué';
  $('#call-who').textContent = who;
  $('#call-answer').hidden = st !== 'ringing';
  if (st === 'ringing') {
    startRing({
      id: 'tel', title: `Appel de ${who}`, sub: name && number ? `${number} · téléphone` : 'Appel téléphonique', tab: 'calls',
      actions: [
        { id: 'answer', label: '📞 Décrocher', kind: 'ok', run: () => tryPhone('call.answer') },
        { id: 'end', label: 'Raccrocher', kind: 'danger', run: () => tryPhone('call.end') },
      ],
    });
  }
}

// ---------- réglages des notifications Windows et de la sonnerie ----------
function renderAlertPrefs() {
  for (const m of ['important', 'all', 'none']) $(`#toast-${m}`).setAttribute('aria-pressed', String(alertPrefs.mode === m));
  $('#ring-on').setAttribute('aria-pressed', String(alertPrefs.ring));
  $('#ring-off').setAttribute('aria-pressed', String(!alertPrefs.ring));
  $('#ring-val').textContent = `Volume : ${alertPrefs.vol} %`;
  $('#ring-vol').classList.toggle('off', !alertPrefs.ring);
  $('#notifs-mode').textContent = { important: 'importantes', all: 'toutes', none: 'aucune' }[alertPrefs.mode];
}
for (const m of ['important', 'all', 'none']) {
  $(`#toast-${m}`).addEventListener('click', () => { alertPrefs.mode = m; writePref(PREF_MODE, m); renderAlertPrefs(); });
}
$('#ring-on').addEventListener('click', () => { alertPrefs.ring = true; writePref(PREF_RING, '1'); renderAlertPrefs(); });
$('#ring-off').addEventListener('click', () => {
  alertPrefs.ring = false; writePref(PREF_RING, '0'); renderAlertPrefs();
  if (ringing && ringing.sounding) { ringing.sounding = false; ringSound(false); pushRing(); }
});
const setVol = v => {
  alertPrefs.vol = Math.min(100, Math.max(10, v));
  writePref(PREF_VOL, alertPrefs.vol);
  if (audio) audio.master.gain.value = (alertPrefs.vol / 100) ** 2;
  renderAlertPrefs();
};
$('#ring-less').addEventListener('click', () => setVol(alertPrefs.vol - 10));
$('#ring-more').addEventListener('click', () => setVol(alertPrefs.vol + 10));
let testTimer = 0;
$('#ring-test').addEventListener('click', () => {
  if (ringing) return;
  clearTimeout(testTimer);
  ringSound(false);
  ringSound(true);
  testTimer = setTimeout(() => { if (!ringing) ringSound(false); }, 3500);
});
$('#notifs-settings').addEventListener('click', () => $('#btn-a11y').click());
renderAlertPrefs();

$('#call-answer').addEventListener('click', () => tryPhone('call.answer'));
$('#call-end').addEventListener('click', () => tryPhone('call.end'));

$('#dial-form').addEventListener('submit', async e => {
  e.preventDefault();
  const n = $('#dial-number').value.trim();
  if (n) await tryPhone('call.dial', { number: n }, `Appel vers ${n}…`);
});

async function loadCallLog() {
  if (!link.connected) return;
  const log = await tryPhone('calls.log', { limit: 100 });
  if (!log) return;
  const ul = $('#call-log');
  ul.replaceChildren();
  if (!log.length) ul.append(el('li', { className: 'empty-state', textContent: 'Aucun appel' }));
  const icons = { incoming: '↙', outgoing: '↗', missed: '✗', rejected: '⊘', other: '·' };
  const labels = { incoming: 'Reçu', outgoing: 'Émis', missed: 'Manqué', rejected: 'Refusé', other: '' };
  for (const c of log) {
    const dur = c.duration ? ` · ${Math.floor(c.duration / 60)} min ${c.duration % 60} s` : '';
    const li = el('li', { title: 'Rappeler' },
      el('div', { className: 'avatar', textContent: icons[c.type] }),
      el('div', { className: 'grow' },
        el('div', { className: 'title', textContent: c.name || c.number || 'Numéro masqué' }),
        el('div', { className: 'sub', textContent: `${labels[c.type]}${dur}${c.name ? ' · ' + c.number : ''}` })),
      el('span', { className: 'time', textContent: when(c.date) }));
    if (c.type === 'missed') li.querySelector('.title').style.color = 'var(--err)';
    if (c.number) pressable(li, `Rappeler ${c.name || c.number}`, () => { $('#dial-number').value = c.number; $('#dial-number').focus(); });
    ul.append(li);
  }
}
$('#calls-refresh').addEventListener('click', loadCallLog);

// ---------- messages ----------
async function loadThreads() {
  if (!link.connected) return;
  const t = await tryPhone('sms.threads', { limit: 80 });
  if (!t) return;
  threads = t;
  renderThreads();
}

// Conversations lues dans Ma Voix Mobile : Android réserve le marquage « lu » à l'app SMS par défaut,
// donc Ma Voix Mobile retient lui-même la date du dernier message vu dans chaque conversation.
const READ_KEY = 'mobil.readThreads';
let readThreads = {};
try { readThreads = JSON.parse(localStorage.getItem(READ_KEY) || '{}') || {}; } catch { readThreads = {}; }
const isUnread = t => !!t.unread && !(readThreads[`${link.serial}:${t.threadId}`] >= t.date);
function markThreadRead(t) {
  readThreads[`${link.serial}:${t.threadId}`] = t.date || Date.now();
  try { localStorage.setItem(READ_KEY, JSON.stringify(readThreads)); } catch { /* stockage indisponible */ }
}

function renderThreads() {
  const ul = $('#threads');
  ul.replaceChildren();
  const q = $('#thread-search').value.trim().toLowerCase();
  const list = threads.filter(t => !q || (t.name || '').toLowerCase().includes(q) || t.address.includes(q) || t.snippet.toLowerCase().includes(q));
  if (!list.length) ul.append(el('li', { className: 'empty-state', textContent: link.connected ? 'Aucune conversation' : '' }));
  for (const t of list) {
    const li = el('li', { className: (currentThread && currentThread.threadId === t.threadId ? 'active ' : '') + (isUnread(t) ? 'unread' : '') },
      el('div', { className: 'avatar', textContent: initials(t.name || t.address) }),
      el('div', { className: 'grow' },
        el('div', { className: 'title', textContent: t.name || t.address }),
        el('div', { className: 'sub', textContent: t.snippet })),
      el('span', { className: 'time', textContent: when(t.date) }));
    pressable(li, `Conversation ${t.name || t.address}`, () => openThread(t));
    ul.append(li);
  }
}
$('#thread-search').addEventListener('input', renderThreads);

async function openThread(t, keepScroll = false) {
  currentThread = t;
  $('#conv-to-row').hidden = true;
  $('#conv-title').hidden = false;
  $('#conv-title').className = '';
  $('#conv-title').textContent = t.name ? `${t.name} · ${t.address}` : t.address;
  enableComposer(true);
  markThreadRead(t);
  renderThreads();
  const msgs = await tryPhone('sms.messages', { threadId: t.threadId, limit: 300 });
  if (msgs && currentThread === t) {
    renderConversation(msgs, keepScroll);
    // Le dernier message affiché compte comme lu, même s'il est arrivé après la liste.
    const last = msgs.reduce((m, x) => Math.max(m, x.date || 0), 0);
    if (last > (t.date || 0)) {
      t.date = last;
      markThreadRead(t);
      renderThreads();
    }
  }
}

function renderConversation(msgs) {
  const box = $('#messages');
  box.replaceChildren();
  let lastDay = '';
  for (const m of msgs) {
    const day = new Date(m.date).toDateString();
    if (day !== lastDay) { box.append(el('div', { className: 'day', textContent: fmtDay.format(new Date(m.date)) })); lastDay = day; }
    box.append(el('div', { className: 'bubble' + (m.outgoing ? ' out' : '') },
      m.body, el('span', { className: 't', textContent: fmtTime.format(new Date(m.date)) })));
  }
  box.scrollTop = box.scrollHeight;
}

function enableComposer(on) {
  $('#sms-body').disabled = !on;
  $('#sms-send').disabled = !on;
  if (on) $('#sms-body').focus();
}

$('#btn-new-sms').addEventListener('click', () => {
  currentThread = { address: '' };
  renderThreads();
  renderConversation([]);
  $('#conv-title').hidden = true;
  $('#conv-to-row').hidden = false;
  $('#conv-to').value = '';
  $('#conv-to').focus();
  enableComposer(true);
});

// ---------- contacts : choisir à qui écrire ou qui appeler ----------
const contactsCache = new Map(); // serial -> [{ id, name, starred, numbers: [...] }]
let contactPick = null;
let contactVerb = 'Contact';

/** Contacts du téléphone (gardés en mémoire) ; `force` pour relire après une modification. */
async function loadContacts(force = false) {
  const serial = link.serial;
  if (!force && contactsCache.has(serial)) return contactsCache.get(serial);
  const r = await api.contacts(serial);
  if (!r.ok) throw new Error(r.error);
  contactsCache.set(serial, r.data || []);
  return contactsCache.get(serial);
}

// Une ligne par numéro (un contact peut en avoir plusieurs), favoris en premier.
const contactRows = list => list.flatMap(c => (c.numbers || []).map(number => ({ name: c.name, number, starred: !!c.starred })));
const matches = (q, name, numbers) => {
  const digits = q.replace(/[^\d]/g, '');
  return !q || name.toLowerCase().includes(q) || (!!digits && numbers.some(n => n.replace(/[^\d]/g, '').includes(digits)));
};

async function openContacts(title, onPick, verb = 'Contact') {
  contactPick = onPick;
  contactVerb = verb;
  $('#contacts-title').textContent = title;
  $('#contacts-search').value = '';
  const dlg = $('#contacts-dialog');
  if (!dlg.open) dlg.showModal();
  if (!contactsCache.has(link.serial)) {
    $('#contacts-list').replaceChildren(el('li', { className: 'empty-state', textContent: 'Chargement des contacts…' }));
    try { await loadContacts(); } catch (err) {
      $('#contacts-list').replaceChildren(el('li', { className: 'empty-state', textContent: `Contacts indisponibles : ${err.message}` }));
      // Les contacts du profil Ma Voix restent utilisables sans le téléphone.
      if (maVoix.contacts.length) renderContacts(err.message);
      return;
    }
  }
  renderContacts();
  $('#contacts-search').focus();
}

function renderContacts(phoneError) {
  const all = contactRows(contactsCache.get(link.serial) || []);
  const q = $('#contacts-search').value.trim().toLowerCase();
  const list = all.filter(c => matches(q, c.name, [c.number]));
  const mv = contactRows(maVoix.contacts).filter(c => matches(q, c.name, [c.number]));
  const ul = $('#contacts-list');
  ul.replaceChildren();
  if (phoneError) ul.append(el('li', { className: 'empty-state', textContent: `Contacts du téléphone indisponibles : ${phoneError}` }));
  else if (!list.length && !mv.length) ul.append(el('li', { className: 'empty-state', textContent: all.length || maVoix.contacts.length ? 'Aucun contact trouvé' : 'Aucun contact' }));
  const rows = [...list.slice(0, 400)];
  if (mv.length) rows.push({ header: true }, ...mv.map(c => ({ ...c, mavoix: true })));
  for (const c of rows) {
    if (c.header) { ul.append(el('li', { className: 'list-section', textContent: '💬 Contacts Ma Voix' })); continue; }
    const li = el('li', {},
      el('div', { className: 'avatar', textContent: initials(c.name) }),
      el('div', { className: 'grow' },
        el('div', { className: 'title', textContent: (c.starred ? '★ ' : '') + c.name }),
        el('div', { className: 'sub', textContent: c.number })));
    pressable(li, `${contactVerb} ${c.name}`, () => {
      $('#contacts-dialog').close();
      if (contactPick) contactPick(c);
    });
    ul.append(li);
  }
}
$('#contacts-search').addEventListener('input', renderContacts);
$('#contacts-close').addEventListener('click', () => $('#contacts-dialog').close());

// Nouveau message : la conversation existante s'ouvre si le contact en a déjà une.
$('#btn-sms-contact').addEventListener('click', () => openContacts('À qui écrire ?', c => {
  const t = threads.find(x => sameNumber(x.address, c.number));
  if (t) { openThread(t); return; }
  $('#conv-to').value = c.number;
  $('#conv-to').setAttribute('aria-label', `Destinataire ${c.name}`);
  $('#sms-body').focus();
}));

// ---------- onglet Contacts : ajouter, modifier, supprimer ----------
let editing = null; // contact en cours de modification (null = nouveau)

async function loadBook(force = false) {
  const ul = $('#book-list');
  if (force) refreshMaVoix(true);
  if (force || !contactsCache.has(link.serial)) {
    ul.replaceChildren(el('li', { className: 'empty-state', textContent: 'Chargement des contacts…' }));
    try { await loadContacts(force); } catch (err) {
      ul.replaceChildren(el('li', { className: 'empty-state', textContent: `Contacts indisponibles : ${err.message}` }));
      appendMaVoixBook(ul);
      return;
    }
  }
  renderBook();
}

// Contacts du profil Ma Voix (relié par le code) : à part, en lecture seule ; toucher écrit un SMS.
function appendMaVoixBook(ul) {
  const q = $('#book-search').value.trim().toLowerCase();
  const list = maVoix.contacts.filter(c => matches(q, c.name, c.numbers || []));
  if (!list.length) return;
  ul.append(el('li', { className: 'list-section', textContent: '💬 Contacts Ma Voix (modifiables dans Ma Voix)' }));
  for (const c of list) {
    const li = el('li', {},
      el('div', { className: 'avatar mavoix', textContent: initials(c.name) }),
      el('div', { className: 'grow' },
        el('div', { className: 'title', textContent: c.name + (c.relation ? ` · ${c.relation}` : '') }),
        el('div', { className: 'sub', textContent: (c.numbers || []).join(' · ') })));
    pressable(li, `Écrire un SMS à ${c.name}`, () => smsTo({ name: c.name, number: c.numbers[0] }));
    ul.append(li);
  }
}

function smsTo(c) {
  showTab('messages');
  const t = threads.find(x => sameNumber(x.address, c.number));
  if (t) { openThread(t); return; }
  $('#btn-new-sms').click();
  $('#conv-to').value = c.number;
  $('#conv-to').setAttribute('aria-label', `Destinataire ${c.name}`);
  $('#sms-body').focus();
}

function renderBook() {
  const all = contactsCache.get(link.serial) || [];
  const q = $('#book-search').value.trim().toLowerCase();
  const list = all.filter(c => matches(q, c.name, c.numbers || []));
  const ul = $('#book-list');
  ul.replaceChildren();
  if (!list.length) ul.append(el('li', { className: 'empty-state', textContent: all.length ? 'Aucun contact trouvé' : 'Aucun contact' }));
  for (const c of list.slice(0, 500)) {
    const li = el('li', {},
      el('div', { className: 'avatar', textContent: initials(c.name) }),
      el('div', { className: 'grow' },
        el('div', { className: 'title', textContent: (c.starred ? '★ ' : '') + c.name }),
        el('div', { className: 'sub', textContent: (c.numbers || []).join(' · ') })));
    pressable(li, `Modifier ${c.name}`, () => openContactEdit(c));
    ul.append(li);
  }
  appendMaVoixBook(ul);
}
$('#book-search').addEventListener('input', renderBook);
$('#book-refresh').addEventListener('click', () => loadBook(true));
$('#book-new').addEventListener('click', () => openContactEdit(null));

function numberRow(value = '') {
  const input = el('input', { value, inputMode: 'tel', placeholder: 'Numéro', autocomplete: 'off' });
  input.setAttribute('aria-label', 'Numéro de téléphone');
  const del = el('button', { type: 'button', textContent: '✕', title: 'Retirer ce numéro' });
  del.setAttribute('aria-label', `Retirer le numéro ${value}`.trim());
  const li = el('li', {}, input, del);
  del.addEventListener('click', () => { li.remove(); if (!$('#ce-numbers').children.length) $('#ce-numbers').append(numberRow()); });
  return li;
}

function openContactEdit(c) {
  editing = c;
  $('#ce-title').textContent = c ? 'Modifier le contact' : 'Nouveau contact';
  $('#ce-name').value = c ? c.name : '';
  $('#ce-numbers').replaceChildren(...((c && c.numbers.length ? c.numbers : ['']).map(numberRow)));
  for (const id of ['#ce-call', '#ce-sms', '#ce-delete']) $(id).hidden = !c || (id !== '#ce-delete' && !c.numbers.length);
  // Un contact lu sans l'app compagnon à jour (sans ses fiches brutes) se consulte seulement.
  // Modifier et supprimer : rétablis après l'essai contrôlé avant/après avec Ma Voix Compagnon 12.
  const CONTACT_EDIT_ENABLED = true;
  const readOnly = !!c && (!CONTACT_EDIT_ENABLED || !(Array.isArray(c.raws) && c.raws.length));
  if (readOnly) $('#ce-delete').hidden = true;
  $('#ce-save').hidden = readOnly;
  $('#ce-add-number').hidden = readOnly;
  $('#ce-name').readOnly = readOnly;
  for (const row of $('#ce-numbers').children) {
    row.querySelector('input').readOnly = readOnly;
    row.querySelector('button').hidden = readOnly;
  }
  if (readOnly) $('#ce-title').textContent = 'Fiche du contact (mets à jour Ma Voix Compagnon pour la modifier)';
  $('#ce-actions').hidden = false;
  $('#ce-confirm').hidden = true;
  const dlg = $('#contact-edit');
  if (!dlg.open) dlg.showModal();
  $('#ce-name').focus();
}

/** Relit les contacts et renvoie la fiche à jour, seulement si rien n'a changé (même nom, mêmes fiches brutes). */
async function freshContact(c) {
  let list;
  try { list = await loadContacts(true); } catch (err) { return { ok: false, error: err.message }; }
  const now = list.find(x => x.id === c.id);
  const same = now && now.name === c.name && Array.isArray(now.raws) && Array.isArray(c.raws) &&
    now.raws.length === c.raws.length && now.raws.every(r => c.raws.includes(r));
  if (!same) return { ok: false, error: 'Ce contact a changé sur le téléphone : rouvre sa fiche' };
  return { ok: true, c: now };
}

const editNumbers = () => [...$('#ce-numbers').querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);

$('#ce-add-number').addEventListener('click', () => {
  if ($('#ce-numbers').children.length >= 6) { toast('6 numéros au maximum', true); return; }
  const row = numberRow();
  $('#ce-numbers').append(row);
  row.querySelector('input').focus();
});
$('#ce-close').addEventListener('click', () => $('#contact-edit').close());

$('#ce-save').addEventListener('click', async () => {
  const name = $('#ce-name').value.trim();
  const numbers = editNumbers();
  if (!name && !numbers.length) { toast('Indique un nom ou un numéro', true); return; }
  $('#ce-save').disabled = true;
  let r;
  if (editing) {
    // On relit le carnet juste avant : le contact doit toujours exister avec le même nom et les mêmes fiches.
    const fresh = await freshContact(editing);
    r = fresh.ok ? await api.contactUpdate(link.serial, fresh.c.id, fresh.c.name, fresh.c.raws, name, numbers) : fresh;
  } else {
    r = await api.contactAdd(link.serial, name, numbers);
  }
  $('#ce-save').disabled = false;
  if (!r.ok) { toast(r.error, true); return; }
  $('#contact-edit').close();
  toast(editing ? 'Contact enregistré' : 'Contact ajouté');
  loadBook(true);
});

$('#ce-delete').addEventListener('click', () => {
  $('#ce-confirm-text').textContent = `Supprimer « ${editing ? editing.name : ''} » du téléphone ?`;
  $('#ce-actions').hidden = true;
  $('#ce-confirm').hidden = false;
  $('#ce-confirm-no').focus();
});
$('#ce-confirm-no').addEventListener('click', () => { $('#ce-confirm').hidden = true; $('#ce-actions').hidden = false; });
$('#ce-confirm-yes').addEventListener('click', async () => {
  if (!editing) return;
  $('#ce-confirm-yes').disabled = true;
  const fresh = await freshContact(editing);
  const r = fresh.ok ? await api.contactDelete(link.serial, fresh.c.id, fresh.c.name, fresh.c.raws) : fresh;
  $('#ce-confirm-yes').disabled = false;
  if (!r.ok) { toast(r.error, true); return; }
  $('#contact-edit').close();
  toast('Contact supprimé');
  loadBook(true);
});

$('#ce-call').addEventListener('click', () => {
  const n = editing && editing.numbers[0];
  if (!n) return;
  $('#contact-edit').close();
  tryPhone('call.dial', { number: n }, `Appel vers ${editing.name}…`);
});
$('#ce-sms').addEventListener('click', () => {
  const c = editing;
  const n = c && c.numbers[0];
  if (!n) return;
  $('#contact-edit').close();
  showTab('messages');
  const t = threads.find(x => sameNumber(x.address, n));
  if (t) { openThread(t); return; }
  $('#btn-new-sms').click();
  $('#conv-to').value = n;
  $('#sms-body').focus();
});

// Appeler : toucher un contact l'appelle tout de suite (une seule action, pensé pour la SLA).
$('#btn-call-contact').addEventListener('click', () => openContacts('Qui appeler ? Touche un contact', c => {
  $('#dial-number').value = c.number;
  tryPhone('call.dial', { number: c.number }, `Appel vers ${c.name}…`);
}, 'Appeler'));

$('#sms-body').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#sms-form').requestSubmit(); }
});

$('#sms-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (maVoix.abbr) $('#sms-body').value = MobilAbreviations.expandFinal($('#sms-body').value, maVoix.abbr);
  const body = $('#sms-body').value.trim();
  const to = currentThread && (currentThread.threadId ? currentThread.address : $('#conv-to').value.trim());
  if (!body || !to) { if (!to) toast('Indique le numéro du destinataire', true); return; }
  $('#sms-send').disabled = true;
  const ok = await tryPhone('sms.send', { to, body });
  $('#sms-send').disabled = false;
  if (!ok) return;
  $('#sms-body').value = '';
  $('#messages').append(el('div', { className: 'bubble out' }, body, el('span', { className: 't', textContent: 'Envoi…' })));
  $('#messages').scrollTop = $('#messages').scrollHeight;
  // Le téléphone enregistre le SMS envoyé : on recharge pour l'afficher avec sa conversation.
  setTimeout(async () => {
    await loadThreads();
    const t = threads.find(x => sameNumber(x.address, to));
    if (t) openThread(t);
  }, 2000);
});

// ---------- notifications ----------
async function refreshNotifs() {
  if (!link.connected) return;
  const list = await tryPhone('notif.list');
  if (!list) return;
  notifs.clear();
  for (const n of list) if (n.category !== 'call') notifs.set(n.key, n);
  // Un appel qui sonne déjà quand le téléphone se relie.
  for (const n of list) {
    const c = MobilAlerts.classify(n, alertPrefs.mode);
    if (c.kind === 'call') startAppCall(n, c);
  }
  renderNotifs();
}

function renderNotifs() {
  const ul = $('#notifs');
  ul.replaceChildren();
  const list = [...notifs.values()].sort((a, b) => b.time - a.time);
  if (!list.length) ul.append(el('li', { className: 'empty-state', textContent: 'Aucune notification' }));
  for (const n of list) {
    const acts = el('div', { className: 'acts' });
    let replyForm = null;
    n.actions.forEach((a, i) => {
      if (a.reply) return;
      const b = el('button', { textContent: a.title });
      b.addEventListener('click', () => tryPhone('notif.action', { key: n.key, index: i }));
      acts.append(b);
    });
    if (n.actions.some(a => a.reply)) {
      const input = el('input', { placeholder: 'Répondre…' });
      replyForm = el('form', { className: 'reply' }, input, el('button', { type: 'submit', className: 'primary', textContent: 'Envoyer' }));
      replyForm.addEventListener('submit', async e => {
        e.preventDefault();
        const text = input.value.trim();
        if (text && await tryPhone('notif.reply', { key: n.key, text }, 'Réponse envoyée')) input.value = '';
      });
    }
    const x = el('button', { className: 'x', title: 'Effacer', textContent: '✕' });
    x.hidden = !n.clearable;
    x.addEventListener('click', async () => {
      if (await tryPhone('notif.dismiss', { key: n.key })) { notifs.delete(n.key); renderNotifs(); }
    });
    const icon = n.icon ? el('img', { src: `data:image/png;base64,${n.icon}`, alt: '' }) : el('div', { className: 'ph' });
    const li = el('li', { className: 'notif' },
      icon,
      el('div', {},
        el('div', { className: 'app', textContent: `${n.app} · ${when(n.time)}` }),
        el('div', { className: 'title', textContent: n.title }),
        el('div', { className: 'text', textContent: n.text }),
        ...(acts.children.length ? [acts] : []),
        ...(replyForm ? [replyForm] : [])),
      x);
    li.dataset.key = n.key;
    ul.append(li);
  }
}

$('#notifs-refresh').addEventListener('click', refreshNotifs);
$('#notifs-clear').addEventListener('click', async () => {
  for (const n of [...notifs.values()].filter(n => n.clearable)) {
    if (await tryPhone('notif.dismiss', { key: n.key })) notifs.delete(n.key);
  }
  renderNotifs();
});

// ---------- photos ----------
const PAGE = 60;
async function loadPhotos(reset) {
  if (!link.connected) return;
  if (reset) { photoOffset = 0; photoItems = []; photoSel.ids.clear(); photoSel.ready.clear(); updatePhotoBar(); $('#photos').replaceChildren(); }
  const serial = link.serial;
  const list = await tryPhone('photos.list', { limit: PAGE, offset: photoOffset });
  if (!list || serial !== link.serial) return;
  photoOffset += list.length;
  $('#photos-more').hidden = list.length < PAGE;
  if (reset && !list.length) $('#photos').append(el('div', { className: 'empty-state', textContent: 'Aucune photo' }));
  const queue = [];
  for (const p of list) {
    const cell = el('div', { className: 'photo', title: `${p.name}\n${new Date(p.date).toLocaleString('fr-FR')}` });
    const index = photoItems.length;
    photoItems.push(p);
    cell.dataset.id = String(p.id);
    pressable(cell, `Photo ${p.name}`, () => {
      if (photoSel.on) togglePhoto(p, cell);
      else openViewer(serial, index);
    });
    cell.draggable = true;
    cell.addEventListener('dragstart', e => photoDragStart(e, p, cell));
    $('#photos').append(cell);
    queue.push([p, cell]);
  }
  // Miniatures chargées 3 par 3 pour ne pas saturer la liaison.
  const worker = async () => {
    while (queue.length && serial === link.serial) {
      const [p, cell] = queue.shift();
      const key = `${serial}:${p.id}`;
      let b64 = thumbCache.get(key);
      if (!b64) {
        const r = await api.phone(serial, 'photos.thumb', { photoId: p.id, size: 256 });
        if (!r.ok) continue;
        b64 = r.data;
        thumbCache.set(key, b64);
      }
      cell.append(el('img', { src: `data:image/jpeg;base64,${b64}`, alt: p.name, loading: 'lazy' }));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}
// ---------- sélection de plusieurs photos : copier sur le PC ou glisser vers un dossier ----------
const photoSel = { on: false, ids: new Set(), ready: new Set() };

function updatePhotoBar() {
  const n = photoSel.ids.size;
  $('#photos-bar').hidden = !photoSel.on;
  $('#photos-select').setAttribute('aria-pressed', String(photoSel.on));
  $('#photos-select').textContent = photoSel.on ? '✓ Terminer la sélection' : '☑ Sélectionner';
  $('#photos-copy').textContent = `📋 Copier (${n})`;
  $('#photos-copy').disabled = !n;
  $('#photos-trash').textContent = `🗑 Supprimer (${n})`;
  $('#photos-trash').disabled = !n;
  if (!n || !photoSel.on) $('#photos-confirm').hidden = true;
  $('#photos-hint').textContent = photoSel.on
    ? 'Touche les photos à choisir, puis « Copier », ou glisse-les vers un dossier du PC.'
    : 'Photos récentes. Touche une photo pour la voir en grand, ou glisse-la vers un dossier du PC.';
}

// Chaque photo choisie est copiée tout de suite dans un dossier temporaire du PC : elle peut alors être glissée.
async function prefetchPhoto(p, cell) {
  const serial = link.serial;
  if (photoSel.ready.has(p.id)) return true;
  cell.classList.add('fetching');
  const r = await api.photoFetch(serial, { id: p.id, path: p.path, name: p.name });
  cell.classList.remove('fetching');
  if (r.ok) { photoSel.ready.add(p.id); cell.classList.add('ready'); }
  return r.ok;
}

function setPhotoSelected(p, cell, on) {
  if (on) photoSel.ids.add(p.id); else photoSel.ids.delete(p.id);
  cell.classList.toggle('selected', on);
  cell.setAttribute('aria-pressed', String(on));
  cell.setAttribute('aria-label', `${on ? 'Photo choisie' : 'Photo'} ${p.name}`);
  if (on) prefetchPhoto(p, cell);
}

function togglePhoto(p, cell) {
  setPhotoSelected(p, cell, !photoSel.ids.has(p.id));
  updatePhotoBar();
}

function photoCells() {
  return [...$('#photos').querySelectorAll('.photo')].map(cell => [photoItems.find(x => String(x.id) === cell.dataset.id), cell]).filter(([p]) => p);
}

$('#photos-select').addEventListener('click', () => {
  photoSel.on = !photoSel.on;
  if (!photoSel.on) for (const [p, cell] of photoCells()) setPhotoSelected(p, cell, false);
  updatePhotoBar();
});
$('#photos-all').addEventListener('click', () => { for (const [p, cell] of photoCells()) setPhotoSelected(p, cell, true); updatePhotoBar(); });
$('#photos-none').addEventListener('click', () => { for (const [p, cell] of photoCells()) setPhotoSelected(p, cell, false); updatePhotoBar(); });

$('#photos-copy').addEventListener('click', async () => {
  const chosen = photoItems.filter(p => photoSel.ids.has(p.id)).map(p => ({ id: p.id, path: p.path, name: p.name }));
  if (!chosen.length) return;
  $('#photos-copy').disabled = true;
  $('#photos-status').textContent = 'Choisis le dossier du PC…';
  const r = await api.photosCopy(link.serial, chosen);
  $('#photos-copy').disabled = !photoSel.ids.size;
  if (!r.ok) { $('#photos-status').textContent = ''; toast(r.error, true); return; }
  if (!r.data) { $('#photos-status').textContent = ''; return; } // annulé
  $('#photos-status').textContent = `${r.data.done} photo${r.data.done > 1 ? 's' : ''} copiée${r.data.done > 1 ? 's' : ''}` +
    (r.data.failed ? `, ${r.data.failed} en échec` : '');
});
api.onPhotosProgress(({ done, total, trash }) => {
  $('#photos-status').textContent = `${trash ? 'Mise à la corbeille' : 'Copie'} : ${done} / ${total}…`;
});

// Supprimer : les photos choisies vont dans la corbeille du téléphone (dossier Mobil/Corbeille), après confirmation.
$('#photos-trash').addEventListener('click', () => {
  const n = photoSel.ids.size;
  if (!n) return;
  $('#photos-confirm-text').textContent = `Mettre ${n} photo${n > 1 ? 's' : ''} à la corbeille ?`;
  $('#photos-confirm').hidden = false;
  $('#photos-confirm-no').focus();
});
$('#photos-confirm-no').addEventListener('click', () => { $('#photos-confirm').hidden = true; });
$('#photos-confirm-yes').addEventListener('click', async () => {
  const chosen = photoItems.filter(p => photoSel.ids.has(p.id)).map(p => ({ id: p.id, path: p.path, name: p.name }));
  $('#photos-confirm').hidden = true;
  if (!chosen.length) return;
  $('#photos-trash').disabled = true;
  const r = await api.photosTrash(state.selected, chosen);
  if (!r.ok) { $('#photos-status').textContent = ''; toast(r.error, true); updatePhotoBar(); return; }
  const moved = new Set(r.data.moved);
  for (const [p, cell] of photoCells()) {
    if (!moved.has(p.id)) continue;
    photoSel.ids.delete(p.id);
    photoSel.ready.delete(p.id);
    cell.remove();
  }
  photoItems = photoItems.filter(p => !moved.has(p.id));
  updatePhotoBar();
  $('#photos-status').textContent = `${moved.size} photo${moved.size > 1 ? 's' : ''} dans la corbeille` +
    (r.data.failed.length ? `, ${r.data.failed.length} en échec` : '') + ' (bouton « 🗑 Corbeille » pour les restaurer)';
});

// ---------- corbeille : photos (téléphone) et contacts (gardés par Ma Voix Mobile) ----------
const trash = { tab: 'photos', items: [], sel: new Set(), thumbs: new Map() };

async function openTrash(tab = trash.tab) {
  const dlg = $('#trash-dialog');
  if (!dlg.open) dlg.showModal();
  trash.tab = tab;
  document.querySelectorAll('[data-trash]').forEach(b => b.classList.toggle('active', b.dataset.trash === tab));
  trash.sel.clear();
  $('#trash-confirm').hidden = true;
  $('#trash-status').textContent = '';
  const grid = $('#trash-grid');
  grid.classList.toggle('photos', tab === 'photos');
  grid.classList.toggle('list', tab === 'contacts');
  grid.replaceChildren(el('div', { className: 'empty-state', textContent: 'Lecture de la corbeille…' }));
  const serial = state.selected;
  if (tab === 'photos') {
    $('#trash-note').textContent = 'Photos mises à la corbeille depuis Ma Voix Mobile : elles sont dans le dossier Mobil/Corbeille du téléphone.';
    if (!serial || isDirect(serial)) {
      trash.items = [];
      grid.replaceChildren(el('div', { className: 'empty-state', textContent: 'La corbeille des photos demande le téléphone relié par câble ou par Wi‑Fi adb.' }));
      renderTrashBar();
      return;
    }
    const r = await api.trashPhotos(serial);
    trash.items = r.ok ? r.data.map(x => ({ key: x.name, label: x.name, sub: x.original ? `De : ${x.original.replace(/^\/(sdcard|storage\/emulated\/0)\//, '')}` : '', date: x.date })) : [];
    if (!r.ok) toast(r.error, true);
  } else {
    $('#trash-note').textContent = 'Contacts supprimés depuis Ma Voix Mobile : une copie est gardée sur ce PC pour pouvoir les remettre.';
    const r = await api.trashContacts();
    trash.items = r.ok ? r.data.map(x => ({ key: x.key, label: x.name || (x.numbers || [])[0] || 'Contact', sub: (x.numbers || []).join(' · '), date: x.deletedAt })) : [];
  }
  renderTrash();
}

function renderTrashBar() {
  const n = trash.sel.size;
  $('#trash-restore').textContent = `↩ Restaurer (${n})`;
  $('#trash-purge').textContent = `✕ Supprimer définitivement (${n})`;
  $('#trash-restore').disabled = !n;
  $('#trash-purge').disabled = !n;
  if (!n) $('#trash-confirm').hidden = true;
}

function renderTrash() {
  const grid = $('#trash-grid');
  grid.replaceChildren();
  if (!trash.items.length) {
    grid.append(el('div', { className: 'empty-state', textContent: trash.tab === 'photos' ? 'Aucune photo dans la corbeille' : 'Aucun contact dans la corbeille' }));
  }
  const serial = state.selected;
  for (const it of trash.items) {
    const when = it.date ? ` · supprimé le ${new Date(it.date).toLocaleDateString('fr-FR')}` : '';
    let node;
    if (trash.tab === 'photos') {
      node = el('div', { className: 'photo', title: `${it.label}\n${it.sub}${when}` });
      const thumb = trash.thumbs.get(it.key);
      if (thumb) node.append(el('img', { src: thumb, alt: it.label }));
      else node.append(el('span', { className: 'trash-name', textContent: it.label }));
    } else {
      node = el('li', {},
        el('div', { className: 'avatar', textContent: initials(it.label) }),
        el('div', { className: 'grow' },
          el('div', { className: 'title', textContent: it.label }),
          el('div', { className: 'sub', textContent: it.sub + when })));
    }
    node.classList.toggle('selected', trash.sel.has(it.key));
    node.setAttribute('aria-pressed', String(trash.sel.has(it.key)));
    pressable(node, `${trash.sel.has(it.key) ? 'Choisi' : 'Choisir'} ${it.label}`, () => {
      if (trash.sel.has(it.key)) trash.sel.delete(it.key); else trash.sel.add(it.key);
      node.classList.toggle('selected', trash.sel.has(it.key));
      node.setAttribute('aria-pressed', String(trash.sel.has(it.key)));
      node.setAttribute('aria-label', `${trash.sel.has(it.key) ? 'Choisi' : 'Choisir'} ${it.label}`);
      renderTrashBar();
    });
    grid.append(node);
  }
  renderTrashBar();
  // Miniatures des photos de la corbeille, 2 par 2.
  if (trash.tab === 'photos') {
    const queue = trash.items.filter(it => !trash.thumbs.has(it.key));
    const worker = async () => {
      while (queue.length && $('#trash-dialog').open && trash.tab === 'photos') {
        const it = queue.shift();
        const r = await api.trashThumb(serial, it.key);
        if (!r.ok || !r.data) continue;
        trash.thumbs.set(it.key, r.data);
        const cell = [...$('#trash-grid').children].find(c => c.title && c.title.startsWith(it.label + '\n'));
        if (cell) cell.replaceChildren(el('img', { src: r.data, alt: it.label }));
      }
    };
    worker(); worker();
  }
}

async function trashAction(restore) {
  const keys = [...trash.sel];
  if (!keys.length) return;
  $('#trash-confirm').hidden = true;
  $('#trash-status').textContent = restore ? 'Restauration…' : 'Suppression…';
  const serial = state.selected;
  let r;
  if (trash.tab === 'photos') r = restore ? await api.trashRestorePhotos(serial, keys) : await api.trashPurgePhotos(serial, keys);
  else r = restore ? await api.trashRestoreContacts(link.serial, keys) : await api.trashPurgeContacts(link.serial, keys);
  if (!r.ok) { $('#trash-status').textContent = ''; toast(r.error, true); return; }
  const done = r.data && r.data.done ? r.data.done.length : keys.length;
  const failed = r.data && r.data.failed ? r.data.failed.length : 0;
  await openTrash(trash.tab);
  $('#trash-status').textContent = `${done} élément${done > 1 ? 's' : ''} ${restore ? 'restauré' : 'supprimé'}${done > 1 ? 's' : ''}` + (failed ? `, ${failed} en échec` : '');
  if (restore && trash.tab === 'photos' && activeTab === 'photos') loadPhotos(true);
  if (restore && trash.tab === 'contacts') contactsCache.delete(link.serial);
}

$('#btn-trash').addEventListener('click', () => openTrash('photos'));
$('#trash-close').addEventListener('click', () => $('#trash-dialog').close());
document.querySelectorAll('[data-trash]').forEach(b => b.addEventListener('click', () => openTrash(b.dataset.trash)));
$('#trash-all').addEventListener('click', () => { trash.items.forEach(it => trash.sel.add(it.key)); renderTrash(); });
$('#trash-none').addEventListener('click', () => { trash.sel.clear(); renderTrash(); });
$('#trash-restore').addEventListener('click', () => trashAction(true));
$('#trash-purge').addEventListener('click', () => {
  const n = trash.sel.size;
  if (!n) return;
  $('#trash-confirm-text').textContent = `Supprimer définitivement ${n} élément${n > 1 ? 's' : ''} ? Ce n'est pas réversible.`;
  $('#trash-confirm').hidden = false;
  $('#trash-confirm-no').focus();
});
$('#trash-confirm-no').addEventListener('click', () => { $('#trash-confirm').hidden = true; });
$('#trash-confirm-yes').addEventListener('click', () => trashAction(false));

// Glisser : la sélection si la photo en fait partie, sinon la photo seule.
function photoDragStart(e, p, cell) {
  e.preventDefault();
  const ids = photoSel.ids.has(p.id) ? [...photoSel.ids] : [p.id];
  const ready = ids.filter(id => photoSel.ready.has(id));
  if (ready.length) {
    api.photosStartDrag(link.serial, ready);
    if (ready.length < ids.length) toast(`${ready.length} photo(s) prêtes sur ${ids.length} : les autres se préparent`);
    return;
  }
  // Pas encore sur le PC : on la prépare, il suffira de la glisser à nouveau.
  toast('Préparation de la photo… glisse-la de nouveau dans un instant');
  prefetchPhoto(p, cell);
}

// ---------- visionneuse : la photo en entier, sur toute la fenêtre ----------
let photoItems = [];
const viewer = { serial: null, index: 0, token: 0 };

function openViewer(serial, index) {
  viewer.serial = serial;
  const dlg = $('#photo-viewer');
  if (!dlg.open) dlg.showModal();
  showViewerPhoto(index);
}

async function showViewerPhoto(index) {
  if (index < 0 || index >= photoItems.length) return;
  viewer.index = index;
  const token = ++viewer.token;
  const p = photoItems[index];
  const img = $('#viewer-img');
  const small = thumbCache.get(`${viewer.serial}:${p.id}`);
  img.src = small ? `data:image/jpeg;base64,${small}` : '';
  img.alt = p.name;
  $('#viewer-info').textContent = `${p.name} · ${new Date(p.date).toLocaleString('fr-FR')} · ${index + 1} / ${photoItems.length}`;
  $('#viewer-prev').disabled = index === 0;
  $('#viewer-next').disabled = index === photoItems.length - 1;
  $('#viewer-copy').hidden = isDirect(viewer.serial);
  $('#viewer-loading').hidden = false;
  // Grande image (l'app compagnon la limite à 1024 px) : la miniature reste affichée en attendant.
  const r = await api.phone(viewer.serial, 'photos.thumb', { photoId: p.id, size: 1024 });
  if (token !== viewer.token) return;
  $('#viewer-loading').hidden = true;
  if (r.ok && r.data) img.src = `data:image/jpeg;base64,${r.data}`;
}

$('#viewer-prev').addEventListener('click', () => showViewerPhoto(viewer.index - 1));
$('#viewer-next').addEventListener('click', () => showViewerPhoto(viewer.index + 1));
$('#viewer-close').addEventListener('click', () => $('#photo-viewer').close());
$('#viewer-copy').addEventListener('click', () => {
  const p = photoItems[viewer.index];
  if (p) call(api.pullFile(viewer.serial, p.path), d => `Copiée : ${d}`);
});
$('#photo-viewer').addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft') { e.preventDefault(); showViewerPhoto(viewer.index - 1); }
  if (e.key === 'ArrowRight') { e.preventDefault(); showViewerPhoto(viewer.index + 1); }
});
$('#photo-viewer').addEventListener('close', () => { viewer.token++; $('#viewer-img').src = ''; });

$('#photos-more').addEventListener('click', () => loadPhotos(false));
$('#photos-refresh').addEventListener('click', () => loadPhotos(true));

renderLinkStatus();

// ---------- « Relier à Ma Voix » : le code unique de Ma Voix (contacts du profil et abréviations) ----------
const maVoix = { status: null, contacts: [], abbr: null };
MobilAbreviations.attach($('#sms-body'), () => maVoix.abbr);

async function refreshMaVoix(sync = false) {
  if (sync) await api.lienSync();
  const r = await api.lienStatus();
  if (r.ok) renderMaVoix(r.data);
}

async function renderMaVoix(st) {
  const was = maVoix.status;
  maVoix.status = st;
  if (st.linked) {
    const [c, a] = await Promise.all([api.lienContacts(), api.lienAbbr()]);
    maVoix.contacts = c.ok ? c.data || [] : [];
    maVoix.abbr = a.ok && a.data ? MobilAbreviations.activeDictionary(a.data) : null;
  } else { maVoix.contacts = []; maVoix.abbr = null; }
  $('#lien-off').hidden = st.linked;
  $('#lien-on').hidden = !st.linked;
  $('#lien-state').textContent = st.linked
    ? `✓ Relié au profil « ${st.profileName} » : ${st.contacts} contact${st.contacts > 1 ? 's' : ''}, ${st.abbreviations} abréviation${st.abbreviations > 1 ? 's' : ''} personnelle${st.abbreviations > 1 ? 's' : ''}.`
    : "Ma Voix Mobile n'est pas relié à Ma Voix.";
  $('#lien-msg').textContent = st.message || '';
  if ('keyboard' in st) {
    $('#lien-keyboard').hidden = !st.keyboard;
    if (st.keyboard) $('#lien-keyboard').textContent = `🔗 Reprendre le lien de Ma Voix Clavier (profil « ${st.keyboard} »)`;
  }
  if (!was || was.contacts !== st.contacts || was.linked !== st.linked) {
    if (activeTab === 'contacts') renderBook();
    if ($('#contacts-dialog').open) renderContacts();
  }
}

$('#lien-keyboard').addEventListener('click', async () => {
  $('#lien-keyboard').disabled = true;
  $('#lien-msg').textContent = 'Connexion à Ma Voix…';
  const r = await api.lienFromKeyboard();
  $('#lien-keyboard').disabled = false;
  if (!r.ok) { $('#lien-msg').textContent = r.error; return; }
  toast(`✓ Relié à Ma Voix (${r.data.profileName})`);
  refreshMaVoix();
});
$('#lien-start').addEventListener('click', async () => {
  $('#lien-form').hidden = false;
  $('#lien-start').hidden = true;
  $('#lien-code').focus();
  // Code copié dans Ma Voix : rempli et relié sans autre geste.
  const c = await api.lienClipboardCode();
  if (c.ok && c.data && !$('#lien-code').value) {
    $('#lien-code').value = `${c.data.slice(0, 5)}-${c.data.slice(5)}`;
    $('#lien-form').requestSubmit();
  }
});
$('#lien-code').addEventListener('input', e => {
  const clean = e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 10);
  e.target.value = clean.length > 5 ? `${clean.slice(0, 5)}-${clean.slice(5)}` : clean;
});
$('#lien-form').addEventListener('submit', async e => {
  e.preventDefault();
  const code = $('#lien-code').value;
  if (code.replace(/-/g, '').length !== 10) { $('#lien-msg').textContent = 'Le code fait 10 caractères, par exemple ABCDE-23456.'; return; }
  $('#lien-join').disabled = true;
  $('#lien-msg').textContent = 'Connexion à Ma Voix…';
  const r = await api.lienJoin(code);
  $('#lien-join').disabled = false;
  if (!r.ok) { $('#lien-msg').textContent = r.error; return; }
  $('#lien-code').value = '';
  $('#lien-form').hidden = true;
  $('#lien-start').hidden = false;
  toast(`✓ Relié à Ma Voix (${r.data.profileName})`);
  refreshMaVoix();
});
$('#lien-cancel').addEventListener('click', () => {
  $('#lien-form').hidden = true;
  $('#lien-start').hidden = false;
  $('#lien-code').value = '';
});
// Délier : deux appuis (le premier demande confirmation), pratique avec le clic au survol.
let leaveArmed = 0;
$('#lien-leave').addEventListener('click', async () => {
  const b = $('#lien-leave');
  if (!leaveArmed) {
    b.textContent = '⚠ Confirmer : délier';
    $('#lien-msg').textContent = "Les contacts et abréviations de Ma Voix ne seront plus utilisés ici. Rien n'est effacé dans Ma Voix.";
    leaveArmed = setTimeout(() => { leaveArmed = 0; b.textContent = 'Délier'; }, 6000);
    return;
  }
  clearTimeout(leaveArmed); leaveArmed = 0;
  b.textContent = 'Délier';
  const r = await api.lienLeave();
  if (r.ok) renderMaVoix(r.data);
});
$('#lien-refresh').addEventListener('click', () => { $('#lien-msg').textContent = 'Mise à jour…'; refreshMaVoix(true); });
api.onLienState(st => renderMaVoix(st));
refreshMaVoix();
