import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearestIndex, colorBadge, isSwipeUp } from '../public/js/picker.js';
import fs from 'node:fs';

test('nearestIndex picks the tile closest to the centre', () => {
  assert.equal(nearestIndex([10, 120, 230, 340], 200), 2);
  assert.equal(nearestIndex([], 5), -1);
});
test('colorBadge caps dots and counts the rest', () => {
  const b = colorBadge({ colors: [1, 2, 3, 4, 5, 6].map((n) => ({ name: 'c' + n, hex: '#000' })) });
  assert.equal(b.dots.length, 4); assert.equal(b.more, 2); assert.equal(b.total, 6);
  assert.deepEqual(colorBadge({ color: '#123456' }).dots, [{ name: '', hex: '#123456' }]);
});
test('isSwipeUp needs a mostly vertical upward move', () => {
  assert.ok(isSwipeUp(5, -50)); assert.ok(!isSwipeUp(60, -40)); assert.ok(!isSwipeUp(0, 50)); assert.ok(!isSwipeUp(0, -20));
});
test('every catalog item lists its available colours', () => {
  const c = JSON.parse(fs.readFileSync(new URL('../data/catalog.json', import.meta.url)));
  for (const it of c.items) { assert.ok(it.colors?.length >= 2, it.id); for (const k of it.colors) assert.match(k.hex, /^#[0-9a-f]{3,6}$/i); }
});
