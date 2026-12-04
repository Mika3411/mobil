// Listes sans barre de défilement : deux gros boutons ▲ ▼ font défiler d'une page.
// La molette de la souris et le clavier continuent de fonctionner.
(() => {
  const pagers = [];

  function update(p) {
    const { list, wrap, up, down } = p;
    if (!list.isConnected || list.offsetParent === null) return;
    const overflow = list.scrollHeight > list.clientHeight + 2;
    if (wrap.classList.contains('paged') !== overflow) {
      wrap.classList.toggle('paged', overflow);
      // Afficher les boutons rétrécit la liste : on vérifie une seconde fois.
      if (!overflow) return;
    }
    up.disabled = list.scrollTop <= 1;
    down.disabled = list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
  }

  function page(p, dir) {
    const step = Math.max(60, Math.round(p.list.clientHeight * 0.85));
    p.list.scrollBy({ top: dir * step, behavior: 'smooth' });
  }

  /** Met un conteneur sous pagination ; `label` sert aux noms dits à la voix (« Page suivante des fichiers »). */
  function attach(list, label) {
    if (!list || list.dataset.paged) return;
    list.dataset.paged = '1';
    const wrap = document.createElement('div');
    wrap.className = 'pager';
    list.replaceWith(wrap);
    list.classList.add('pager-list');
    const btns = document.createElement('div');
    btns.className = 'pager-btns';
    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'pager-btn';
    up.textContent = '▲';
    up.setAttribute('aria-label', `Page précédente ${label}`);
    up.title = 'Page précédente';
    const down = up.cloneNode();
    down.textContent = '▼';
    down.setAttribute('aria-label', `Page suivante ${label}`);
    down.title = 'Page suivante';
    btns.append(up, down);
    wrap.append(list, btns);

    const p = { list, wrap, up, down };
    pagers.push(p);
    up.addEventListener('click', () => page(p, -1));
    down.addEventListener('click', () => page(p, 1));
    list.addEventListener('scroll', () => update(p), { passive: true });
    list.addEventListener('wheel', e => { e.preventDefault(); list.scrollBy({ top: e.deltaY }); }, { passive: false });
    // Contenu remplacé : on remesure tout de suite, puis une fois la mise en page terminée.
    new MutationObserver(() => { requestAnimationFrame(() => update(p)); setTimeout(() => update(p), 200); })
      .observe(list, { childList: true, subtree: true, characterData: true });
    new ResizeObserver(() => update(p)).observe(list);
    update(p);
    return p;
  }

  const refreshAll = () => pagers.forEach(update);
  window.addEventListener('resize', refreshAll);
  // Un onglet ou une fenêtre qui s'affiche : les tailles changent sans redimensionnement.
  new MutationObserver(() => { requestAnimationFrame(refreshAll); setTimeout(refreshAll, 200); })
    .observe(document.body, { attributes: true, attributeFilter: ['hidden', 'open'], subtree: true });

  window.mobilPager = { attach, refreshAll };
})();
