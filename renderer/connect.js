// Fenêtre « Ajouter un téléphone » : pour l'instant le câble USB seulement (le Wi‑Fi se fait ensuite,
// avec « Passer en Wi‑Fi »). Wi‑Fi avec code, QR code, « Autour de moi » et Bluetooth n'apparaissent
// que s'ils sont activés dans window.MOBIL_MODES (renderer/modes.js).
// Utilise api, $, el, toast, call, state et refreshDevices définis dans app.js.

const dlg = $('#add-dialog');
const MODES = window.MOBIL_MODES || { usb: true, wifiAdb: true, wifiPair: false, lan: false, bluetooth: false };
const DEFAULT_CONN = MODES.lan ? 'nearby' : 'usb';
let connTab = DEFAULT_CONN;

// Onglets des modes désactivés : cachés (le code reste, pour pouvoir les réactiver).
{
  const off = { nearby: !MODES.lan, bt: !MODES.bluetooth, usb: !MODES.usb, wifi: !MODES.wifiPair, qr: !MODES.wifiPair };
  document.querySelectorAll('[data-conn]').forEach(b => { if (off[b.dataset.conn]) b.hidden = true; });
}
// Un seul onglet visible : pas besoin de la barre d'onglets.
const singleConn = [...document.querySelectorAll('[data-conn]')].filter(b => !b.hidden).length < 2;

function openAdd(tab) {
  if (!dlg.open) dlg.showModal();
  let t = tab || DEFAULT_CONN;
  if ((t === 'nearby' && !MODES.lan) || (t === 'bt' && !MODES.bluetooth) || ((t === 'wifi' || t === 'qr') && !MODES.wifiPair)) t = 'usb';
  $('#conn-tabs').hidden = t === 'nearby' || singleConn;
  $('#more-methods').hidden = t !== 'nearby';
  showConn(t);
}

function closeAdd() {
  api.qrCancel();
  stopScan();
  if (pairingId) { api.netCancelPair(); hidePairing(); }
  dlg.close();
}

$('#btn-add').addEventListener('click', () => openAdd());
$('#btn-add-empty').addEventListener('click', () => openAdd());
$('#add-close').addEventListener('click', closeAdd);
dlg.addEventListener('cancel', () => { api.qrCancel(); stopScan(); if (pairingId) { api.netCancelPair(); hidePairing(); } });
dlg.addEventListener('close', stopScan);
$('#more-methods').addEventListener('click', () => {
  $('#conn-tabs').hidden = false;
  $('#more-methods').hidden = true;
  showConn('usb');
});

document.querySelectorAll('[data-conn]').forEach(b => b.addEventListener('click', () => showConn(b.dataset.conn)));

function showConn(name) {
  if (connTab === 'qr' && name !== 'qr') api.qrCancel();
  if (name !== 'nearby') stopScan();
  connTab = name;
  document.querySelectorAll('[data-conn]').forEach(b => b.classList.toggle('active', b.dataset.conn === name));
  document.querySelectorAll('[data-conn-pane]').forEach(p => { p.hidden = p.dataset.connPane !== name; });
  if (name === 'nearby') startScan();
  if (name === 'wifi') discoverWifi();
  if (name === 'qr') startQr();
  if (name === 'bt') loadBt();
}

// Fermer la fenêtre dès qu'un nouveau téléphone apparaît (câble ou Wi‑Fi).
let knownSerials = null;
setInterval(() => {
  const serials = state.devices.filter(d => d.state === 'device').map(d => d.serial);
  if (knownSerials && dlg.open && connTab !== 'bt' && !pairingId) {
    const added = serials.find(s => !knownSerials.includes(s));
    if (added) {
      toast('Téléphone connecté !');
      state.selected = added;
      renderDeviceList();
      renderMain();
      closeAdd();
    }
  }
  knownSerials = serials;
}, 1000);

// ---------- Autour de moi ----------
let scanTimer = null;
let scanning = false;
let pairingId = null;

function startScan() {
  stopScan();
  $('#nearby-list').replaceChildren(el('li', { className: 'muted searching', textContent: 'Recherche des téléphones autour…' }));
  scan();
  scanTimer = setInterval(scan, 3500);
  loadDownloadQr();
}

function stopScan() {
  clearInterval(scanTimer);
  scanTimer = null;
}

async function scan() {
  if (scanning || pairingId) return;
  scanning = true;
  const r = await api.nearbyScan();
  scanning = false;
  if (!dlg.open || connTab !== 'nearby' || pairingId) return;
  renderNearby(r.ok ? r.data : { phones: [], adb: [] });
}

