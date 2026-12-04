// Clic au survol : garder la souris sur un bouton lance un décompte, puis l'active sans cliquer.
// Le délai (0 = désactivé) est partagé entre la fenêtre principale et la barre de boutons.
(() => {
  const KEY = 'mobil.dwellMs';
  const DEFAULT = 1500;
  const TARGETS = 'button, [role=button], label.check, input[type=checkbox], input:not([type]), input[type=text], textarea';

  const read = () => {
    try { const v = localStorage.getItem(KEY); return v === null ? DEFAULT : Math.max(0, Number(v) || 0); }
    catch { return DEFAULT; }
  };
  let delay = read();

  const ring = document.createElement('div');
  ring.className = 'dwell';
  ring.hidden = true;
  ring.innerHTML = '<span class="dwell-bar"></span><span class="dwell-count"></span>';
  const bar = ring.querySelector('.dwell-bar');
  const count = ring.querySelector('.dwell-count');

  let target = null, start = 0, raf = 0, done = null;

  function stop() {
    cancelAnimationFrame(raf);
    target = null;
    ring.hidden = true;
  }

  function tick() {
    if (!target || !target.isConnected || target.disabled) { stop(); return; }
    const r = target.getBoundingClientRect();
    Object.assign(ring.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    const left = delay - (performance.now() - start);
    if (left <= 0) {
      const t = target;
      stop();
      done = t; // il faut quitter l'élément avant de pouvoir le réactiver
      if (/^(INPUT|TEXTAREA)$/.test(t.tagName) && t.type !== 'checkbox') t.focus();
      else t.click();
      return;
    }
    bar.style.width = (100 * (1 - left / delay)) + '%';
    count.textContent = (Math.ceil(left / 100) / 10).toLocaleString('fr-FR', { minimumFractionDigits: 1 });
    raf = requestAnimationFrame(tick);
  }

  // Seul un vrai mouvement de la souris arme le décompte : un bouton qui apparaît sous
  // un pointeur immobile (ouverture de la fenêtre, changement d'onglet) ne s'active pas tout seul.
  let lastX = null, lastY = null;
  document.addEventListener('pointermove', e => {
    if (!delay || e.pointerType === 'touch') return;
    const moved = lastX !== null && Math.abs(e.screenX - lastX) + Math.abs(e.screenY - lastY) >= 3;
    if (lastX === null || moved) { lastX = e.screenX; lastY = e.screenY; }
    if (!moved) return;
    const t = e.target.closest(TARGETS);
    if (t === target) return;
    if (t !== done) done = null;
    stop();
    if (!t || t === done || t.disabled || t.closest('[data-nodwell]')) return;
    if (!ring.isConnected) document.body.append(ring);
    target = t;
    start = performance.now();
    ring.hidden = false;
    tick();
  });
  document.addEventListener('pointerout', e => {
    if (target && !target.contains(e.relatedTarget)) stop();
    if (done && !done.contains(e.relatedTarget)) done = null;
  });
  document.addEventListener('pointerdown', stop, true);

  window.addEventListener('storage', e => { if (e.key === KEY) { delay = read(); stop(); emit(); } });

  const listeners = [];
  function emit() { for (const f of listeners) f(delay); }
  window.mobilDwell = {
    get delay() { return delay; },
    set(ms) {
      delay = Math.max(0, ms);
      try { localStorage.setItem(KEY, String(delay)); } catch { /* stockage indisponible */ }
      stop(); emit();
    },
    onChange(f) { listeners.push(f); f(delay); },
  };
})();
