// Taille des boutons (grands par défaut), partagée entre la fenêtre principale et la barre de boutons.
// Chargé dans <head> : la classe est posée avant le premier affichage.
(() => {
  const KEY = 'mobil.bigUi';
  const read = () => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };
  let big = read();
  const listeners = [];
  const apply = () => {
    document.documentElement.classList.toggle('big', big);
    for (const f of listeners) f(big);
  };
  apply();
  window.addEventListener('storage', e => { if (e.key === KEY) { big = read(); apply(); } });
  window.mobilUi = {
    get big() { return big; },
    setBig(v) {
      big = !!v;
      try { localStorage.setItem(KEY, big ? '1' : '0'); } catch { /* stockage indisponible */ }
      apply();
    },
    onChange(f) { listeners.push(f); f(big); },
  };
})();
