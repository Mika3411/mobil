// Écran du téléphone sans débogage : images reçues de Ma Voix Compagnon, toucher et écriture renvoyés par lui.
(() => {
  const api = window.mobilEcran;
  const $ = s => document.querySelector(s);
  const img = $('#screen');
  const stage = $('#stage');
  const overlay = $('#overlay');
  let frameW = 0, frameH = 0, lastFrameAt = 0, starting = false;

  const msg = (text, err) => {
    const m = $('#msg');
    m.textContent = text || '';
    m.className = `msg${text ? (err ? ' err' : ' ok') : ''}`;
  };
  const showOverlay = (text, retry) => {
    $('#overlay-msg').textContent = text;
    $('#retry').hidden = !retry;
    overlay.hidden = false;
  };

  async function cmd(name, params) {
    const r = await api.cmd(name, params);
    if (!r.ok) throw new Error(r.error || 'Erreur');
    return r.data;
  }
  const act = (name, params) => cmd(name, params).then(() => msg('')).catch(e => msg(e.message, true));

  // L'image remplit la zone sans déformer : sa boîte est exactement l'écran, pour des clics justes.
  function fit() {
    if (!frameW || !frameH) return;
    const r = stage.getBoundingClientRect();
    const k = Math.min(r.width / frameW, r.height / frameH);
    img.style.width = `${Math.floor(frameW * k)}px`;
    img.style.height = `${Math.floor(frameH * k)}px`;
  }
  window.addEventListener('resize', fit);

  api.onFrame(f => {
    if (!f || !f.jpeg) return;
    lastFrameAt = Date.now();
    if (f.w !== frameW || f.h !== frameH) { frameW = f.w; frameH = f.h; fit(); }
    img.src = `data:image/jpeg;base64,${f.jpeg}`;
    img.hidden = false;
    overlay.hidden = true;
  });

  function explain(st) {
    if (!st) return;
    if (st.capturing) {
      if (!st.access) msg("Affichage seulement : la commande au toucher n'est pas encore activée (réglage unique par câble).", true);
      return;
    }
    showOverlay(st.error || "L'écran du téléphone n'est plus partagé.", true);
  }
  api.onState(explain);
  api.onLost(() => showOverlay('Liaison avec le téléphone perdue. Elle revient toute seule dès que le téléphone est sur le Wi‑Fi.', true));

  async function start() {
    if (starting) return;
    starting = true;
    showOverlay("Ouverture de l'écran du téléphone…", false);
    try {
      const big = window.mobilUi ? window.mobilUi.big : true;
      explain(await cmd('screen.start', { maxSize: big ? 1280 : 1080, fps: 8, quality: 55 }));
    } catch (e) {
      showOverlay(e.message, true);
    } finally {
      starting = false;
    }
  }
  $('#retry').addEventListener('click', start);

  // ---------- toucher ----------
  const rel = e => {
    const r = img.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  let down = null;
  img.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    img.setPointerCapture(e.pointerId);
    down = { ...rel(e), t: Date.now() };
  });
  img.addEventListener('pointerup', e => {
    if (!down) return;
    const up = rel(e);
    const d = down; down = null;
    const dt = Date.now() - d.t;
    const moved = Math.hypot(up.x - d.x, up.y - d.y) > 0.02;
    if (!moved) act(dt >= 600 ? 'screen.long' : 'screen.tap', { x: d.x, y: d.y });
    else act('screen.swipe', { x1: d.x, y1: d.y, x2: up.x, y2: up.y, ms: Math.min(1500, Math.max(120, dt)) });
  });
  img.addEventListener('pointercancel', () => { down = null; });
  img.addEventListener('contextmenu', e => { e.preventDefault(); act('screen.key', { key: 'back' }); });

  // Molette : faire défiler sous la souris.
  let wheelAt = 0;
  img.addEventListener('wheel', e => {
    e.preventDefault();
    if (Date.now() - wheelAt < 350) return;
    wheelAt = Date.now();
    const p = rel(e);
    const dy = e.deltaY > 0 ? -0.3 : 0.3;
    act('screen.swipe', { x1: p.x, y1: p.y, x2: p.x, y2: Math.min(0.95, Math.max(0.05, p.y + dy)), ms: 250 });
  }, { passive: false });

  // ---------- boutons ----------
  document.querySelectorAll('[data-key]').forEach(b => b.addEventListener('click', () => act('screen.key', { key: b.dataset.key })));
  $('#up').addEventListener('click', () => act('screen.swipe', { x1: 0.5, y1: 0.3, x2: 0.5, y2: 0.75, ms: 300 }));
  $('#down').addEventListener('click', () => act('screen.swipe', { x1: 0.5, y1: 0.75, x2: 0.5, y2: 0.3, ms: 300 }));
  $('#wake').addEventListener('click', async () => {
    await act('screen.wake', {});
    // Le partage a pu s'arrêter quand l'écran s'est éteint : on le relance (sans fenêtre d'accord après le réglage).
    setTimeout(() => { if (Date.now() - lastFrameAt > 1500) start(); }, 1200);
  });
  $('#close').addEventListener('click', () => api.close());

  // ---------- écriture ----------
  const text = $('#text');
  $('#send').addEventListener('click', async () => {
    const t = text.value;
    if (!t) { msg('Écris d\'abord le texte dans la zone.', true); return; }
    try { await cmd('screen.text', { text: t }); text.value = ''; msg('Texte écrit sur le téléphone.'); }
    catch (e) { msg(e.message, true); }
  });
  $('#erase').addEventListener('click', () => act('screen.erase', {}));
  $('#enter').addEventListener('click', () => act('screen.enter', {}));

  // Frappe directe (clavier, Ma Voix Clavier) quand la zone de texte n'a pas le curseur.
  let typed = '', typeTimer = 0;
  const flush = () => { const t = typed; typed = ''; if (t) act('screen.text', { text: t }); };
  document.addEventListener('keydown', e => {
    if (document.activeElement === text || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Backspace') { e.preventDefault(); flush(); act('screen.erase', {}); return; }
    if (e.key === 'Enter') { e.preventDefault(); flush(); act('screen.enter', {}); return; }
    if (e.key === 'Escape') { e.preventDefault(); flush(); act('screen.key', { key: 'back' }); return; }
    if (e.key.length >= 1 && [...e.key].length === 1) {
      e.preventDefault();
      typed += e.key;
      clearTimeout(typeTimer);
      typeTimer = setTimeout(flush, 150);
    }
  });

  // Plus d'image depuis longtemps et rien à l'écran : proposer de rallumer.
  setInterval(() => {
    if (!img.hidden && overlay.hidden && lastFrameAt && Date.now() - lastFrameAt > 120000) {
      msg("L'écran du téléphone s'est peut-être éteint : « Allumer » pour le rallumer.");
    }
  }, 10000);

  start();
})();
