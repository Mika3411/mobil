// Fenêtre « Écrire au téléphone » : une vraie zone de texte Windows/Mac, où tout clavier (voix, clavier visuel)
// peut écrire ; « Envoyer » colle le texte dans le champ actif du téléphone.
const $ = s => document.querySelector(s);
const text = $('#text');
let msgTimer;

function say(t, cls = '') {
  const m = $('#msg');
  m.textContent = t;
  m.className = 'msg ' + cls;
  clearTimeout(msgTimer);
  if (t) msgTimer = setTimeout(() => { m.textContent = ''; }, 5000);
}

// Abréviations de Ma Voix (« bjr » → « bonjour » à l'espace), si Ma Voix Mobile est relié à Ma Voix.
let abbr = null;
const setAbbr = d => { abbr = d ? MobilAbreviations.activeDictionary(d) : null; };
window.mobilWriter.abbr().then(setAbbr);
window.mobilWriter.onAbbr(setAbbr);
MobilAbreviations.attach(text, () => abbr);

async function send() {
  if (abbr) text.value = MobilAbreviations.expandFinal(text.value, abbr);
  const t = text.value;
  if (!t) { say('Écris d\'abord quelque chose', 'err'); text.focus(); return; }
  $('#send').disabled = true;
  const r = await window.mobilWriter.send(t);
  $('#send').disabled = false;
  if (!r.ok) { say(r.error, 'err'); return; }
  text.value = '';
  say(r.degraded ? '✓ Envoyé, mais sans les accents (mets à jour Ma Voix Compagnon pour les garder)' : '✓ Envoyé au téléphone', 'ok');
  text.focus();
}

async function key(name) {
  const r = await window.mobilWriter.key(name);
  if (!r.ok) say(r.error, 'err');
  text.focus();
}

$('#send').addEventListener('click', send);
$('#enter').addEventListener('click', () => key('enter'));
$('#del').addEventListener('click', () => key('del'));
$('#clear').addEventListener('click', () => { text.value = ''; text.focus(); });
$('#close').addEventListener('click', () => window.close());
// Ctrl+Entrée envoie (Entrée seule va à la ligne dans le texte).
text.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
window.addEventListener('focus', () => text.focus());
