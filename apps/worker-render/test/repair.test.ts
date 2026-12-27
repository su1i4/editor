import { at, draw, effect, H, mean, picture, W, type Picture } from './bench.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const gray = (f: (x: number, y: number) => number) => picture(W, H, (x, y) => { const v = Math.min(255, Math.max(0, Math.round(f(x, y)))); return [v, v, v]; });
const raw = (p: Picture) => Buffer.from(p.data, 'base64');
const FRAME = 8000;
const NOW = 80_000;
const past = (make: (back: number) => Picture, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [NOW - (i + 1) * FRAME, make(i + 1)]));
const run = (pic: Picture, type: string, p: Record<string, unknown>, old: Record<number, Picture> = {}, tick = NOW) => draw([{ look: { effects: [effect(type, p)] }, picture: pic, past: old }], tick);
const noise = (seed: number) => { let s = seed * 9973 + 1; return () => { s = (s * 48271) % 2147483647; return s / 2147483647; }; };

test('генерация: заливка, градиент, сетка, шум, частицы', { timeout: 60_000 }, async () => {
  const black = gray(() => 0);
  assert.deepEqual(at(await run(black, 'fill', { color: '#1e6fff' }), 100, 100), [30, 111, 255]);
  const half = at(await run(black, 'fill', { color: '#ffffff', opacity: 50 }), 100, 100)[0]!;
  assert.ok(Math.abs(half - 188) <= 2, `половина ${half}`);
  const g = await run(black, 'gradient', { start: '#000000', end: '#ffffff', angle: 0 });
  assert.ok(at(g, 2, 135)[0]! < 4 && at(g, 477, 135)[0]! > 251 && Math.abs(at(g, 240, 10)[0]! - 128) < 4, `градиент ${at(g, 240, 10)}`);
  const grid = await run(black, 'grid', { size: 20, width: 2, opacity: 100 });
  // Линии через 54 точки от середины.
  for (const [x, y, on] of [[240, 20, 1], [294, 20, 1], [267, 162, 0], [20, 135, 1], [20, 81, 1]] as const) assert.equal(at(grid, x, y)[0]! > 128 ? 1 : 0, on, `${x} ${y}`);
  const n = raw({ width: W, height: H, data: (await run(black, 'fractal', {})).toString('base64') });
  let [lo, hi, sum] = [255, 0, 0];
  for (let i = 0; i < n.length; i += 4) { lo = Math.min(lo, n[i]!); hi = Math.max(hi, n[i]!); sum += n[i]!; }
  assert.ok(hi - lo > 120 && Math.abs(sum / (n.length / 4) - 128) < 40, `шум ${lo}..${hi}`);
  const spots = await run(black, 'particles', { count: 60, size: 2, opacity: 100, twinkle: 0 });
  let lit = 0;
  for (let i = 0; i < spots.length; i += 4) lit += spots[i]! > 100 ? 1 : 0;
  assert.ok(lit > 100 && lit < (W * H) / 4, `частиц ${lit}`);
  // Поверх пустого кадра слой коррекции рисует сам.
  assert.deepEqual(at(await draw([{ look: { kind: 'adjustment', effects: [effect('fill', { color: '#ff0000' })] } }]), 5, 5), [255, 0, 0]);
});

/** Читает табло по семи сегментам. */
function read(b: Buffer, size: number, glyphs: string, cx: number, cy: number): string {
  const wide = (c: string) => (c === ':' || c === '.' ? 0.3 : 0.62);
  const h = (size / 100) * H;
  let x = cx * W - ([...glyphs].reduce((s, c) => s + wide(c), -0.12) * h) / 2;
  const y = cy * H - h / 2;
  const spots = [[0.25, 0.07], [0.43, 0.28], [0.43, 0.72], [0.25, 0.93], [0.07, 0.72], [0.07, 0.28], [0.25, 0.5]] as const;
  const bits = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
  let out = '';
  for (const c of glyphs) {
    if (wide(c) < 0.5) out += at(b, Math.floor(x + 0.09 * h), Math.floor(y + (c === '.' ? 0.93 : 0.68) * h))[0]! > 128 ? c : '?';
    else { const v = spots.reduce((s, [u, w], i) => s | (at(b, Math.floor(x + u * h), Math.floor(y + w * h))[0]! > 128 ? 1 << i : 0), 0); out += bits.indexOf(v) < 0 ? '?' : bits.indexOf(v); }
    x += wide(c) * h;
  }
  return out;
}
test('таймер и таймкод показывают верное время', { timeout: 60_000 }, async () => {
  const black = gray(() => 0);
  const S = 240_000;
  const show = async (type: string, p: Record<string, unknown>, tick: number, shape: string) => read(await run(black, type, { size: 16, position: { x: 0.5, y: 0.5 }, plate: 0, ...p }, {}, tick), 16, shape, 0.5, 0.5);
  assert.equal(await show('timecode', {}, S * (3600 + 2 * 60 + 34) + 7 * FRAME, '00:00:00:00'), '01:02:34:07');
  assert.equal(await show('timecode', { clock: 'source' }, 65 * S + 29 * FRAME, '00:00:00:00'), '00:01:05:29');
  assert.equal(await show('timer', {}, 125 * S, '00:00'), '02:05');
  assert.equal(await show('timer', { mode: 'countdown', begin: 90 }, 0, '00:00'), '01:30');
  assert.equal(await show('timer', { mode: 'countdown', begin: 90 }, 0.5 * S, '00:00'), '01:30');
  assert.equal(await show('timer', { mode: 'countdown', begin: 90 }, 95 * S, '00:00'), '00:00');
  assert.equal(await show('timer', { format: 'tenths' }, 61.7 * S, '00:00.0'), '01:01.7');
  assert.equal(await show('timer', { format: 'hms', begin: 86_398 }, 1 * S, '00:00:00'), '23:59:59');
});

