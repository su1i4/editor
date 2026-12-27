import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chain, invert, through } from '@editor/schema';
import { PlaneTracker, pyramid } from '../src/vision/track.ts';

/**
 * Приёмка раздела 8: ошибка на 1080p не больше 2 px за 5 секунд. Ролики рисуем сами, поэтому
 * точное место объекта известно на каждом кадре. ALL=1: все 40 роликов, иначе каждый пятый.
 */
const [W, H] = [960, 540];
const FRAMES = 150;
const K = 1920 / W;

function rng(seed) { let s = seed * 7919 + 17; return () => { s = (s * 48271) % 2147483647; return s / 2147483647; }; }
/** Похоже на съёмку: пятна разного размера, прямоугольники, линии. */
function texture(seed, contrast) {
  const r = rng(seed);
  const n = 512;
  const t = new Float32Array(n * n);
  for (const [cells, amp] of [[4, 40], [12, 26], [40, 14], [110, 7]]) {
    const g = Float32Array.from({ length: cells * cells }, () => (r() - 0.5) * 2 * amp);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const [u, v] = [(x / n) * cells, (y / n) * cells];
      const [i, j] = [Math.floor(u), Math.floor(v)];
      const s = (a) => a * a * (3 - 2 * a);
      const [fx, fy] = [s(u - i), s(v - j)];
      const at = (a, b) => g[((b + cells) % cells) * cells + ((a + cells) % cells)];
      t[y * n + x] += (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
    }
  }
  for (let k = 0; k < 40; k++) {
    const [x0, y0, w, h, v] = [Math.floor(r() * n), Math.floor(r() * n), 8 + Math.floor(r() * 60), 4 + Math.floor(r() * 40), (r() - 0.5) * 120];
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) t[(y % n) * n + (x % n)] += v;
  }
  return t.map((v) => v * contrast);
}
const sample = (t, x, y) => {
  const [ix, iy] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [x - ix, y - iy];
  const [a, b, c, d] = [t[(iy & 511) * 512 + (ix & 511)], t[(iy & 511) * 512 + ((ix + 1) & 511)], t[((iy + 1) & 511) * 512 + (ix & 511)], t[((iy + 1) & 511) * 512 + ((ix + 1) & 511)]];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
};

/** Движение объекта: сдвиг, масштаб, поворот, наклон вокруг своей середины. */
function motion(c, t) {
  const [cx, cy] = c.center;
  const [x, y] = [c.dx * t + c.wave * Math.sin(t * c.rate) , c.dy * t + c.wave * 0.6 * Math.sin(t * c.rate * 1.3 + 1) - c.wave * 0.6 * Math.sin(1)];
  const z = Math.exp(c.zoom * t);
  const a = c.turn * Math.sin(t * 0.8);
  const [s, k] = [Math.sin(a) * z, Math.cos(a) * z];
  const m = [k, -s, 0, s, k, 0, c.tilt * Math.sin(t * 0.9) / 1000, (c.tilt * 0.6 * Math.sin(t * 0.7)) / 1000, 1];
  return chain([1, 0, cx + x, 0, 1, cy + y, 0, 0, 1], chain(m, [1, 0, -cx, 0, 1, -cy, 0, 0, 1]));
}
const KINDS = ['сдвиг', 'тряска', 'наезд', 'поворот', 'наклон', 'перекрытие', 'шум и темнота', 'вспышки', 'смаз', 'мелкий'];
function clip(i) {
  const r = rng(i + 1);
  const kind = KINDS[i % KINDS.length];
  const c = { i, kind, mode: ['perspective', 'similarity'][Math.floor(i / 10) % 2], size: [260 + r() * 160, 160 + r() * 100], center: [330 + r() * 300, 200 + r() * 140], dx: (r() - 0.5) * 60, dy: (r() - 0.5) * 24, wave: 6 + r() * 8, rate: 2 + r() * 2, zoom: (r() - 0.5) * 0.06, turn: (r() - 0.5) * 0.12, tilt: 0, contrast: 0.8 + r() * 0.4, noise: 2, gain: () => 1, blur: 1 };
  if (kind === 'тряска') Object.assign(c, { wave: 16, rate: 9 });
  if (kind === 'наезд') c.zoom = i % 20 < 10 ? 0.14 : -0.12;
  if (kind === 'поворот') c.turn = 0.7;
  if (kind === 'наклон') Object.assign(c, { tilt: 0.7, mode: 'perspective' });
  if (kind === 'шум и темнота') Object.assign(c, { noise: 7, contrast: 0.45 });
  if (kind === 'вспышки') c.gain = (t) => 1 + 0.35 * Math.sin(t * 11);
  if (kind === 'смаз') Object.assign(c, { dx: 90 * (r() < 0.5 ? -1 : 1), blur: 4, wave: 12, rate: 4 });
  if (kind === 'мелкий') c.size = [90, 70];
  return c;
}
function render(c, a, b, f, noise) {
  const out = new Float32Array(W * H);
  const parts = [];
  for (let k = 0; k < c.blur; k++) {
    const t = f / 30 + (c.blur > 1 ? ((k + 0.5) / c.blur - 0.5) / 60 : 0);
    parts.push({ m: invert(motion(c, t)), t });
  }
  const [hw, hh] = [c.size[0] / 2, c.size[1] / 2];
  const gain = c.gain(f / 30);
  const seed = Math.floor(noise() * 1e6);
  for (const { m, t } of parts) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const w = m[6] * x + m[7] * y + m[8];
    const [u, v] = [(m[0] * x + m[1] * y + m[2]) / w - c.center[0], (m[3] * x + m[4] * y + m[5]) / w - c.center[1]];
    out[y * W + x] += (Math.abs(u) < hw && Math.abs(v) < hh ? 128 + sample(a, u + 300, v + 300) : 110 + sample(b, x + 18 * Math.sin(t * 0.9), y + t * 10)) / c.blur;
  }
  // Кто-то проходит перед объектом и закрывает до трети.
  if (c.kind === 'перекрытие') {
    const x0 = Math.floor(-80 + (f / FRAMES) * (W + 80));
    for (let y = 60; y < H; y++) for (let x = Math.max(0, x0); x < Math.min(W, x0 + 80); x++) out[y * W + x] = 60 + sample(b, x - x0 + 200, y) * 0.8;
  }
  for (let i = 0; i < out.length; i++) {
    const h = Math.imul(i ^ seed, 0x45d9f3b); const h2 = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    out[i] = Math.min(255, Math.max(0, Math.round(out[i] * gain + (((h2 >>> 8) & 1023) / 1023 - 0.5) * 2 * c.noise)));
  }
  return { width: W, height: H, data: out };
}
const only = process.env.ONLY;
const list = only ? only.split(',').map(Number) : Array.from({ length: 40 }, (_, i) => i).filter((i) => process.env.ALL || i % 5 === 1);

