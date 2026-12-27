import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invert, through } from '@editor/schema';
import { steadyAt, steadyPath, steadyPlane, UNIT } from '../src/vision/steady.ts';
import { CameraTracker, pyramid } from '../src/vision/track.ts';

const A = 16 / 9;
const STEP = 1 / 30;
/** Рука дрожит на разных частотах, а сама камера плавно ведёт вправо. */
const hand = (i) => ({ x: 0.004 * i * STEP * 30 * 0.2 + 0.012 * Math.sin(i * 1.7) + 0.008 * Math.sin(i * 0.9 + 1), y: 0.01 * Math.sin(i * 1.3 + 2), r: 0.008 * Math.sin(i * 1.1), z: 0.004 * Math.sin(i * 0.8) });
const matrix = (p) => [Math.cos(p.r) * Math.exp(p.z), Math.sin(p.r) * Math.exp(p.z), p.x, p.y];
const after = (a, b) => [a[0] * b[0] - a[1] * b[1], a[1] * b[0] + a[0] * b[1], a[0] * b[2] - a[1] * b[3] + a[2], a[1] * b[2] + a[0] * b[3] + a[3]];
const back = ([c, s, x, y]) => { const d = c * c + s * s; return [c / d, -s / d, -(c * x + s * y) / d, -(c * y - s * x) / d]; };
const N = 240;
const path = Array.from({ length: N }, (_, i) => matrix(hand(i)));
const data = path.slice(1).flatMap((m, i) => { const d = after(m, back(path[i])); return [d[2], d[3], Math.atan2(d[1], d[0]), Math.log(Math.hypot(d[0], d[1]))].map((v) => Math.round(v * UNIT)); });
const analysis = { id: 'a', mediaRefId: 'm', from: 2, step: STEP, aspect: A, data };
const options = { analysis: 'a', mode: 'smooth', strength: 0.5, crop: 0.4, edges: 'zoom', rolling: 0 };
/** Где на экране окажется точка сцены, которая на первом кадре была в середине чуть сбоку. */
const seen = (steady, i, spot = [0.1, 0.05]) => {
  const m = after(path[i], back(path[0]));
  const p = { x: (m[0] * spot[0] - m[1] * spot[1] + m[2]) / A + 0.5, y: m[1] * spot[0] + m[0] * spot[1] + m[3] + 0.5 };
  return steady ? through(steadyPlane(steady, 2 + (i + 0.5) * STEP), p.x, p.y) : p;
};
const jitter = (steady) => { let s = 0; for (let i = 2; i < N; i++) { const [a, b, c] = [seen(steady, i - 2), seen(steady, i - 1), seen(steady, i)]; s += Math.hypot((a.x - 2 * b.x + c.x) * 1920, (a.y - 2 * b.y + c.y) * 1080); } return s / N; };

test('плавно: дрожь уходит, края спрятаны', () => {
  const s = steadyPath(analysis, options, 2, 2 + (N - 1) * STEP);
  assert.ok(jitter(s) < jitter(null) * 0.05, `дрожь ${jitter(null).toFixed(1)} стала ${jitter(s).toFixed(2)}`);
  for (let i = 0; i < N; i++) {
    const inv = invert(steadyPlane(s, 2 + (i + 0.5) * STEP));
    for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) { const p = through(inv, x, y); assert.ok(p.x > -1e-6 && p.x < 1 + 1e-6 && p.y > -1e-6 && p.y < 1 + 1e-6, `кадр ${i}: ${p.x} ${p.y}`); }
  }
  const zoom = Math.exp(steadyAt(s, 3).pose.z);
  assert.ok(zoom > 1.01 && zoom < 1.2, `приближение ${zoom}`);
});

test('мало места: приближение не больше разрешённого, края всё равно спрятаны', () => {
  const s = steadyPath(analysis, { ...options, crop: 0.02 }, 2, 2 + (N - 1) * STEP);
  for (let i = 0; i < N; i++) {
    const { pose } = steadyAt(s, 2 + (i + 0.5) * STEP);
    assert.ok(Math.exp(pose.z) < 1.04);
    const inv = invert(steadyPlane(s, 2 + (i + 0.5) * STEP));
    for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) { const p = through(inv, x, y); assert.ok(p.x > -2e-4 && p.x < 1.0002 && p.y > -2e-4 && p.y < 1.0002, `кадр ${i}`); }
  }
  assert.ok(jitter(s) < jitter(null) * 0.6);
});

test('штатив: точка сцены стоит на месте; кусок клипа считается отдельно', () => {
  const s = steadyPath(analysis, { ...options, mode: 'tripod', edges: 'show' }, 3, 5);
  const spots = Array.from({ length: 60 }, (_, i) => seen(s, 30 + i));
  for (const p of spots) assert.ok(Math.hypot((p.x - spots[0].x) * 1920, (p.y - spots[0].y) * 1080) < 0.6);
  assert.equal(s.k.length / 6, 61);
});

test('движение камеры по картинке: штатив держит с точностью до точки', () => {
  const [W, H] = [640, 360];
  const n = 512;
  let seed = 3;
  const r = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const g = Float32Array.from({ length: n * n }, r);
  const lattice = (x, y, k) => { const [u, v] = [x / k, y / k]; const [i, j] = [Math.floor(u), Math.floor(v)]; const f = (a) => a * a * (3 - 2 * a); const [a, b] = [f(u - i), f(v - j)]; const at = (p, q) => g[((q + 1000) % n) * n + ((p + 1000) % n)]; return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b; };
  const tracker = new CameraTracker();
  const moves = [];
  for (let i = 0; i < 60; i++) {
    const inv = back(path[i]);
    const px = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [u, v] = [(x + 0.5 - W / 2) / H, (y + 0.5 - H / 2) / H];
      const [p, q] = [(inv[0] * u - inv[1] * v + inv[2]) * H, (inv[1] * u + inv[0] * v + inv[3]) * H];
      // Прохожий идёт через кадр: камера это не он.
      const walk = Math.abs(x - i * 9) < 60 && y > 120;
      px[y * W + x] = walk ? 60 + 150 * lattice(x - i * 9, y, 13) : 30 + 120 * lattice(p, q, 40) + 70 * lattice(p + 99, q, 11);
    }
    const m = tracker.next(pyramid({ width: W, height: H, data: px }));
    if (!m) continue;
    assert.ok(!m.lost, `кадр ${i}`);
    const c = m.plane;
    moves.push(...[(c[0] * (W / 2) + c[1] * (H / 2) + c[2] - W / 2) / H, (c[3] * (W / 2) + c[4] * (H / 2) + c[5] - H / 2) / H, Math.atan2(c[3], c[0]), Math.log(Math.hypot(c[0], c[3]))].map((v) => Math.round(v * UNIT)));
  }
  const s = steadyPath({ ...analysis, data: moves }, { ...options, mode: 'tripod', edges: 'show' }, 2, 2 + 59 * STEP);
  const spots = Array.from({ length: 60 }, (_, i) => seen(s, i));
  const mid = spots[30];
  const worst = Math.max(...spots.map((p) => Math.hypot((p.x - mid.x) * 1920, (p.y - mid.y) * 1080)));
  assert.ok(worst < 1.5, `уход ${worst.toFixed(2)} точки на 1080p`);
});