const scene = (x: number, y: number) => 110 + 60 * Math.sin(x / 23) * Math.cos(y / 17) + (Math.floor(x / 40) % 2 ? 25 : -25);
test('шумоподавление: зерно уходит, движение не смазывается', { timeout: 60_000 }, async () => {
  const clean = raw(gray(scene));
  const grainy = (seed: number, f = scene) => { const r = noise(seed); return gray((x, y) => f(x, y) + (r() + r() + r() - 1.5) * 24); };
  const now = grainy(1);
  const old = past((b) => grainy(b + 1), 6);
  const before = mean(await run(now, 'denoise', { temporal: 0, spatial: 0, detail: 0 }), clean);
  const time = mean(await run(now, 'denoise', { temporal: 100, spatial: 0, detail: 0, frames: 6 }, old), clean);
  const space = mean(await run(now, 'denoise', { temporal: 0, spatial: 60, detail: 0 }), clean);
  const both = mean(await run(now, 'denoise', { temporal: 100, spatial: 60, detail: 0, frames: 6 }, old), clean);
  assert.ok(time < before * 0.55, `по времени ${before.toFixed(2)} стало ${time.toFixed(2)}`);
  assert.ok(space < before * 0.6, `по соседям ${before.toFixed(2)} стало ${space.toFixed(2)}`);
  assert.ok(both < time && both < space, `вместе ${both.toFixed(2)}`);
  // Белый квадрат прыгнул: следа от прошлых мест быть не должно.
  const box = (at0: number) => gray((x, y) => (x > at0 && x < at0 + 50 && y > 100 && y < 150 ? 230 : 60));
  const moved = await run(box(200), 'denoise', { temporal: 100, spatial: 0, frames: 4 }, past((b) => box(200 - b * 60), 4));
  assert.ok(Math.abs(at(moved, 165, 125)[0]! - 60) <= 3 && Math.abs(at(moved, 225, 125)[0]! - 230) <= 3, `след ${at(moved, 165, 125)} ${at(moved, 225, 125)}`);
});

test('деинтерлейс: гребёнка уходит, чистый кадр не портится', { timeout: 60_000 }, async () => {
  const frame = (dx: number) => (x: number, y: number) => 128 + 90 * Math.sin((x - dx) / 9 + y / 40);
  const woven = gray((x, y) => frame(y % 2 ? 12 : 0)(x, y));
  const clean = raw(gray(frame(0)));
  const before = mean(await run(woven, 'deinterlace', { threshold: 50 }), clean);
  const after = mean(await run(woven, 'deinterlace', {}), clean);
  assert.ok(after < before * 0.25, `${before.toFixed(2)} стало ${after.toFixed(2)}`);
  const still = gray(scene);
  assert.ok(mean(await run(still, 'deinterlace', {}), raw(still)) < 0.6, 'обычный кадр остался собой');
});

test('полосы на градиенте и мерцание ламп', { timeout: 60_000 }, async () => {
  // Небо из восьми ступеней по 3 единицы.
  const steps = gray((x) => 60 + 3 * Math.floor(x / 60));
  const smooth = raw(gray((x) => 60 + (3 * (x - 30)) / 60));
  const before = mean(raw(steps), smooth);
  const b = await run(steps, 'deband', { strength: 80, radius: 10, grain: 0 });
  // Глаз видит среднее по соседям, его и сравниваем.
  const calm = (src: Buffer) => { const out = Buffer.from(src); for (let y = 8; y < H - 8; y++) for (let x = 0; x < W; x++) { let s = 0; for (let j = -8; j <= 8; j++) s += src[((y + j) * W + x) * 4]!; const v = Math.round((s / 17) * 1); out.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3); } return out; };
  const after = mean(calm(b), smooth);
  assert.ok(after < before * 0.75, `ступени ${before.toFixed(2)} стали ${after.toFixed(2)}`);
  // Полосы от ламп едут по кадру.
  const lamp = (phase: number) => gray((x, y) => scene(x, y) * (1 + 0.18 * Math.sin(y / 22 + phase)));
  const old = past((k) => lamp(k * 2.1), 6);
  const dirty = mean(raw(lamp(0)), raw(gray(scene)));
  const fixed = mean(await run(lamp(0), 'deflicker', { strength: 100 }, old), raw(gray(scene)));
  assert.ok(fixed < dirty * 0.45, `мерцание ${dirty.toFixed(2)} стало ${fixed.toFixed(2)}`);
});
