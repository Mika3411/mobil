// Autorisations données une seule fois par le câble (débogage), pour que l'écran du téléphone
// s'affiche et se commande ensuite sans débogage, par la liaison Wi‑Fi de Ma Voix Compagnon :
//  - capture de l'écran sans question à chaque fois (opération PROJECT_MEDIA) ;
//  - démarrage de la capture depuis l'arrière-plan (SYSTEM_ALERT_WINDOW) ;
//  - service d'accessibilité de Ma Voix Compagnon (touchers, Retour/Accueil, écriture),
//    ajouté à ceux déjà actifs (Menu Assistant de Samsung, etc.) sans les retirer ;
//  - plus d'expiration des autorisations de débogage au bout de 7 jours.
// Les écrans protégés (banques, mots de passe) restent noirs : Android ne les capture pas.

const PKG = 'app.mobil.companion';
const SERVICE = `${PKG}/${PKG}.EcranAccessibilite`;

/** Liste « a/b:c/d » des services d'accessibilité, avec le nôtre ajouté une seule fois. */
function withService(current, service = SERVICE) {
  const list = String(current || '').trim();
  const items = list && list !== 'null' ? list.split(':').map(s => s.trim()).filter(Boolean) : [];
  const short = service.replace(`${PKG}/${PKG}.`, `${PKG}/.`);
  if (items.some(s => s === service || s === short)) return items.join(':');
  return [...items, service].join(':');
}

async function grantScreenAccess(adb, serial) {
  const sh = args => adb.run(['shell', ...args], { serial });
  await sh(['appops', 'set', PKG, 'PROJECT_MEDIA', 'allow']);
  await sh(['appops', 'set', PKG, 'SYSTEM_ALERT_WINDOW', 'allow']).catch(() => {});
  const current = (await sh(['settings', 'get', 'secure', 'enabled_accessibility_services'])).trim();
  const next = withService(current);
  if (next !== current) await sh(['settings', 'put', 'secure', 'enabled_accessibility_services', next]);
  await sh(['settings', 'put', 'secure', 'accessibility_enabled', '1']);
  // Android n'oublie plus ce PC au bout de 7 jours sans débogage (« Désactiver l'expiration des autorisations adb »).
  await sh(['settings', 'put', 'global', 'adb_allowed_connection_time', '0']).catch(() => {});
  return { services: next };
}

module.exports = { grantScreenAccess, withService, SERVICE };
