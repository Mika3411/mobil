const api = window.mobil;
const $ = sel => document.querySelector(sel);

const state = {
  devices: [],
  direct: [],      // téléphones reliés sans adb (Wi‑Fi direct ou Bluetooth)
  selected: null,
  mirrors: new Set(),
  dir: '/sdcard',
};

// ---------- utilitaires ----------
/** Rend un élément de liste utilisable sans souris : la commande vocale de Windows (« clic … »),
 *  le clavier (Tab puis Entrée) et les lecteurs d'écran le voient comme un bouton nommé. */
function pressable(node, label, fn) {
  node.setAttribute('role', 'button');
  node.tabIndex = 0;
  node.setAttribute('aria-label', label);
  node.addEventListener('click', fn);
  node.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
  });
  return node;
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isErr ? 7000 : 3500);
}

async function call(promise, okMsg) {
  const r = await promise;
  if (!r.ok) { toast(r.error, true); return null; }
  if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r.data) : okMsg);
  return r.data ?? true;
}

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of children) e.append(c);
  return e;
}

function fmtBytes(n) {
  if (!n) return '—';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i > 2 ? 1 : 0)} ${u[i]}`;
}

const current = () => state.devices.find(d => d.serial === state.selected);
const isDirect = serial => /^(bt|net):/.test(serial || '');

// ---------- appareils ----------
async function refreshDevices() {
  const r = await api.listDevices();
  if (!r.ok) {
    showToolsWarning(r.error);
    return;
  }
  const before = JSON.stringify(state.devices);
  state.devices = [...r.data, ...state.direct];
  if (before === JSON.stringify(state.devices)) return;

  const usable = state.devices.filter(d => d.state === 'device');
  if (!state.devices.some(d => d.serial === state.selected)) {
    state.selected = usable[0]?.serial || null;
  }
  renderDeviceList();
  renderMain();
}

function renderDeviceList() {
  const list = $('#device-list');
  list.replaceChildren();
  $('#no-device').hidden = state.devices.length > 0;
  for (const d of state.devices) {
    let badge;
    if (d.direct) badge = el('span', { className: 'badge bt', textContent: d.kind === 'bt' ? 'Bluetooth' : 'Wi‑Fi' });
    else if (d.state === 'device') badge = el('span', { className: 'badge ok', textContent: d.wifi ? 'Wi‑Fi' : 'USB' });
    else if (d.state === 'unauthorized') badge = el('span', { className: 'badge warn', textContent: 'À autoriser' });
    else badge = el('span', { className: 'badge', textContent: 'Hors ligne' });

    const li = el('li', { className: d.serial === state.selected ? 'active' : '' },
      el('div', {},
        el('div', { className: 'name', textContent: d.model || 'Téléphone' }),
        el('div', { className: 'meta', textContent: d.direct ? (d.detail || '') : d.serial })),
      badge);
    pressable(li, `Choisir ${d.model || 'le téléphone'}`, () => {
      if (d.state === 'unauthorized') {
        toast("Déverrouille le téléphone et appuie sur « Autoriser » dans la fenêtre de débogage USB.");
        return;
      }
      if (d.state !== 'device') return;
      state.selected = d.serial;
      renderDeviceList();
      renderMain();
    });
    list.append(li);
  }
}

async function renderMain() {
  const d = current();
  const ready = d && d.state === 'device';
  $('#empty').hidden = !!ready;
  $('#device').hidden = !ready;
  if (!ready) return;

  $('#d-name').textContent = d.model || 'Téléphone';
  const kindName = d.kind === 'bt' ? 'Bluetooth' : 'Wi‑Fi';
  $('#d-sub').textContent = d.direct ? `${kindName} · ${d.detail || ''}` : d.serial;
  $('#d-conn').textContent = d.direct ? kindName : (d.wifi ? 'Wi‑Fi' : 'USB');
  // Sans adb (Wi‑Fi direct ou Bluetooth) : ni écran, ni fichiers, ni touches.
  document.querySelectorAll('.adb-only').forEach(e => e.classList.toggle('off', !!d.direct));
  // Wi‑Fi direct (pas Bluetooth) : écran sans débogage par Ma Voix Compagnon.
  document.querySelectorAll('.direct-only').forEach(e => e.classList.toggle('off', !(d.direct && d.kind !== 'bt')));
  if (d.direct && typeof activeTab !== 'undefined' && (activeTab === 'files' || activeTab === 'apps')) showTab('home');
  $('#direct-note').hidden = !d.direct;
  if (d.direct) {
    $('#d-battery').textContent = '—';
    loadInfo(d.serial);
    if (window.onDeviceSelected) window.onDeviceSelected(d.serial, { bt: true });
    return;
  }
  $('#btn-wifi').hidden = d.wifi;
  $('#btn-disconnect').hidden = !d.wifi;
  updateMirrorButton();
  state.dir = '/sdcard';
  loadFiles();
  loadInfo(d.serial);
  if (window.onDeviceSelected) window.onDeviceSelected(d.serial);
}

async function loadInfo(serial) {
  if (isDirect(serial)) {
    const s = await api.phone(serial, 'status');
    if (!s.ok || serial !== state.selected) return;
    const b = s.data.battery || {};
    $('#d-battery').textContent = b.level != null ? `${b.level} %${b.charging ? ' ⚡' : ''}` : '—';
    $('#d-sub').textContent = `Android ${s.data.android || '?'} · ${serial.startsWith('bt:') ? 'Bluetooth' : 'Wi‑Fi'}`;
    return;
  }
  const r = await api.deviceInfo(serial);
  if (!r.ok || serial !== state.selected) return;
  const i = r.data;
  const name = [i.manufacturer, i.model].filter(Boolean).join(' ');
  if (name) $('#d-name').textContent = name.replace(/^(\w)/, c => c.toUpperCase());
  $('#d-sub').textContent = `Android ${i.android || '?'}${i.ip ? ' · ' + i.ip : ''}`;
  $('#d-battery').textContent = i.battery.level != null ? `${i.battery.level} %${i.battery.charging ? ' ⚡' : ''}` : '—';
  $('#d-storage').textContent = i.storage ? `${fmtBytes(i.storage.used)} / ${fmtBytes(i.storage.total)}` : '—';
}

// ---------- miroir d'écran ----------
function updateMirrorButton() {
  const on = state.mirrors.has(state.selected);
  const b = $('#btn-mirror');
  b.textContent = on ? "Fermer l'écran" : "Afficher l'écran";
  b.classList.toggle('danger', on);
}

$('#btn-mirror').addEventListener('click', async () => {
  const d = current();
  if (!d) return;
  if (state.mirrors.has(d.serial)) { await call(api.stopMirror(d.serial)); return; }
  const opts = {
    maxSize: Number($('#opt-size').value),
    bitrate: 8,
    screenOff: $('#opt-screenoff').checked,
    stayAwake: $('#opt-awake').checked,
    noAudio: $('#opt-noaudio').checked,
    alwaysOnTop: $('#opt-top').checked,
    record: $('#opt-record').checked,
    hid: $('#opt-hid').checked,
  };
  await call(api.startMirror(d.serial, opts, d.model || 'Mobil'));
});

$('#btn-ecran').addEventListener('click', async () => {
  const d = current();
  if (d) await call(api.ecranOpen(d.serial, d.model || 'Téléphone'));
});

api.onMirrorState(({ serial, running, error }) => {
  if (running) state.mirrors.add(serial); else state.mirrors.delete(serial);
  updateMirrorButton();
  if (error) toast(error, true);
});

// ---------- Wi‑Fi ----------
$('#btn-wifi').addEventListener('click', async e => {
  e.target.disabled = true;
  toast('Passage en Wi‑Fi…');
  const res = await call(api.switchToWifi(state.selected),
    "Connecté en Wi‑Fi. Tu peux débrancher le câble.");
  e.target.disabled = false;
  if (res) refreshDevices();
});

$('#btn-disconnect').addEventListener('click', async () => {
  await call(api.disconnect(state.selected), 'Déconnecté');
  refreshDevices();
});

// ---------- connexion Wi‑Fi manuelle ----------
$('#connect-form').addEventListener('submit', async e => {
  e.preventDefault();
  const host = $('#connect-host').value.trim();
  await call(api.connect(host.includes(':') ? host : host + ':5555'), m => m);
  refreshDevices();
});

$('#pair-form').addEventListener('submit', async e => {
  e.preventDefault();
  const ok = await call(api.pair($('#pair-host').value.trim(), $('#wifi-code').value.trim()),
    'Associé ! Saisis maintenant l\'adresse IP:port affichée sur le téléphone dans « Se connecter ».');
  if (ok) $('#wifi-code').value = '';
});

// ---------- envoi de fichiers ----------
async function sendPaths(paths) {
  if (!paths.length || !state.selected) return;
  const log = $('#send-log');
  for (const p of paths) {
    const name = p.split(/[\\/]/).pop();
    const li = el('li', { textContent: `⏳ ${name}` });
    log.prepend(li);
    const r = await api.sendFiles(state.selected, [p]);
    const res = r.ok ? r.data[0] : { ok: false, error: r.error };
    li.className = res.ok ? 'ok' : 'err';
    li.textContent = res.ok
      ? `✓ ${name} ${res.installed ? 'installé' : '→ Téléchargements'}`
      : `✗ ${name} : ${res.error}`;
  }
  loadFiles();
}

const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('over')));
drop.addEventListener('drop', e => {
  e.preventDefault();
  sendPaths([...e.dataTransfer.files].map(f => api.pathForFile(f)).filter(Boolean));
});
// Évite que l'app navigue vers un fichier lâché ailleurs dans la fenêtre.
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());

$('#btn-pick').addEventListener('click', async () => {
  const paths = await call(api.pickFiles());
  if (paths) sendPaths(paths);
});

// ---------- explorateur ----------
async function loadFiles() {
  const serial = state.selected;
  if (!serial) return;
  const r = await api.listFiles(serial, state.dir);
  if (serial !== state.selected) return;
  const list = $('#files');
  list.replaceChildren();
  if (!r.ok) { list.append(el('li', { className: 'muted', textContent: r.error })); return; }
  state.dir = r.data.dir;
  $('#files-path').textContent = state.dir;
  if (!r.data.entries.length) list.append(el('li', { className: 'muted', textContent: 'Dossier vide' }));
  for (const f of r.data.entries) {
    const li = el('li', { textContent: `${f.dir ? '📁' : '📄'} ${f.name}`, title: f.dir ? 'Ouvrir' : 'Copier sur le PC' });
    const full = state.dir.replace(/\/$/, '') + '/' + f.name;
    if (f.dir) pressable(li, `Ouvrir ${f.name}`, () => { state.dir = full; loadFiles(); });
    else pressable(li, `Copier ${f.name}`, () => call(api.pullFile(serial, full), p => `Copié : ${p}`));
    list.append(li);
  }
}

$('#btn-up').addEventListener('click', () => {
  if (state.dir === '/sdcard' || state.dir === '/storage') return;
  state.dir = state.dir.replace(/\/[^/]+\/?$/, '') || '/sdcard';
  loadFiles();
});
$('#btn-refresh-files').addEventListener('click', loadFiles);

// ---------- démarrage ----------
// Téléphones reliés sans adb (Wi‑Fi direct, Bluetooth) : la liste vient de l'app principale.
async function syncDirect(select) {
  const r = await api.directLinked();
  if (!r.ok) return;
  state.direct = r.data.map(p => ({ serial: p.serial, state: 'device', model: p.name, direct: true, kind: p.kind, detail: p.detail }));
  if (select) state.selected = select;
  state.devices = [];
  refreshDevices();
}
window.syncDirect = syncDirect;
api.onDirectChanged(() => syncDirect());

function showToolsWarning(msg) {
  const w = $('#tools-warning');
  w.textContent = msg;
  w.hidden = false;
}

(async () => {
  const running = await api.runningMirrors();
  if (running.ok) running.data.forEach(s => state.mirrors.add(s));
  await syncDirect();
  setInterval(refreshDevices, 3000);
  setInterval(() => state.selected && loadInfo(state.selected), 30000);
})();

// ---------- réglage du clic au survol ----------
{
  const STEPS = [500, 800, 1000, 1500, 2000, 2500, 3000, 4000];
  window.mobilDwell.onChange(({ on, ms }) => {
    $('#dwell-on').checked = on;
    $('#dwell-val').textContent = `${(ms / 1000).toLocaleString('fr-FR')} s`;
    $('#dwell-delay').classList.toggle('off', !on);
  });
  $('#dwell-on').addEventListener('change', e => window.mobilDwell.setOn(e.target.checked));
  const step = dir => {
    const cur = window.mobilDwell.ms;
    let i = STEPS.findIndex(v => v >= cur);
    if (i < 0) i = STEPS.length - 1;
    if (STEPS[i] !== cur && dir < 0) i++;
    window.mobilDwell.setMs(STEPS[Math.min(STEPS.length - 1, Math.max(0, i + dir))]);
  };
  $('#dwell-less').addEventListener('click', () => step(-1));
  $('#dwell-more').addEventListener('click', () => step(1));
}

// ---------- réglages de l'écran (dans une fenêtre, pour garder l'accueil sans défilement) ----------
const screenDlg = $('#screen-dialog');
$('#btn-screen-settings').addEventListener('click', () => { if (!screenDlg.open) screenDlg.showModal(); });
$('#screen-close').addEventListener('click', () => screenDlg.close());
$('#screen-ok').addEventListener('click', () => screenDlg.close());

// ---------- listes longues : pages ▲ ▼ au lieu des barres de défilement ----------
[
  ['#device-list', 'des téléphones'],
  ['#files', 'des fichiers'],
  ['#send-log', 'des envois'],
  ['#threads', 'des conversations'],
  ['#messages', 'des messages'],
  ['#call-log', 'du journal d\'appels'],
  ['#notifs', 'des notifications'],
  ['#photos', 'des photos'],
  ['#nearby-list', 'des téléphones trouvés'],
  ['#wifi-found', 'des téléphones Wi‑Fi'],
  ['#contacts-list', 'des contacts'],
  ['#book-list', 'du carnet de contacts'],
  ['#ce-numbers', 'des numéros'],
  ['#trash-grid', 'de la corbeille'],
].forEach(([sel, label]) => window.mobilPager.attach($(sel), label));

// ---------- accessibilité : taille des boutons et clic au survol ----------
const a11yDlg = $('#a11y-dialog');
$('#btn-a11y').addEventListener('click', () => { if (!a11yDlg.open) a11yDlg.showModal(); });
$('#a11y-close').addEventListener('click', () => a11yDlg.close());
$('#a11y-ok').addEventListener('click', () => a11yDlg.close());
$('#ui-big').addEventListener('click', () => window.mobilUi.setBig(true));
$('#ui-small').addEventListener('click', () => window.mobilUi.setBig(false));
window.mobilUi.onChange(big => {
  $('#ui-big').setAttribute('aria-pressed', String(big));
  $('#ui-small').setAttribute('aria-pressed', String(!big));
  requestAnimationFrame(() => window.mobilPager.refreshAll());
});

// ---------- applications : une seule app dans sa fenêtre, sur un écran virtuel ----------
const RECENT_KEY = 'mobil.recentApps';
const appsState = { serial: null, list: [], open: new Set(), icons: new Map(), selecting: false, sel: new Set(), links: new Set() };
const readRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };
function pushRecent(pkg) {
  const r = [pkg, ...readRecent().filter(p => p !== pkg)].slice(0, 8);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(r)); } catch { /* stockage indisponible */ }
}

async function loadApps(force = false) {
  const serial = state.selected;
  if (!serial) return;
  const grid = $('#apps-grid');
  if (force || appsState.serial !== serial || !appsState.list.length) {
    grid.replaceChildren(el('div', { className: 'empty-state', textContent: 'Lecture des applications du téléphone…' }));
    const r = await api.appsList(serial, force);
    if (serial !== state.selected) return;
    if (!r.ok) { grid.replaceChildren(el('div', { className: 'empty-state', textContent: r.error })); return; }
    appsState.serial = serial;
    appsState.list = r.data;
  }
  const running = await api.appsRunning(serial);
  appsState.open = new Set(running.ok ? running.data : []);
  await refreshShortcuts();
  renderApps();
  loadAppIcons(serial);
}

function renderApps() {
  const grid = $('#apps-grid');
  // Recherche sans accents ni majuscules, sur le nom et sur le paquet.
  const fold = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const q = fold($('#apps-search').value.trim());
  const recent = readRecent();
  const rank = a => (appsState.open.has(a.pkg) ? 0 : recent.includes(a.pkg) ? 1 : 2);
  // Pertinence : nom exact, puis nom qui commence par le texte (ou un mot du nom),
  // puis nom qui le contient, puis seulement le nom de paquet.
  const match = a => {
    if (!q) return 0;
    const n = fold(a.label);
    if (n === q) return 1;
    if (n.startsWith(q)) return 2;
    if (n.split(/[^\p{L}\p{N}]+/u).some(w => w.startsWith(q))) return 3;
    if (n.includes(q)) return 4;
    return fold(a.pkg).includes(q) ? 5 : 9;
  };
  const list = appsState.list
    .filter(a => match(a) < 9)
    .sort((a, b) => match(a) - match(b) || rank(a) - rank(b) || (rank(a) === 1 ? recent.indexOf(a.pkg) - recent.indexOf(b.pkg) : 0) || a.label.localeCompare(b.label, 'fr'));
  grid.replaceChildren();
  if (!list.length) grid.append(el('div', { className: 'empty-state', textContent: 'Aucune application trouvée' }));
  for (const a of list) {
    const isOpen = appsState.open.has(a.pkg);
    const open = el('button', { type: 'button', className: 'app-open' },
      appIcon(a),
      el('span', { className: 'app-name', textContent: a.label }),
      el('span', { className: 'app-state', textContent: isOpen ? '● Ouverte' : recent.includes(a.pkg) ? 'Récente' : '' }));
    const picked = appsState.sel.has(a.pkg);
    open.setAttribute('aria-label', appsState.selecting ? `${picked ? 'Choisie' : 'Choisir'} ${a.label}` : `${isOpen ? 'Application ouverte' : 'Ouvrir'} ${a.label}`);
    if (appsState.selecting) open.setAttribute('aria-pressed', String(picked));
    open.addEventListener('click', async () => {
      if (appsState.selecting) { toggleAppSel(a.pkg); return; }
      if (appsState.open.has(a.pkg)) { toast(`${a.label} est déjà ouverte dans sa fenêtre`); return; }
      pushRecent(a.pkg);
      open.disabled = true;
      const r = await api.appOpen(state.selected, a.pkg, a.label);
      open.disabled = false;
      if (!r.ok) toast(r.error, true);
      else toast(`${a.label} s'ouvre dans sa fenêtre…`);
    });
    const tile = el('div', { className: 'app-tile' + (isOpen ? ' open' : '') + (picked ? ' selected' : '') }, open);
    if (isOpen && !appsState.selecting) {
      const close = el('button', { type: 'button', className: 'app-close', textContent: '✕ Fermer' });
      close.setAttribute('aria-label', `Fermer ${a.label}`);
      close.addEventListener('click', () => api.appClose(state.selected, a.pkg));
      const write = el('button', { type: 'button', className: 'app-close', textContent: '✍ Écrire' });
      write.setAttribute('aria-label', `Écrire dans ${a.label}`);
      write.addEventListener('click', async () => { const r = await api.appWrite(state.selected, a.pkg); if (!r.ok) toast(r.error, true); });
      tile.append(el('div', { className: 'app-actions' }, write, close));
    }
    grid.append(tile);
  }
}

