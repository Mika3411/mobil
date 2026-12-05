// Barre de boutons collée à la fenêtre de l'écran du téléphone.
let ringing = false;
let errTimer;
const tip = document.getElementById('tip');

// Bulle d'aide à droite de la barre (la fenêtre s'élargit le temps de l'afficher).
function showTip(el, text, isErr) {
  const r = el.getBoundingClientRect();
  tip.textContent = text;
  tip.classList.toggle('err', !!isErr);
  tip.style.top = Math.max(2, r.top + 4) + 'px';
  tip.hidden = false;
  window.mobilBar.hint(true);
}
function hideTip() {
  if (errTimer) return; // une erreur reste affichée quelques secondes
  tip.hidden = true;
  window.mobilBar.hint(false);
}

document.querySelectorAll('[data-tip]').forEach(el => {
  el.setAttribute('aria-label', el.dataset.name || el.dataset.tip);
  el.addEventListener('mouseenter', () => { if (!errTimer) showTip(el, el.dataset.tip); });
  el.addEventListener('mouseleave', hideTip);
});

function showError(el, text) {
  clearTimeout(errTimer);
  errTimer = null;
  showTip(el, text, true);
  errTimer = setTimeout(() => { errTimer = null; hideTip(); }, 4000);
}

document.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', async () => {
  let name = b.dataset.a;
  if (name === 'ring' && ringing) name = 'stopRing';
  const r = await window.mobilBar.action(name);
  if (!r.ok) { showError(b, r.error); return; }
  if (name === 'ring' || name === 'stopRing') {
    ringing = name === 'ring';
    b.classList.toggle('on', ringing);
    b.dataset.tip = ringing ? 'Arrêter la sonnerie' : 'Faire sonner le téléphone';
  }
}));

// Taille des boutons (Accessibilité) : la fenêtre de la barre suit la largeur choisie.
// Fenêtre d'une app seule (écran virtuel) : pas de veille, de rotation, de capture ni d'applis récentes ;
// « Accueil » revient au début de l'app.
if (window.mobilBar.serial.includes('#')) {
  for (const a of ['power', 'rotate', 'shot', 'recents']) { const b = document.querySelector(`[data-a="${a}"]`); if (b) b.remove(); }
  const home = document.querySelector('[data-a="home"]');
  if (home) { home.dataset.tip = "Revenir au début de l'app"; home.setAttribute('aria-label', home.dataset.tip); }
  const close = document.querySelector('[data-a="close"]');
  if (close) { close.dataset.tip = "Fermer l'app"; close.setAttribute('aria-label', close.dataset.tip); }
}
const nButtons = document.querySelectorAll('[data-a]').length;
window.mobilUi.onChange(big => window.mobilBar.size(big ? 92 : 64, nButtons * (big ? 72 : 52) + 16));