function renderNearby({ phones, adb }) {
  const ul = $('#nearby-list');
  ul.replaceChildren();
  const adbSerials = new Set(state.devices.map(d => d.serial));
  for (const p of phones) {
    const btn = el('button', { className: p.connected ? '' : 'primary', textContent: p.connected ? 'Connecté ✓' : 'Relier', disabled: p.connected });
    btn.addEventListener('click', () => (p.known ? reconnect(p, btn) : pair(p)));
    ul.append(el('li', {},
      el('div', { className: 'phone-ico', textContent: '📱' }),
      el('div', { className: 'grow' },
        el('div', { className: 'title', textContent: p.name }),
        el('div', { className: 'sub', textContent: p.known ? 'Déjà relié à ce PC · Wi‑Fi' : 'Ma Voix Compagnon · Wi‑Fi' })),
      btn));
  }
  for (const svc of adb) {
    const already = adbSerials.has(svc.address) || [...adbSerials].some(s => s.startsWith(svc.name));
    const btn = el('button', { textContent: already ? 'Connecté ✓' : 'Relier', disabled: already });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      await call(api.connect(svc.address), 'Connecté en Wi‑Fi');
      refreshDevices();
    });
    ul.append(el('li', {},
      el('div', { className: 'phone-ico', textContent: '🛠' }),
      el('div', { className: 'grow' },
        el('div', { className: 'title', textContent: svc.name.replace(/^adb-/, '').replace(/-\w+$/, '') }),
        el('div', { className: 'sub', textContent: 'Débogage sans fil · écran et fichiers' })),
      btn));
  }
  if (!ul.children.length) {
    ul.append(el('li', { className: 'muted searching' },
      el('span', { className: 'spinner' }),
      el('span', { textContent: 'Recherche… Ouvre Ma Voix Compagnon sur ton téléphone, connecté au même Wi‑Fi que ce PC.' })));
  }
}

async function reconnect(p, btn) {
  btn.disabled = true;
  btn.textContent = 'Connexion…';
  const r = await api.netConnect(p.id);
  if (!r.ok) { toast(r.error, true); btn.disabled = false; btn.textContent = 'Relier'; return; }
  await window.syncDirect(r.data.serial);
  toast(`${p.name} relié`);
  closeAdd();
}

async function pair(p) {
  pairingId = p.id;
  $('#nearby-list').hidden = true;
  $('#pair-box').hidden = false;
  $('#pair-name').textContent = p.name;
  $('#pair-code').textContent = '··· ···';
  $('#pair-msg').textContent = 'Connexion au téléphone…';
  const r = await api.netPair(p.id);
  if (pairingId !== p.id) return; // annulé
  if (!r.ok) {
    $('#pair-msg').textContent = r.error;
    $('#pair-msg').className = 'muted err-text';
    $('#pair-cancel').textContent = 'Retour';
    return;
  }
  hidePairing();
  await window.syncDirect(r.data.serial);
  toast(`${r.data.name} relié !`);
  closeAdd();
}

function hidePairing() {
  pairingId = null;
  $('#pair-box').hidden = true;
  $('#nearby-list').hidden = false;
  $('#pair-msg').className = 'muted';
  $('#pair-cancel').textContent = 'Annuler';
}

api.onNetCode(({ id, code }) => {
  if (id !== pairingId) return;
  $('#pair-code').textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
  $('#pair-msg').textContent = 'Sur le téléphone, vérifie que le même code s\'affiche puis appuie sur « Autoriser ».';
});

$('#pair-cancel').addEventListener('click', () => {
  api.netCancelPair();
  hidePairing();
  startScan();
});

let qrLoaded = false;
async function loadDownloadQr() {
  if (qrLoaded) return;
  const r = await api.downloadQr();
  if (!r.ok) return;
  qrLoaded = true;
  $('#dl-qr').src = r.data.dataUrl;
  $('#dl-url').textContent = r.data.url;
}

// ---------- Wi‑Fi ----------
async function discoverWifi() {
  const ul = $('#wifi-found');
  ul.replaceChildren(el('li', { className: 'muted', textContent: 'Recherche…' }));
  const r = await api.wifiDiscover();
  ul.replaceChildren();
  const connected = new Set(state.devices.map(d => d.serial));
  const list = r.ok ? r.data : [];
  if (!list.length) {
    ul.append(el('li', { className: 'muted small', textContent: "Aucun téléphone avec le débogage sans fil actif n'a été trouvé. Associe-le d'abord avec un code ou un QR code." }));
    return;
  }
  for (const svc of list) {
    const already = connected.has(svc.address) || [...connected].some(s => s.startsWith(svc.name));
    const btn = el('button', { textContent: already ? 'Connecté' : 'Se connecter', disabled: already });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      await call(api.connect(svc.address), 'Connecté en Wi‑Fi');
      refreshDevices();
    });
    ul.append(el('li', {},
      el('div', { className: 'grow' },
        el('div', { className: 'title', textContent: svc.name.replace(/^adb-/, '').replace(/-\w+$/, '') }),
        el('div', { className: 'sub', textContent: svc.address })),
      btn));
  }
}

