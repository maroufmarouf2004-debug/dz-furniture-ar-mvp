// Room-fit rules (public/js/roomfit.js is an ES module shared with the browser).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');
const catalog = require('../data/catalog.json');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'roomfit.js')).href);
const item = (id) => catalog.items.find((i) => i.id === id);

test('room fit: fits / tight / no by walkway clearance', async () => {
  const { evaluateFit } = await load();
  const sofa = item('sofa-andalous-3p'); // 220 x 90 x 85
  assert.equal(evaluateFit(sofa, { length: 400, width: 350 }).status, 'fits');
  assert.equal(evaluateFit(sofa, { length: 400, width: 165 }).status, 'tight'); // 75 cm walkway
  assert.equal(evaluateFit(sofa, { length: 400, width: 140 }).status, 'no');   // 50 cm walkway
  assert.equal(evaluateFit(sofa, { length: 400, width: 350, wall: 200 }).status, 'no'); // wall too short
});

test('room fit: ceiling height and orientation', async () => {
  const { evaluateFit, footprint } = await load();
  const tall = { dimensionsCm: { length: 200, width: 60, height: 240 }, model: { shape: 'wardrobe' } };
  assert.equal(evaluateFit(tall, { length: 400, width: 400, ceiling: 230 }).status, 'no');
  assert.equal(evaluateFit(tall, { length: 400, width: 400, ceiling: 245 }).status, 'tight');
  // only fits against the longer wall when it is rotated
  const r = evaluateFit({ dimensionsCm: { length: 300, width: 80, height: 80 } }, { length: 250, width: 420 });
  assert.equal(r.rotation, 90); assert.equal(r.status, 'fits');
  // beds stand headboard-to-wall: mattress width runs along the wall
  assert.deepEqual(footprint({ dimensionsCm: { length: 210, width: 160, height: 110 }, model: { shape: 'bed' } }), { along: 160, depth: 210, height: 110 });
  assert.throws(() => evaluateFit(tall, { length: 0, width: 300 }), /INVALID_ROOM/);
});
