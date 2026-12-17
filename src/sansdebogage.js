// « Écran sans débogage » : réglage fait une seule fois, quand le téléphone est relié par adb (câble ou Wi‑Fi).
// Ensuite, Ma Voix Compagnon affiche et commande l'écran par le Wi‑Fi, sans débogage.
//  - partage d'écran : accord d'Android donné une fois pour toutes (appops PROJECT_MEDIA) ;
//  - commande (toucher, glisser, écrire) : service d'accessibilité de Ma Voix Compagnon activé ;
//  - et Android n'oublie plus ce PC au bout de 7 jours (expiration des autorisations adb désactivée).
const PKG = 'app.mobil.companion';
const ACCESS = `${PKG}/${PKG}.ScreenAccess`;
const SHORT = `${PKG}/.ScreenAccess`;

/** Liste « a:b:c » des services d'accessibilité activés, avec le nôtre ajouté s'il manque. */
function withAccess(current) {
  const list = String(current || '').trim();
  const items = list && list !== 'null' ? list.split(':').filter(Boolean) : [];
  if (items.some(s => s === ACCESS || s === SHORT)) return null; // déjà activé
  return [...items, ACCESS].join(':');
}

/** Fait le réglage ; sans effet s'il est déjà fait. Ne touche à aucun autre service d'accessibilité. */
async function prepare(adb, serial) {
  const sh = (...args) => adb.run(['shell', ...args], { serial });
  const done = { projection: false, access: false, noExpiry: false };
  await sh('appops', 'set', PKG, 'PROJECT_MEDIA', 'allow').then(() => { done.projection = true; }).catch(() => {});
  try {
    const next = withAccess(await sh('settings', 'get', 'secure', 'enabled_accessibility_services'));
    if (next) {
      await sh('settings', 'put', 'secure', 'enabled_accessibility_services', `'${next}'`);
      await sh('settings', 'put', 'secure', 'accessibility_enabled', '1');
    }
    done.access = true;
  } catch { /* réglage refusé par ce téléphone */ }
  await sh('settings', 'put', 'global', 'adb_allowed_connection_time', '0').then(() => { done.noExpiry = true; }).catch(() => {});
  return done;
}

module.exports = { prepare, withAccess, ACCESS };
