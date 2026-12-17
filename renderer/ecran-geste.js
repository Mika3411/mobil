// Calculs de la fenêtre « Écran du téléphone » (testés sans fenêtre, dans test/ecran-geste.test.js).
(function (root) {
  /** Position d'un clic dans l'image affichée « contain » → part de la largeur/hauteur (0..1), ou null hors image. */
  function toPhone(clientX, clientY, box, imgW, imgH) {
    if (!imgW || !imgH || !box.width || !box.height) return null;
    const scale = Math.min(box.width / imgW, box.height / imgH);
    const w = imgW * scale, h = imgH * scale;
    const left = box.left + (box.width - w) / 2, top = box.top + (box.height - h) / 2;
    const x = (clientX - left) / w, y = (clientY - top) / h;
    if (x < 0 || y < 0 || x > 1 || y > 1) return null;
    return { x, y };
  }

  /** Appui puis relâchement : toucher, appui long ou glissement. Distances en pixels de la fenêtre. */
  function gesture(down, up, ms, moved) {
    if (moved < 14) return { kind: 'tap', long: ms >= 650 };
    return { kind: 'swipe', ms: Math.max(120, Math.min(1500, ms)) };
  }

  /** Défilement : un glissement vertical au milieu de l'écran (sens « page » : ▼ montre la suite). */
  function scrollSwipe(dir) {
    return dir === 'down' ? { x1: 0.5, y1: 0.72, x2: 0.5, y2: 0.32, ms: 300 } : { x1: 0.5, y1: 0.32, x2: 0.5, y2: 0.72, ms: 300 };
  }

  const api = { toPhone, gesture, scrollSwipe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ecranGeste = api;
})(this);
