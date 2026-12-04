// Copie de photos du téléphone vers le PC : noms de fichiers sûrs et sans écrasement.
const path = require('path');

/** Nom de fichier Windows valide, sans dossier ni caractère interdit. */
function safeName(name, fallback = 'photo.jpg') {
  let n = path.posix.basename(String(name || '')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  n = n.replace(/[. ]+$/, '');
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = fallback;
  return n.slice(0, 180);
}

/** « photo.jpg », puis « photo (2).jpg », « photo (3).jpg »… si le nom est déjà pris. */
function uniqueName(name, exists) {
  if (!exists(name)) return name;
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 10000; i++) {
    const n = `${base} (${i})${ext}`;
    if (!exists(n)) return n;
  }
  return `${base} (${Date.now()})${ext}`;
}

module.exports = { safeName, uniqueName };
