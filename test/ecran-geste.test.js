const test = require('node:test');
const assert = require('node:assert');
const { toPhone, gesture, scrollSwipe } = require('../renderer/ecran-geste');

test('clic dans une image portrait centrée (bandes noires sur les côtés)', () => {
  const box = { left: 0, top: 0, width: 1000, height: 1000 };
  // image 500 × 1000 affichée en 500 × 1000, décalée de 250 px
  assert.deepStrictEqual(toPhone(250, 0, box, 500, 1000), { x: 0, y: 0 });
  assert.deepStrictEqual(toPhone(500, 500, box, 500, 1000), { x: 0.5, y: 0.5 });
  assert.strictEqual(toPhone(100, 500, box, 500, 1000), null, 'clic dans la bande noire ignoré');
  assert.strictEqual(toPhone(10, 10, box, 0, 0), null, 'pas encore d’image');
});

test('toucher, appui long, glissement', () => {
  assert.deepStrictEqual(gesture(null, null, 100, 3), { kind: 'tap', long: false });
  assert.deepStrictEqual(gesture(null, null, 900, 5), { kind: 'tap', long: true });
  assert.deepStrictEqual(gesture(null, null, 50, 200), { kind: 'swipe', ms: 120 });
  assert.deepStrictEqual(gesture(null, null, 4000, 200), { kind: 'swipe', ms: 1500 });
});

test('▼ fait monter le contenu (doigt de bas en haut)', () => {
  const d = scrollSwipe('down');
  assert.ok(d.y1 > d.y2);
  const u = scrollSwipe('up');
  assert.ok(u.y1 < u.y2);
});
