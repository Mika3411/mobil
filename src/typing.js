// Taper un texte dans le champ actif du téléphone, sur le bon écran (« input -d N »).
// « input text » ne sait taper que l'ASCII : les accents et emojis passent par le presse-papiers du
// téléphone (Mobil Compagnon) puis la touche Coller ; sans compagnon, les accents sont retirés.

/** Découpe le texte : morceaux ASCII, retours à la ligne, et morceaux à coller (accents, emojis…). */
function splitText(text) {
  const out = [];
  const push = (type, value = '') => {
    const last = out[out.length - 1];
    if (last && last.type === type && type !== 'enter') last.value += value;
    else out.push({ type, value });
  };
  for (const ch of String(text).replace(/\r\n?/g, '\n')) {
    if (ch === '\n') push('enter');
    else if (/^[\x20-\x7e]$/.test(ch)) push('ascii', ch);
    else if (ch === '\t') push('ascii', ' ');
    else push('unicode', ch);
  }
  return out;
}

/** Argument pour « input text » : espaces en %s, puis entre apostrophes pour le shell du téléphone. */
function inputTextArg(s) {
  const v = String(s).replace(/%/g, '\\%').replace(/ /g, '%s');
  return "'" + v.replace(/'/g, "'\\''") + "'";
}

/** Sans le compagnon : « é » -> « e », « œ » -> « oe »… ; ce qui reste hors ASCII est retiré. */
function asciiFallback(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/g, 'oe').replace(/Œ/g, 'OE').replace(/æ/g, 'ae').replace(/Æ/g, 'AE').replace(/ß/g, 'ss')
    .replace(/[’‘]/g, "'").replace(/[“”«»]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\x20-\x7e]/g, '');
}

/**
 * Tape « text » sur l'écran « displayId » du téléphone « serial ».
 * run(args) lance une commande adb ; setClipboard(text) met le texte dans le presse-papiers du téléphone
 * (ou rejette si le compagnon n'est pas disponible). Renvoie { degraded } si des accents ont dû être retirés.
 */
async function typeText(run, serial, displayId, text, setClipboard) {
  const d = Number.isInteger(displayId) && displayId > 0 ? `-d ${displayId} ` : '';
  let degraded = false;
  for (const seg of splitText(text)) {
    if (seg.type === 'enter') {
      await run(['shell', `input ${d}keyevent KEYCODE_ENTER`], { serial });
    } else if (seg.type === 'ascii') {
      for (let i = 0; i < seg.value.length; i += 200) {
        await run(['shell', `input ${d}text ${inputTextArg(seg.value.slice(i, i + 200))}`], { serial });
      }
    } else {
      let pasted = false;
      if (setClipboard) {
        try {
          await setClipboard(seg.value);
          await run(['shell', `input ${d}keyevent KEYCODE_PASTE`], { serial });
          pasted = true;
        } catch { /* pas de compagnon : repli sans accents */ }
      }
      if (!pasted) {
        degraded = true;
        const plain = asciiFallback(seg.value);
        if (plain) await run(['shell', `input ${d}text ${inputTextArg(plain)}`], { serial });
      }
    }
  }
  return { degraded };
}

module.exports = { splitText, inputTextArg, asciiFallback, typeText };
