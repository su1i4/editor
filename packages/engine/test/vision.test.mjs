import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxToQuad, chain, invert, quadOf, boxCorners, through, valueAt } from '@editor/schema';
import { FaceLinker } from '../src/vision/faces.ts';
import { thin } from '../src/vision/keys.ts';
import { sharpen, unflicker } from '../src/vision/matte.ts';

test('перспектива: туда и обратно', () => {
  const box = [0.2, 0.3, 0.6, 0.5];
  const quad = [0.1, 0.2, 0.7, 0.25, 0.65, 0.6, 0.15, 0.5];
  const m = boxToQuad(box, quad);
  quadOf(m, boxCorners(box)).forEach((v, i) => assert.ok(Math.abs(v - quad[i]) < 1e-9));
  const p = through(chain(invert(m), m), 0.33, 0.44);
  assert.ok(Math.abs(p.x - 0.33) < 1e-9 && Math.abs(p.y - 0.44) < 1e-9);
});

test('прореживание ключей держит допуск', () => {
  const all = Array.from({ length: 300 }, (_, i) => ({ t: i * 8000, v: [i < 100 ? i * 0.002 : 0.2, 0.3 + 0.1 * Math.sin(i / 30)] }));
  const keys = thin(all, [0.0004, 0.0007]);
  assert.ok(keys.length < 60, `осталось ${keys.length}`);
  for (const a of all) valueAt({ value: [0, 0], keys }, a.t).forEach((v, i) => assert.ok(Math.abs(v - a.v[i]) < [0.00042, 0.00072][i]));
});

test('лица: двое расходятся и пересекаются, один отворачивается, случайная находка не в счёт', () => {
  const l = new FaceLinker(18);
  const face = (x, y, score = 0.9, w = 60) => ({ x, y, w, h: w * 1.2, score });
  for (let i = 0; i < 90; i++) {
    const found = [face(20 + i * 5, 100), face(500 - i * 5, 170)];
    if (i > 40 && i < 52) found.pop(); // отвернулся
    if (i === 70) found.push(face(300, 400, 0.62)); // показалось
    l.add(i, found.sort(() => (i % 2 ? 1 : -1)));
  }
  const people = l.finish(90, 4);
  assert.equal(people.length, 2);
  const [a, b] = people;
  assert.equal(a.boxes.length, 90);
  a.boxes.forEach((q, i) => i > 3 && i < 86 && assert.ok(Math.abs(q.x - 20 - i * 5) < 1, `кадр ${i}: ${q.x}`));
  b.boxes.forEach((q, i) => i > 3 && i < 86 && assert.ok(Math.abs(q.x - 500 + i * 5) < 1, `кадр ${i}: ${q.x}`));
});

test('силуэт: край встаёт по картинке, мигание убирается', () => {
  // На крупной картинке край на x=203, модель видит его размыто на мелкой.
  const [W, H, w, h] = [400, 200, 100, 50];
  const big = Float32Array.from({ length: W * H }, (_, i) => (i % W < 203 ? 0.2 : 0.8));
  const gray = Float32Array.from({ length: w * h }, (_, i) => { const x = i % w; return x < 50 ? 0.2 : x > 50 ? 0.8 : 0.35; });
  const matte = Float32Array.from({ length: w * h }, (_, i) => Math.min(1, Math.max(0, ((i % w) - 47) / 7)));
  const out = sharpen({ gray, matte, w, h }, big, W, H);
  const row = [...out.subarray(100 * W, 101 * W)];
  assert.ok(row[150] < 3 && row[250] > 252);
  assert.ok(row[206] - row[199] > 90, `перепад на краю ${row[199]}..${row[206]}`);
  const flat = (v) => new Float32Array(4).fill(v);
  assert.ok(Math.abs(unflicker(flat(1), flat(0.2), flat(0.98))[0] - 0.99) < 1e-6);
  assert.ok(Math.abs(unflicker(flat(0), flat(0.5), flat(1))[0] - 0.5) < 1e-6, 'настоящее движение не трогаем');
});
