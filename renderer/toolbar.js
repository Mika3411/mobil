// Barre de boutons collée à la fenêtre de l'écran du téléphone.
let ringing = false;
let msgTimer;

function showError(text) {
  const m = document.getElementById('msg');
  m.textContent = text;
  m.hidden = false;
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => { m.hidden = true; }, 4000);
}

document.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', async () => {
  let name = b.dataset.a;
  if (name === 'ring' && ringing) name = 'stopRing';
  const r = await window.mobilBar.action(name);
  if (!r.ok) { showError(r.error); return; }
  if (name === 'ring' || name === 'stopRing') {
    ringing = name === 'ring';
    b.classList.toggle('on', ringing);
    b.title = ringing ? 'Arrêter la sonnerie' : 'Faire sonner le téléphone';
  }
}));
