// Grande bannière d'appel : titre, appli, gros bouton « Couper la sonnerie » et actions de l'appel.
const $ = s => document.querySelector(s);

window.mobilRing.onInfo(info => {
  $('#ring-title').textContent = info.title || 'Appel';
  $('#ring-sub').textContent = info.sub || '';
  $('#ring-bell').textContent = info.video ? '📹' : '📞';
  $('#ring-bell').classList.toggle('shake', !!info.sounding);
  const img = $('#ring-icon');
  img.hidden = !info.icon;
  $('#ring-bell').hidden = !!info.icon;
  if (info.icon) img.src = `data:image/png;base64,${info.icon}`;
  const acts = $('#ring-acts');
  acts.replaceChildren();
  const add = (label, action, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener('click', () => window.mobilRing.action(action));
    acts.append(b);
  };
  add(info.sounding ? '🔕 Couper la sonnerie' : '✕ Fermer', 'mute', 'mute');
  for (const a of info.actions || []) add(a.label, a.id, a.kind);
  add('Ouvrir Ma Voix Mobile', 'open');
  document.title = info.title || 'Appel';
});