// Logo de l'app (fourni par Ma Voix Compagnon), sinon sa première lettre.
function appIcon(a) {
  const png = appsState.icons.get(a.pkg);
  if (png) return el('img', { className: 'app-ico', src: `data:image/png;base64,${png}`, alt: '' });
  return el('span', { className: 'app-ico', textContent: (a.label.match(/[\p{L}\d]/u) || ['?'])[0].toUpperCase() });
}

async function loadAppIcons(serial) {
  const missing = appsState.list.map(a => a.pkg).filter(p => !appsState.icons.has(p));
  let changed = false;
  for (let i = 0; i < missing.length; i += 40) {
    if (serial !== state.selected) return;
    const r = await api.phone(serial, 'apps.icons', { packages: missing.slice(i, i + 40), size: 96 });
    if (!r.ok) return; // app compagnon trop ancienne ou pas reliée : on garde les lettres
    for (const [pkg, png] of Object.entries(r.data || {})) if (typeof png === 'string' && png) { appsState.icons.set(pkg, png); changed = true; }
  }
  if (changed && serial === state.selected) renderApps();
}

// Sélection : choisir des apps pour créer leurs raccourcis sur le bureau du PC.
function updateAppsBar() {
  const n = appsState.sel.size;
  $('#apps-bar').hidden = !appsState.selecting;
  $('#apps-select').setAttribute('aria-pressed', String(appsState.selecting));
  $('#apps-select').textContent = appsState.selecting ? '✓ Terminer' : '☑ Sélectionner';
  $('#apps-shortcut').textContent = `🔗 Créer le raccourci (${n})`;
  $('#apps-shortcut').disabled = !n;
  const withLink = [...appsState.sel].filter(p => appsState.links.has(p)).length;
  $('#apps-unshortcut').textContent = `✕ Supprimer le raccourci (${withLink})`;
  $('#apps-unshortcut').disabled = !withLink;
  $('#apps-uninstall').textContent = `⚠ Désinstaller (${n})`;
  $('#apps-uninstall').disabled = !n;
  if (!n || !appsState.selecting) $('#apps-confirm').hidden = true;
}

