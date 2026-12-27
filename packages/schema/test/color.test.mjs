import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorFix, guessTag, tagOf } from '../dist/index.js';

const apply = (m, c) => [0, 1, 2].map((r) => m[r * 4] * c[0] + m[r * 4 + 1] * c[1] + m[r * 4 + 2] * c[2] + m[r * 4 + 3]);
const near = (a, b, e = 1e-9) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < e, `${a} и ${b}`));
const hd = { width: 1920, height: 1080 };

test('другая цветовая метка перечитывает цвет, серый и границы на месте', () => {
  const m = colorFix(hd, 'bt601');
  for (const g of [0, 0.5, 1]) near(apply(m, [g, g, g]), [g, g, g]);
  // Чистый красный BT.601: Y 81.48, Cb 90.2, Cr 240. Прочитанный как 709, он даёт этот цвет.
  const [y, cb, cr] = [0.299, -0.299 / 1.772, 0.701 / 1.402];
  const wrong = [y + 1.5748 * cr, y - 0.1873242729 * cb - 0.4681242729 * cr, y + 1.8556 * cb];
  near(apply(m, wrong), [1, 0, 0], 1e-6);
  near(apply(colorFix(hd, 'bt709-full'), [0, 0, 0]), Array(3).fill(16 / 255));
  assert.equal(colorFix(hd, 'bt709'), null, 'и так 709');
  assert.equal(colorFix({ ...hd, hdr: 'pq' }, 'bt601'), null);
  assert.equal(colorFix(hd, 'чужое'), null);
});
test('какая метка действует', () => {
  assert.deepEqual([guessTag(hd), guessTag({ width: 720, height: 576 }), guessTag({ width: 1080, height: 1920 })], ['bt709', 'bt601', 'bt709']);
  assert.equal(tagOf({ ...hd, matrix: 'smpte170m', range: 'full' }), 'bt601-full');
});
