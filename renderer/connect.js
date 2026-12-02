// Fenêtre « Ajouter un téléphone » : câble, Wi‑Fi, QR code, Bluetooth.
// Utilise api, $, el, toast, call et refreshDevices définis dans app.js.

const dlg = $('#add-dialog');
let connTab = 'usb';

function openAdd(tab) {
  if (!dlg.open) dlg.showModal();
  showConn(tab || connTab);
}

function closeAdd() {
  api.qrCancel();
  dlg.close();
}

$('#btn-add').addEventListener('click', () => openAdd());
$('#btn-add-empty').addEventListener('click', () => openAdd());
$('#add-close').addEventListener('click', closeAdd);
dlg.addEventListener('cancel', () => api.qrCancel());

document.querySelectorAll('[data-conn]').forEach(b => b.addEventListener('click', () => showConn(b.dataset.conn)));

function showConn(name) {
  if (connTab === 'qr' && name !== 'qr') api.qrCancel();
  connTab = name;
  document.querySelectorAll('[data-conn]').forEach(b => b.classList.toggle('active', b.dataset.conn === name));
  document.querySelectorAll('[data-conn-pane]').forEach(p => { p.hidden = p.dataset.connPane !== name; });
  if (name === 'wifi') discoverWifi();
  if (name === 'qr') startQr();
  if (name === 'bt') loadBt();
}

// Fermer la fenêtre dès qu'un nouveau téléphone apparaît (câble ou Wi‑Fi).
let knownSerials = null;
setInterval(() => {
  const serials = state.devices.filter(d => d.state === 'device').map(d => d.serial);
  if (knownSerials && dlg.open && connTab !== 'bt') {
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
    msg.textContent = "Le Bluetooth n'est pas disponible dans cette version de Mobil.";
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
  await syncBt(r.data.serial);
  toast(`${r.data.name} relié en Bluetooth`);
  closeAdd();
});

async function syncBt(select) {
  const r = await api.btLinked();
  if (r.ok) window.setBtDevices(r.data, select);
}

// Un téléphone Bluetooth qui se déconnecte disparaît de la liste.
api.onCompanionState(({ serial, connected }) => {
  if (serial.startsWith('bt:') && !connected) {
    api.btDisconnect(serial).then(() => syncBt());
    toast('Liaison Bluetooth perdue', true);
  }
});