test('трекинг: не больше 2 px на 1080p за 5 секунд', () => {
  const bad = [];
  let ms = 0;
  let shots = 0;
  for (const i of list) {
    const c = clip(i);
    const [a, b] = [texture(i + 100, c.contrast), texture(i + 500, 0.8)];
    const noise = rng(i + 77);
    const [hw, hh] = [c.size[0] / 2 - 4, c.size[1] / 2 - 4];
    const [cx, cy] = c.center;
    const box = [cx - hw, cy - hh, cx + hw, cy + hh];
    const start = invert(motion(c, 0));
    const corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
    const tracker = new PlaneTracker(pyramid(render(c, a, b, 0, noise)), { inside: (x, y) => x > box[0] && x < box[2] && y > box[1] && y < box[3], box, center: { x: cx, y: cy } }, c.mode);
    let [sum, worst, n, lost] = [0, 0, 0, -1];
    for (let f = 1; f < FRAMES; f++) {
      const img = render(c, a, b, f, noise);
      const t0 = performance.now();
      const r = tracker.next(pyramid(img));
      ms += performance.now() - t0;
      shots++;
      if (!r) { lost = f; break; }
      const truth = chain(motion(c, f / 30), start);
      const e = corners.reduce((s, [x, y]) => { const [p, q] = [through(r.plane, x, y), through(truth, x, y)]; return s + Math.hypot(p.x - q.x, p.y - q.y) / 4; }, 0) * K;
      sum += e; n++; worst = Math.max(worst, e);
    }
    const line = `${String(i).padStart(2)} ${c.kind.padEnd(14)} ${c.mode.padEnd(11)} средняя ${(sum / n).toFixed(2)} худшая ${worst.toFixed(2)} px, точек ${tracker.points}${lost >= 0 ? `, потерян на кадре ${lost}` : ''}`;
    if (process.env.ALL || only) console.log(line);
    if (lost >= 0 || worst > 2) bad.push(line);
  }
  console.log(`роликов ${list.length}, на кадр ${(ms / shots).toFixed(1)} мс`);
  assert.deepEqual(bad, []);
});

test('потерянный объект: трекинг останавливается, а не рисует мусор', () => {
  const c = { ...clip(0), dx: 0, dy: 0 };
  const [a, b, other] = [texture(1, 1), texture(2, 1), texture(3, 1)];
  const noise = rng(5);
  const [cx, cy] = c.center;
  const box = [cx - 100, cy - 60, cx + 100, cy + 60];
  const region = { inside: (x, y) => x > box[0] && x < box[2] && y > box[1] && y < box[3], box, center: { x: cx, y: cy } };
  const tracker = new PlaneTracker(pyramid(render(c, a, b, 0, noise)), region, 'similarity');
  for (let f = 1; f < 10; f++) assert.ok(tracker.next(pyramid(render(c, a, b, f, noise))), `кадр ${f}`);
  // Склейка: на экране совсем другое.
  assert.equal(tracker.next(pyramid(render(c, other, texture(4, 1), 10, noise))), null);
  // На ровной стене зацепиться не за что.
  assert.ok(!new PlaneTracker(pyramid({ width: W, height: H, data: new Float32Array(W * H).fill(120) }), region, 'position').ready);
});
