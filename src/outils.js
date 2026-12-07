// Outils embarqués (scrcpy, adb, APK du compagnon) mis à l'abri.
// L'exe portable de Windows se décompresse dans un dossier temporaire : un second lancement qui se
// ferme aussitôt, ou le nettoyage automatique de Windows, peut y effacer les fichiers qui ne sont pas
// ouverts (scrcpy, companion.apk) pendant que l'app tourne. On en garde donc une copie dans le dossier
// de l'utilisateur, une fois par version, et l'app s'en sert en priorité.
const fs = require('fs');
const path = require('path');

/** Copie (si besoin) chaque élément de `items` depuis `from` vers `to`. Renvoie `to`, ou null si rien n'est utilisable. */
function secureTools(from, to, items) {
  let ok = true;
  for (const item of items) {
    const dst = path.join(to, item);
    if (fs.existsSync(dst)) continue;
    const src = path.join(from, item);
    if (!fs.existsSync(src)) { ok = false; continue; }
    try {
      const tmp = `${dst}.copie-${process.pid}`;
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, tmp, { recursive: true });
      fs.renameSync(tmp, dst); // apparaît d'un coup : jamais un dossier à moitié copié
    } catch {
      ok = false;
    }
  }
  return ok || items.some(i => fs.existsSync(path.join(to, i))) ? to : null;
}

/** Supprime les copies des anciennes versions (garde `keep`). */
function cleanOldTools(root, keep) {
  try {
    for (const name of fs.readdirSync(root)) {
      if (name !== keep) fs.rmSync(path.join(root, name), { recursive: true, force: true });
    }
  } catch { /* dossier absent : rien à faire */ }
}

module.exports = { secureTools, cleanOldTools };
