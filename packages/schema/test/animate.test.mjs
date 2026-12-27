import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bezier, CubeError, easingOf, EASINGS, EASING_KEYS, mapKeys, parseCube, valueAt } from '../dist/index.js';

const k = (t, v, e = 'linear', into) => ({ t, v, ...EASINGS[e], in: into });
test('ключи: linear, hold, края, цвет, точка, контур', () => {
  const a = { value: 9, keys: [k(0, 0), k(100, 10, 'hold'), k(200, 20)] };
  assert.deepEqual([-5, 0, 50, 100, 199, 200, 900].map((t) => valueAt(a, t)), [0, 0, 5, 10, 10, 20, 20]);
  assert.equal(valueAt({ value: 7 }, 3), 7);
  assert.equal(valueAt({ value: '', keys: [k(0, '#000000'), k(10, '#ff8000')] }, 5), '#804000');
  assert.deepEqual(valueAt({ value: 0, keys: [k(0, { x: 0, y: 1 }), k(10, { x: 1, y: 0 })] }, 5), { x: 0.5, y: 0.5 });
  assert.deepEqual(valueAt({ value: 0, keys: [k(0, [{ x: 0, y: 0 }]), k(10, [{ x: 2, y: 4 }])] }, 5), [{ x: 1, y: 2 }]);
  assert.equal(valueAt({ value: 0, keys: [k(0, 'a'), k(10, 'b')] }, 5), 'a', 'что нельзя смешать, держится');
});
test('Безье совпадает с CSS, авто проходит через ключи и не вылетает', () => {
  assert.ok(Math.abs(bezier({ x: 0.42, y: 0 }, { x: 0.58, y: 1 }, 0.25) - 0.1291) < 1e-3);
  assert.ok(Math.abs(bezier({ x: 0.42, y: 0 }, { x: 0.58, y: 1 }, 0.5) - 0.5) < 1e-6);
  const a = { value: 0, keys: [k(0, 0, 'auto'), k(10, 5, 'auto'), k(20, 5.5, 'auto'), k(30, 1)] };
  for (const [t, v] of [[0, 0], [10, 5], [20, 5.5], [30, 1]]) assert.ok(Math.abs(valueAt(a, t) - v) < 1e-9);
  let last = -1;
  for (let t = 0; t <= 20; t += 0.5) { const v = valueAt(a, t); assert.ok(v >= last - 1e-9 && v <= 5.5 + 1e-9); last = v; }
});
test('форма перехода узнаётся', () => {
  for (const e of EASING_KEYS) assert.equal(easingOf(k(0, 0, e), { t: 1, v: 1, interp: 'linear', in: EASINGS[e].in }), e);
});
test('mapKeys меняет только ключи и не копирует лишнего', () => {
  const o = { a: { value: 1 }, b: [{ x: { value: 1, keys: [k(5, 1)] } }] };
  const m = mapKeys(o, (t) => t - 3);
  assert.equal(m.b[0].x.keys[0].t, 2);
  assert.equal(m.a, o.a);
  assert.equal(mapKeys(o.a, (t) => t + 1), o.a);
});
test('.cube: 3D, 1D, диапазон и сломанные файлы', () => {
  const l = parseCube('TITLE "x"\n# c\nLUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n' + Array.from({ length: 8 }, (_, i) => `${i & 1} ${(i >> 1) & 1} ${i >> 2}`).join('\r\n'));
  assert.deepEqual([l.kind, l.size, l.data[3], l.data[4]], ['3d', 2, 1, 0]);
  assert.equal(parseCube('LUT_1D_SIZE 2\n0 0 0\n1 1 1').kind, '1d');
  for (const bad of ['', 'LUT_3D_SIZE 2\n0 0 0', 'LUT_3D_SIZE 66', '0 0 0', 'LUT_1D_SIZE 2\n0 0\n1 1 1', 'LUT_1D_SIZE 2\n0 0 0\n1 1 1\n1 1 1', 'LUT_1D_SIZE 2\n0 x 0\n1 1 1']) assert.throws(() => parseCube(bad), CubeError, bad);
});
