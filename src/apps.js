// Liste complète des applications lançables du téléphone (celles du tiroir d'applications).
// « scrcpy --list-apps » en oublie beaucoup : on part de la liste du lanceur Android, puis on ajoute
// les noms connus (Mobil Compagnon, ou à défaut scrcpy), sinon un nom tiré du paquet.

const PKG_RE = /^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/;

/** Sortie de « cmd package query-activities --brief … LAUNCHER » -> paquets, sans doublon, dans l'ordre. */
function parseLauncherActivities(out) {
  const seen = new Set();
  const pkgs = [];
  for (const line of String(out).split(/\r?\n/)) {
    const m = /^\s*([A-Za-z][\w.]*)\/[\w.$]+\s*$/.exec(line);
    if (!m || !PKG_RE.test(m[1]) || seen.has(m[1])) continue;
    seen.add(m[1]);
    pkgs.push(m[1]);
  }
  return pkgs;
}

/** « com.alibaba.aliexpresshd » -> « Aliexpresshd » : un nom lisible quand le vrai nom n'est pas connu. */
function nameFromPackage(pkg) {
  const parts = String(pkg).split('.').filter(p => !/^(com|org|net|fr|app|android|apps|google|samsung|sec|mobile|client|clients)$/i.test(p));
  const base = parts.length ? parts[parts.length - 1] : String(pkg).split('.').pop();
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** Assemble la liste : [{ label, pkg, system }], triée par nom (ordre français). */
function buildAppList(launcherPkgs, labels = {}, userPkgs = null) {
  return launcherPkgs.map(pkg => ({
    label: (labels[pkg] && String(labels[pkg]).trim()) || nameFromPackage(pkg),
    pkg,
    system: userPkgs ? !userPkgs.has(pkg) : false,
  })).sort((a, b) => a.label.localeCompare(b.label, 'fr', { sensitivity: 'base' }));
}

/** Pour chercher sans tenir compte des accents ni des majuscules. */
function fold(s) {
  return String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

module.exports = { parseLauncherActivities, nameFromPackage, buildAppList, fold };
