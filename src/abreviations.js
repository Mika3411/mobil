// Abréviations de Ma Voix (« bjr » → « bonjour »), développées quand on tape une espace ou une ponctuation,
// comme dans Ma Voix. Fichier sans dépendance : interface (balise <script>) et tests node.
(function (root) {
  'use strict';

  // Liste de base de Ma Voix (ma-voix-windows/src/features/dictionary/textFormatting.ts).
  const BUILT_IN = {
    c: "c'est", e: 'est', g: "j'ai", j: 'je', l: 'elle', ls: 'elles', bcp: 'beaucoup', bjr: 'bonjour',
    bsr: 'bonsoir', bne: 'bonne', bonnej: 'bonne journée', bnuit: 'bonne nuit', slt: 'salut', cc: 'coucou',
    cv: 'ça va', ca: 'ça', ts: 'tous', tt: 'tout', tte: 'toute', jtm: "je t'aime", jsuis: 'je suis',
    chui: 'je suis', tkt: "ne t'inquiète pas", mdr: 'mort de rire', ptdr: 'mort de rire', ya: 'il y a',
  };
  // Après ces mots, la forme au pluriel (si elle existe) est utilisée.
  const PLURAL_BEFORE = new Set(['les', 'des', 'mes', 'tes', 'ses', 'nos', 'vos', 'leurs', 'ces', 'plusieurs', 'quelques',
    'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'douze', 'quinze', 'vingt', 'cent', 'mille']);
  const DELIM = /[\s,;:.!?()[\]{}<>"«»“”|/\\*+=&#~]/;

  const normKey = v => String(v || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '');

  /** Dictionnaire actif : base de Ma Voix − désactivées + personnelles (avec pluriels). */
  function activeDictionary(stored) {
    const s = stored || {};
    const custom = s.custom || {}, disabled = new Set(s.disabled || []), plurals = s.plurals || {};
    const out = {};
    for (const [k, v] of Object.entries(BUILT_IN)) if (!disabled.has(k)) out[k] = { expansion: v };
    for (const [k, v] of Object.entries(custom)) out[k] = { expansion: v };
    for (const [k, v] of Object.entries(plurals)) if (out[k] && (custom[k] || (k in BUILT_IN && !disabled.has(k)))) out[k].plural = v;
    return out;
  }

  const initialCase = (src, rep) => (src[0] && src[0] !== src[0].toLowerCase() ? rep.charAt(0).toUpperCase() + rep.slice(1) : rep);

  /**
   * Le caractère juste avant `caret` vient d'être tapé : si c'est une espace ou une ponctuation,
   * développe le mot qui le précède. Renvoie { value, caret } ou null si rien ne change.
   */
  function expandAtCaret(value, caret, dict) {
    if (!dict || caret < 2 || !DELIM.test(value[caret - 1] || '')) return null;
    const before = value.slice(0, caret - 1);
    const m = /([a-zA-ZÀ-ÿ]+)$/.exec(before);
    if (!m) return null;
    const start = before.length - m[1].length;
    if (start > 0 && !DELIM.test(before[start - 1])) return null; // milieu d'un mot (l'appel, aujourd'hui…)
    const entry = dict[normKey(m[1])];
    if (!entry) return null;
    let rep = entry.expansion;
    if (entry.plural) {
      const prev = /([\p{L}\d]+)[^\p{L}\d]*$/u.exec(before.slice(0, start));
      const p = prev ? normKey(prev[1]) : '';
      if (PLURAL_BEFORE.has(p) || /^\d+$/.test(p) && p !== '1') rep = entry.plural;
    }
    rep = initialCase(m[1], rep);
    if (rep === m[1]) return null;
    const out = before.slice(0, start) + rep + value.slice(caret - 1);
    return { value: out, caret: caret - m[1].length + rep.length };
  }

  /** Au moment d'envoyer : développe aussi le dernier mot (pas encore suivi d'une espace). */
  function expandFinal(value, dict) {
    const v = String(value || '');
    if (!dict || !/[a-zA-ZÀ-ÿ]$/.test(v)) return v;
    const r = expandAtCaret(v + ' ', v.length + 1, dict);
    return r ? r.value.slice(0, -1) : v;
  }

  /**
   * Branche le développement sur une zone de texte (textarea / input).
   * getDict() renvoie le dictionnaire actif (activeDictionary) ou null.
   */
  function attach(field, getDict) {
    field.addEventListener('input', e => {
      if (e.isComposing || (e.inputType && !/^insert(Text|FromPaste|ReplacementText)?$/.test(e.inputType))) return;
      if (e.inputType === 'insertFromPaste') return;
      const caret = field.selectionStart;
      if (caret !== field.selectionEnd) return;
      const r = expandAtCaret(field.value, caret, getDict());
      if (!r) return;
      field.value = r.value;
      field.setSelectionRange(r.caret, r.caret);
    });
  }

  const api = { BUILT_IN, activeDictionary, expandAtCaret, expandFinal, attach, normKey };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MobilAbreviations = api;
})(typeof window !== 'undefined' ? window : globalThis);