async function refreshShortcuts() {
  const r = await api.appShortcuts();
  appsState.links = new Set(r.ok ? r.data : []);
}

$('#apps-unshortcut').addEventListener('click', async () => {
  const pkgs = [...appsState.sel].filter(p => appsState.links.has(p));
  const r = await api.appRemoveShortcuts(pkgs);
  if (!r.ok) { toast(r.error, true); return; }
  await refreshShortcuts();
  $('#apps-status').textContent = `${r.data} raccourci${r.data > 1 ? 's' : ''} retiré${r.data > 1 ? 's' : ''} du bureau`;
  updateAppsBar();
  renderApps();
});

// Désinstaller : confirmation qui nomme les apps ; le PC refuse les apps système et Ma Voix Compagnon.
$('#apps-uninstall').addEventListener('click', () => {
  const names = appsState.list.filter(a => appsState.sel.has(a.pkg)).map(a => a.label);
  if (!names.length) return;
  $('#apps-confirm-text').textContent = `Désinstaller du téléphone : ${names.join(', ')} ? ` +
    'Leurs données seront effacées et ce n\'est pas réversible.';
  $('#apps-confirm').hidden = false;
  $('#apps-confirm-no').focus();
});
$('#apps-confirm-no').addEventListener('click', () => { $('#apps-confirm').hidden = true; });
$('#apps-confirm-yes').addEventListener('click', async () => {
  const pkgs = [...appsState.sel];
  $('#apps-confirm').hidden = true;
  if (!pkgs.length) return;
  $('#apps-status').textContent = 'Désinstallation…';
  const r = await api.appsUninstall(state.selected, pkgs);
  if (!r.ok) { $('#apps-status').textContent = ''; toast(r.error, true); return; }
  const ok = r.data.filter(x => x.ok);
  const ko = r.data.filter(x => !x.ok);
  $('#apps-status').textContent = (ok.length ? `Désinstallée${ok.length > 1 ? 's' : ''} : ${ok.map(x => x.label).join(', ')}. ` : '') +
    (ko.length ? `Refusée${ko.length > 1 ? 's' : ''} : ${ko.map(x => `${x.label} (${x.error})`).join(' ; ')}` : '');
  appsState.sel.clear();
  await loadApps(true);
  updateAppsBar();
});
function toggleAppSel(pkg) {
  if (appsState.sel.has(pkg)) appsState.sel.delete(pkg); else appsState.sel.add(pkg);
  updateAppsBar();
  renderApps();
}
$('#apps-select').addEventListener('click', () => {
  appsState.selecting = !appsState.selecting;
  appsState.sel.clear();
  $('#apps-status').textContent = '';
  updateAppsBar();
  renderApps();
});
$('#apps-all').addEventListener('click', () => { appsState.list.forEach(a => appsState.sel.add(a.pkg)); updateAppsBar(); renderApps(); });
$('#apps-none').addEventListener('click', () => { appsState.sel.clear(); updateAppsBar(); renderApps(); });
$('#apps-shortcut').addEventListener('click', async () => {
  const chosen = appsState.list.filter(a => appsState.sel.has(a.pkg));
  if (!chosen.length) return;
  if (chosen.length > 12) { toast('12 raccourcis au maximum à la fois', true); return; }
  let ok = 0;
  for (const a of chosen) {
    const r = await api.appShortcut(state.selected, a.pkg, a.label, appsState.icons.get(a.pkg) || null);
    if (r.ok) ok++; else toast(r.error, true);
  }
  $('#apps-status').textContent = `${ok} raccourci${ok > 1 ? 's' : ''} créé${ok > 1 ? 's' : ''} sur le bureau du PC`;
  await refreshShortcuts();
  updateAppsBar();
});
api.onToast(({ text, err }) => toast(text, !!err));

