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
window.mobilUi.onChange(big => window.mobilBar.size(big ? 92 : 64, big ? 12 * 72 + 16 : 12 * 52 + 16));
