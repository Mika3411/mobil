// Fenêtre « Écran du téléphone » sans débogage : images envoyées par Ma Voix Compagnon,
// clics transformés en touchers par son service d'accessibilité.
(function () {
  const $ = s => document.querySelector(s);
  const canvas = $('#screen');
  const ctx = canvas.getContext('2d');
  const status = $('#status');
  const retry = $('#retry');
  const msg = $('#msg');
  const G = window.ecranGeste;
  let imgW = 0, imgH = 0, lastAt = 0, drawing = false, pending = null;

  function say(text, kind) { msg.textContent = text || ''; msg.className = 'msg' + (kind ? ' ' + kind : ''); }
  function setStatus(text, showRetry) { status.textContent = text || ''; retry.classList.toggle('hidden', !showRetry); }

  async function cmd(name, params) {
    const r = await window.ecran.cmd(name, params);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  }

  async function start() {
    setStatus("Connexion à l'écran du téléphone…", false);
    try {
      const size = Math.round(Math.max(window.screen.height, window.screen.width) * (window.devicePixelRatio || 1));
      await cmd('ecran.demarrer', { maxSize: Math.min(1600, Math.max(720, size)), fps: 8, quality: 60 });
      setStatus(imgW ? '' : "En attente de l'image…", false);
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  // Une seule image décodée à la fois ; on garde la plus récente si elles arrivent plus vite.
  async function draw(data) {
    if (drawing) { pending = data; return; }
    drawing = true;
    try {
      const bin = atob(data.jpeg);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) { canvas.width = bmp.width; canvas.height = bmp.height; }
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      imgW = canvas.width; imgH = canvas.height; lastAt = Date.now();
      if (status.textContent) setStatus('', false);
    } catch { /* image abîmée : la suivante arrive */ }
    drawing = false;
    if (pending) { const p = pending; pending = null; draw(p); }
  }

  window.ecran.onEvent((event, data) => {
    if (event === 'ecran.image' && data && data.jpeg) draw(data);
    else if (event === 'ecran.fin') setStatus("L'affichage s'est arrêté sur le téléphone (écran verrouillé ?).", true);
  });

  // Signe de vie pour le téléphone : sans lui pendant 15 s (fenêtre fermée), la capture s'arrête toute seule.
  setInterval(() => { cmd('ecran.etat').catch(() => {}); }, 5000);

  // Plus d'image depuis longtemps : on le dit (téléphone éteint, Wi‑Fi coupé…).
  setInterval(() => {
    if (imgW && Date.now() - lastAt > 15000 && !status.textContent) setStatus("Plus d'image du téléphone. Est-il allumé et sur le Wi‑Fi ?", true);
  }, 3000);

  async function act(name, params, done) {
    try { await cmd(name, params); if (done) say(done, 'ok'); }
    catch (err) { say(err.message, 'err'); }
  }

  // ---- souris sur l'image ----
  let down = null;
  canvas.addEventListener('contextmenu', e => { e.preventDefault(); act('ecran.bouton', { nom: 'back' }); });
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const p = G.toPhone(e.clientX, e.clientY, canvas.getBoundingClientRect(), imgW, imgH);
    if (!p) return;
    down = { p, x: e.clientX, y: e.clientY, t: performance.now() };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', e => {
    if (!down || e.button !== 0) return;
    const start = down; down = null;
    const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y);
    const g = G.gesture(start, e, performance.now() - start.t, moved);
    if (g.kind === 'tap') { act('ecran.toucher', { x: start.p.x, y: start.p.y, long: g.long }); return; }
    const box = canvas.getBoundingClientRect();
    const end = G.toPhone(Math.min(Math.max(e.clientX, box.left), box.right - 1), Math.min(Math.max(e.clientY, box.top), box.bottom - 1), box, imgW, imgH) || start.p;
    act('ecran.glisser', { x1: start.p.x, y1: start.p.y, x2: end.x, y2: end.y, ms: g.ms });
  });
  let wheelAt = 0;
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    if (Date.now() - wheelAt < 350) return;
    wheelAt = Date.now();
    act('ecran.glisser', G.scrollSwipe(e.deltaY > 0 ? 'down' : 'up'));
  }, { passive: false });

  // ---- boutons ----
  $('#back').onclick = () => act('ecran.bouton', { nom: 'back' });
  $('#home').onclick = () => act('ecran.bouton', { nom: 'home' });
  $('#recents').onclick = () => act('ecran.bouton', { nom: 'recents' });
  $('#notifs').onclick = () => act('ecran.bouton', { nom: 'notifications' });
  $('#up').onclick = () => act('ecran.glisser', G.scrollSwipe('up'));
  $('#down').onclick = () => act('ecran.glisser', G.scrollSwipe('down'));
  $('#close').onclick = () => window.close();
  retry.onclick = start;

  const text = $('#text');
  $('#send').onclick = async () => {
    const t = text.value;
    if (!t) { say('Écris d\'abord le texte dans la zone.', 'err'); return; }
    try { await cmd('ecran.texte', { texte: t }); text.value = ''; say('Écrit sur le téléphone ✓', 'ok'); }
    catch (err) { say(err.message, 'err'); }
  };
  $('#enter').onclick = () => act('ecran.entree', {});
  $('#erase').onclick = () => act('ecran.effacer', {});

  start();
})();