$('#apps-search').addEventListener('input', renderApps);
$('#apps-refresh').addEventListener('click', () => loadApps(true));
api.onAppsState(({ serial, app, running, error }) => {
  if (serial !== state.selected) return;
  if (running) appsState.open.add(app); else appsState.open.delete(app);
  if (error) toast(error, true);
  if (appsState.serial === serial) renderApps();
});
window.mobilPager.attach($('#apps-grid'), 'des applications');

// ---------- démarrer Ma Voix Mobile avec Windows (dans « Accessibilité ») ----------
async function renderAutostart() {
  const r = await api.autostartGet();
  const b = $('#autostart');
  const s = r.ok ? r.data : { available: false, enabled: false };
  b.disabled = !s.available;
  b.setAttribute('aria-pressed', String(s.enabled));
  b.classList.toggle('on', s.enabled);
  b.textContent = `🚀 Démarrer Ma Voix Mobile avec Windows : ${s.enabled ? 'oui' : 'non'}`;
  $('#autostart-note').textContent = !s.available
    ? 'Disponible avec le fichier Ma-Voix-Mobile.exe (pas en mode développement).'
    : s.enabled ? 'Ma Voix Mobile s’ouvrira tout seul à l’ouverture de ta session Windows.' : 'Touche le bouton pour que Ma Voix Mobile s’ouvre tout seul au démarrage.';
}
$('#autostart').addEventListener('click', async () => {
  const on = $('#autostart').getAttribute('aria-pressed') !== 'true';
  const r = await api.autostartSet(on);
  if (!r.ok) toast(r.error, true);
  renderAutostart();
});
$('#btn-a11y').addEventListener('click', renderAutostart);
