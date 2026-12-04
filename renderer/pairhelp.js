// Aide à l'appairage : un guide pas à pas, une étape par écran (pas de défilement), pour chaque façon de relier le téléphone.
(() => {
  const $ = s => document.querySelector(s);
  const DEV = [
    { icon: '⚙️', title: 'Activer les options pour les développeurs', items: [
      'Sur le téléphone, ouvre « Paramètres ».',
      'Va dans « À propos du téléphone » › « Informations sur le logiciel ».',
      'Touche 7 fois « Numéro de version » (« Numéro de build »).',
      'Entre ton code si le téléphone le demande : « Mode développeur activé » s\'affiche.',
    ] },
  ];
  const TROUBLE = { icon: '🛠️', title: 'Ça ne marche pas ?', items: [
    'Câble : utilise un câble qui transfère les données (pas seulement la charge), branché directement au PC.',
    'Sur le téléphone, choisis le mode USB « Transfert de fichiers » dans la notification USB.',
    'Désactive puis réactive « Débogage USB », puis rebranche.',
    'Passer en Wi‑Fi : le PC et le téléphone doivent être sur le même réseau Wi‑Fi ; autorise Ma Voix Mobile dans le pare-feu Windows si Windows le demande.',
  ] };
  const GUIDES = {
    usb: { label: '🔌 Par câble USB', steps: [
      ...DEV,
      { icon: '🐞', title: 'Activer le débogage USB', items: [
        'Dans « Paramètres », ouvre « Options pour les développeurs » (tout en bas).',
        'Active « Débogage USB » et confirme.',
      ], devSettings: true },
      { icon: '🔌', title: 'Brancher et autoriser', items: [
        'Branche le téléphone au PC avec le câble.',
        'Sur le téléphone, une fenêtre « Autoriser le débogage USB ? » apparaît.',
        'Coche « Toujours autoriser depuis cet ordinateur » puis touche « Autoriser ».',
      ], check: true },
      { icon: '📶', title: 'Ensuite, sans câble (facultatif)', items: [
        'Le téléphone et le PC doivent être sur le même Wi‑Fi.',
        'Câble branché, touche « Passer en Wi‑Fi » sur la page du téléphone dans Ma Voix Mobile.',
        'Tu peux alors débrancher le câble : Ma Voix Mobile se reconnecte tout seul en Wi‑Fi les fois suivantes.',
      ] },
      TROUBLE,
    ] },
    wifi: { label: '📶 En Wi‑Fi avec un code', steps: [
      ...DEV,
      { icon: '📶', title: 'Même réseau Wi‑Fi', items: [
        'Le téléphone et le PC doivent être sur le même Wi‑Fi (la même box).',
      ] },
      { icon: '📡', title: 'Activer le débogage sans fil', items: [
        'Dans « Options pour les développeurs », active « Débogage sans fil ».',
        'Touche « Débogage sans fil » pour ouvrir son écran.',
      ], devSettings: true },
      { icon: '🔢', title: 'Associer avec le code à 6 chiffres', items: [
        'Touche « Associer l\'appareil avec un code d\'association ».',
        'Dans Ma Voix Mobile, onglet « Wi‑Fi », recopie l\'adresse (IP:port) et le code à 6 chiffres affichés, puis « Associer ».',
        'Ensuite, recopie l\'adresse principale du « Débogage sans fil » dans « Se connecter ».',
      ], check: true },
      TROUBLE,
    ] },
    qr: { label: '▦ En Wi‑Fi avec un QR code', steps: [
      ...DEV,
      { icon: '📡', title: 'Activer le débogage sans fil', items: [
        'Le téléphone et le PC doivent être sur le même Wi‑Fi.',
        'Dans « Options pour les développeurs », active « Débogage sans fil » puis touche-le pour l\'ouvrir.',
      ], devSettings: true },
      { icon: '▦', title: 'Scanner le QR code', items: [
        'Touche « Associer l\'appareil avec un code QR ».',
        'Dans Ma Voix Mobile, onglet « QR code » : vise le QR code affiché sur le PC avec le téléphone.',
        'Le téléphone apparaît tout seul dans la liste à gauche.',
      ], check: true },
      TROUBLE,
    ] },
    nearby: { label: '📱 Avec Ma Voix Compagnon', steps: [
      { icon: '⬇️', title: 'Installer Ma Voix Compagnon', items: [
        'Dans « Ajouter un téléphone », ouvre « Ma Voix Compagnon n\'est pas encore sur le téléphone ? ».',
        'Scanne le QR code avec l\'appareil photo du téléphone, télécharge et installe l\'app.',
        'Android demande d\'autoriser l\'installation depuis le navigateur : c\'est normal.',
      ] },
      { icon: '✅', title: 'Donner les autorisations', items: [
        'Ouvre Ma Voix Compagnon et accepte chaque demande : SMS, appels, contacts, photos.',
        'Active « Accès aux notifications » pour Ma Voix Compagnon quand il te le propose.',
      ] },
      { icon: '📡', title: 'Relier', items: [
        'Le téléphone et le PC sur le même Wi‑Fi.',
        'Dans Ma Voix Mobile, « Ajouter un téléphone » : touche ton téléphone dans la liste, puis vérifie que le code est le même sur les deux écrans.',
      ] },
      TROUBLE,
    ] },
  };

  // Guide « Avec Ma Voix Compagnon » (Autour de moi / Bluetooth) : caché tant que ces modes sont désactivés.
  const MODES = window.MOBIL_MODES || {};
  if (!MODES.lan && !MODES.bluetooth) {
    delete GUIDES.nearby;
    document.querySelectorAll('[data-ph="nearby"], [data-help="nearby"]').forEach(b => { b.hidden = true; });
  }
  // Guides Wi‑Fi avec code et QR code : cachés tant que l'association sans fil est désactivée.
  if (!MODES.wifiPair) {
    for (const k of ['wifi', 'qr']) {
      delete GUIDES[k];
      document.querySelectorAll(`[data-ph="${k}"], [data-help="${k}"]`).forEach(b => { b.hidden = true; });
    }
  }

  const dlg = $('#pair-help');
  let guide = null, step = 0, poll = 0;

  function stopPoll() { clearInterval(poll); poll = 0; }

  async function checkDevice() {
    const box = $('#ph-check');
    const r = await window.mobil.listDevices();
    if (!r.ok) { box.textContent = ''; return; }
    const list = r.data || [];
    const ok = list.find(d => d.state === 'device');
    const unauth = list.find(d => d.state === 'unauthorized');
    box.className = 'ph-check ' + (ok ? 'ok' : unauth ? 'warn' : '');
    box.textContent = ok ? `✅ Téléphone relié : ${ok.model || ok.serial}`
      : unauth ? '⚠️ Téléphone vu mais pas autorisé : touche « Autoriser » sur le téléphone.'
      : '⏳ Aucun téléphone relié pour l\'instant…';
  }

  function render() {
    stopPoll();
    const home = !guide;
    $('#ph-home').hidden = !home;
    $('#ph-step').hidden = home;
    $('#ph-prev').hidden = home;
    $('#ph-next').hidden = home;
    if (home) { $('#ph-title').textContent = 'Aide à l\'appairage : comment relier ton téléphone ?'; return; }
    const s = guide.steps[step];
    $('#ph-title').textContent = `${guide.label} · étape ${step + 1} sur ${guide.steps.length}`;
    $('#ph-icon').textContent = s.icon;
    $('#ph-step-title').textContent = s.title;
    $('#ph-items').replaceChildren(...s.items.map(t => Object.assign(document.createElement('li'), { textContent: t })));
    $('#ph-dev').hidden = !s.devSettings;
    $('#ph-check').hidden = !s.check;
    if (s.check) { $('#ph-check').textContent = ''; checkDevice(); poll = setInterval(checkDevice, 2500); }
    $('#ph-prev').textContent = step === 0 ? '◀ Choisir une autre méthode' : '◀ Précédent';
    $('#ph-prev').setAttribute('aria-label', step === 0 ? 'Choisir une autre méthode' : 'Étape précédente');
    const last = step === guide.steps.length - 1;
    $('#ph-next').textContent = last ? '✓ Terminé' : 'Suivant ▶';
    $('#ph-next').setAttribute('aria-label', last ? 'Fermer l\'aide' : 'Étape suivante');
    $('#ph-next').focus();
  }

  function open(which) {
    // Une seule méthode proposée : on ouvre directement son guide.
    const only = Object.keys(GUIDES).length === 1 ? Object.values(GUIDES)[0] : null;
    guide = which && GUIDES[which] ? GUIDES[which] : only;
    step = 0;
    if (!dlg.open) dlg.showModal();
    render();
  }

  document.querySelectorAll('[data-ph]').forEach(b => b.addEventListener('click', () => { guide = GUIDES[b.dataset.ph]; step = 0; render(); }));
  $('#ph-prev').addEventListener('click', () => { if (step === 0) guide = null; else step--; render(); });
  $('#ph-next').addEventListener('click', () => {
    if (step < guide.steps.length - 1) { step++; render(); } else dlg.close();
  });
  $('#ph-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', stopPoll);
  dlg.addEventListener('keydown', e => {
    if (!guide) return;
    if (e.key === 'ArrowRight') $('#ph-next').click();
    if (e.key === 'ArrowLeft') $('#ph-prev').click();
  });
  $('#ph-dev').addEventListener('click', async () => {
    const r = await window.mobil.openDevSettings();
    $('#ph-dev-msg').textContent = r.ok ? '✅ Les options pour les développeurs sont ouvertes sur le téléphone.'
      : `Impossible : ${r.error}`;
  });

  // Boutons « ❓ Aide » : en haut de « Ajouter un téléphone », sur l'écran d'accueil et près des messages d'erreur.
  document.querySelectorAll('[data-help]').forEach(b => b.addEventListener('click', () => open(b.dataset.help || null)));
  window.mobilPairHelp = { open };
})();