// ---------- QR code ----------
const QR_TEXT = {
  waiting: "En attente du scan…",
  pairing: 'Code scanné, association en cours…',
  connecting: 'Associé ! Connexion au téléphone…',
};

async function startQr() {
  $('#qr-retry').hidden = true;
  $('#qr-img').removeAttribute('src');
  setQrStatus('Préparation du QR code…');
  const r = await api.qrStart();
  if (!r.ok) { setQrStatus(r.error, 'err'); $('#qr-retry').hidden = false; return; }
  $('#qr-img').src = r.data.dataUrl;
  setQrStatus(QR_TEXT.waiting);
}

function setQrStatus(text, cls = '') {
  const p = $('#qr-status');
  p.textContent = text;
  p.className = 'qr-status ' + cls;
}

api.onQrStatus(({ status, error, address }) => {
  if (status === 'done') {
    setQrStatus(`Connecté (${address}) ✓`, 'ok');
    refreshDevices();
  } else if (status === 'error') {
    setQrStatus(error, 'err');
    $('#qr-retry').hidden = false;
  } else if (QR_TEXT[status]) {
    setQrStatus(QR_TEXT[status]);
  }
});

$('#qr-retry').addEventListener('click', startQr);

// ---------- Bluetooth ----------
async function loadBt() {
  const msg = $('#bt-msg');
  msg.textContent = '';
  const avail = await api.btAvailable();
  if (!avail.ok || !avail.data) {
    msg.textContent = "Le Bluetooth n'est pas disponible dans cette version de Ma Voix Mobile.";
    $('#bt-connect').disabled = true;
    return;
  }
  const [phones, ports] = await Promise.all([api.btPhones(), api.btPorts()]);
  const ps = $('#bt-phone');
  ps.replaceChildren();
  const known = phones.ok ? phones.data : [];
  if (!known.length) ps.append(el('option', { value: '', textContent: 'Aucun : relie d\'abord le téléphone par câble ou Wi‑Fi' }));
  for (const p of known) ps.append(el('option', { value: p.id, textContent: p.name }));

  const pt = $('#bt-port');
  pt.replaceChildren();
  const list = ports.ok ? ports.data : [];
  if (!list.length) pt.append(el('option', { value: '', textContent: 'Aucun port : voir étape 4' }));
  for (const p of list) pt.append(el('option', { value: p.path, textContent: `${p.path}${p.bluetooth ? ' · Bluetooth' : ''}${p.name && p.name !== p.path ? ' · ' + p.name : ''}` }));

  // Reprend le port déjà utilisé avec ce téléphone.
  const pref = known.find(p => p.id === ps.value);
  if (pref && pref.btPort && list.some(p => p.path === pref.btPort)) pt.value = pref.btPort;
  $('#bt-connect').disabled = !known.length || !list.length;
  if (!ports.ok) msg.textContent = ports.error;
}

$('#bt-phone').addEventListener('change', loadBt);
$('#bt-refresh').addEventListener('click', loadBt);
api.onBtPhones(() => { if (dlg.open && connTab === 'bt') loadBt(); });

$('#bt-connect').addEventListener('click', async () => {
  const id = $('#bt-phone').value, port = $('#bt-port').value;
  if (!id || !port) return;
  const btn = $('#bt-connect'), msg = $('#bt-msg');
  btn.disabled = true;
  msg.textContent = 'Connexion en Bluetooth…';
  const r = await api.btConnect(id, port);
  btn.disabled = false;
  if (!r.ok) { msg.textContent = r.error; return; }
  msg.textContent = '';
  await window.syncDirect(r.data.serial);
  toast(`${r.data.name} relié en Bluetooth`);
  closeAdd();
});

// Un téléphone relié sans adb qui se déconnecte disparaît de la liste.
api.onCompanionState(({ serial, connected }) => {
  if (connected) return;
  if (serial.startsWith('bt:')) {
    api.btDisconnect(serial).then(() => window.syncDirect());
    toast('Liaison Bluetooth perdue', true);
  } else if (serial.startsWith('net:') && serial !== `net:${pairingId}`) {
    toast('Liaison Wi‑Fi perdue : reconnexion automatique dès que le téléphone est de retour.', true);
  }
});
