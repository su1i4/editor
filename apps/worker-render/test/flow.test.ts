import { call, draw, effect, H, mean, picture, W, type Picture } from './bench.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

/** Пятна разного размера без повторов, как на съёмке: периодический узор совпадал бы сам с собой. */
const hash = (x: number, y: number, k: number) => { const n = Math.sin(x * 127.1 + y * 311.7 + k * 74.7) * 43758.5453; return n - Math.floor(n); };
const spots = (x: number, y: number, k: number) => { const [i, j] = [Math.floor(x), Math.floor(y)]; const s = (a: number) => a * a * (3 - 2 * a); const [u, v] = [s(x - i), s(y - j)]; return (hash(i, j, k) * (1 - u) + hash(i + 1, j, k) * u) * (1 - v) + (hash(i, j + 1, k) * (1 - u) + hash(i + 1, j + 1, k) * u) * v; };
const wall = (x: number, y: number) => 20 + 110 * spots(x / 90, y / 90, 1) + 70 * spots(x / 28, y / 28, 2) + 40 * spots(x / 9, y / 9, 3) + (hash(Math.floor(x / 47), Math.floor(y / 39), 4) > 0.7 ? 35 : 0);
const cloth = (x: number, y: number) => 60 + 120 * spots(x / 35, y / 35, 8) + 60 * spots(x / 8, y / 8, 9);
/** Сглаживание, чтобы дробный сдвиг был честным. */
const soft = (f: (x: number, y: number) => number) => (x: number, y: number) => { let s = 0; for (const [i, j] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]] as const) s += f(x + i, y + j); return s / 4; };
const shot = (f: (x: number, y: number) => number) => picture(W, H, (x, y) => { const v = Math.max(0, Math.min(255, Math.round(soft(f)(x, y)))); return [v, v, 255 - v]; });
const raw = (p: Picture) => Buffer.from(p.data, 'base64');
type Motion = (t: number) => (x: number, y: number) => number;
const CASES: Record<string, Motion> = {
  'панорама на 14 точек': (t) => (x, y) => wall(x + 14 * t, y),
  'быстрая панорама на 40 точек': (t) => (x, y) => wall(x + 40 * t, y - 9 * t),
  'предмет перед стеной': (t) => (x, y) => (Math.abs(x - 200 - 24 * t) < 60 && Math.abs(y - 130 - 8 * t) < 45 ? cloth(x - 24 * t, y - 8 * t) : wall(x, y)),
  'поворот и наезд': (t) => (x, y) => { const a = 0.05 * t; const z = 1 - 0.04 * t; const [u, v] = [x - W / 2, y - H / 2]; return wall(W / 2 + (u * Math.cos(a) - v * Math.sin(a)) * z, H / 2 + (u * Math.sin(a) + v * Math.cos(a)) * z); },
};

test('оптический поток: дорисованный кадр ближе к настоящему, чем смесь', { timeout: 240_000 }, async () => {
  const bad: string[] = [];
  for (const [name, at] of Object.entries(CASES)) {
    const [a, b] = [shot(at(0)), shot(at(1))];
    for (const t of [0.5, 0.25]) {
      const truth = raw(shot(at(t)));
      const by = async (flow: boolean) => mean(await draw([{ look: {}, picture: a, next: { picture: b, weight: t, flow } }]), truth);
      const [blend, flow] = [await by(false), await by(true)];
      if (process.env.DUMP && t === 0.5) { const { writeFileSync } = await import('node:fs'); const o = await draw([{ look: {}, picture: a, next: { picture: b, weight: t, flow: true } }]); writeFileSync(`/tmp/fl-${Object.keys(CASES).indexOf(name)}.raw`, Buffer.concat([truth, o])); }
      console.log(`${name}, ${t}: смесь ${blend.toFixed(2)}, поток ${flow.toFixed(2)}`);
      if (flow > blend * 0.5) bad.push(`${name} ${t}: ${blend.toFixed(2)} и ${flow.toFixed(2)}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('поток: стоячий кадр не плывёт, склейка не превращается в кашу', { timeout: 60_000 }, async () => {
  const still = shot(wall);
  assert.ok(mean(await draw([{ look: {}, picture: still, next: { picture: { ...still, data: still.data }, weight: 0.5, flow: true } }]), raw(still)) < 0.8);
  const [a, b] = [shot(wall), shot((x, y) => 255 - cloth(y * 1.3 + 90, x))];
  const [flow, blend] = [await draw([{ look: {}, picture: a, next: { picture: b, weight: 0.5, flow: true } }]), await draw([{ look: {}, picture: a, next: { picture: b, weight: 0.5 } }])];
  assert.ok(mean(flow, blend) < 25, `склейка ${mean(flow, blend)}`);
});

test('стабилизация на картинке: сдвиг, приближение, маска едет вместе с кадром, желе выпрямляется', { timeout: 60_000 }, async () => {
  const steady = (k: number[], rolling = 0) => ({ from: 0, step: 1, aspect: W / H, rolling, k });
  const spot = picture(W, H, (x, y) => (Math.hypot(x - 300, y - 100) < 12 ? [255, 255, 255] : [0, 0, 0]));
  const center = (b: Buffer) => { let [n, sx, sy] = [0, 0, 0]; for (let i = 0; i < b.length; i += 4) if (b[i]! > 128) { n++; sx += (i / 4) % W; sy += Math.floor(i / 4 / W); } return { n, x: sx / n, y: sy / n }; };
  const near = (a: { x: number; y: number }, x: number, y: number) => assert.ok(Math.hypot(a.x - x, a.y - y) < 0.7, `${a.x.toFixed(1)} ${a.y.toFixed(1)} вместо ${x} ${y}`);
  near(center(await draw([{ look: {}, picture: spot, steady: steady([0.1, -0.05, 0, 0, 0, 0]) }])), 300 + 0.1 * H, 100 - 0.05 * H);
  const big = center(await draw([{ look: {}, picture: spot, steady: steady([0, 0, 0, Math.log(1.5), 0, 0]) }]));
  near(big, 240 + 60 * 1.5, 135 - 35 * 1.5);
  // Поворот на четверть вокруг середины.
  near(center(await draw([{ look: {}, picture: spot, steady: steady([0, 0, Math.PI / 2, 0, 0, 0]) }])), 240 + 34, 135 + 60);
  const mask = { id: 'm', kind: 'rectangle' as const, mode: 'add' as const, inverted: false, opacity: { value: 1 }, feather: { value: 0 }, expansion: { value: 0 }, params: { x: { value: 300 / W }, y: { value: 100 / H }, width: { value: 0.1 }, height: { value: 0.2 }, rotation: { value: 0 }, radius: { value: 0 } } };
  const white = picture(W, H, () => [255, 255, 255]);
  near(center(await draw([{ look: { masks: [mask] }, picture: white, steady: steady([0.1, 0.1, 0, 0, 0, 0]) }])), 300 + 0.1 * H - 0.5, 100 + 0.1 * H - 0.5);
  // Камера ехала вбок: вертикальная линия легла наискось. Строки возвращаются на место.
  const speed = 0.12;
  const leaning = picture(W, H, (x, y) => (Math.abs(x - 240 - speed * H * (y / H - 0.5)) < 4 ? [255, 255, 255] : [0, 0, 0]));
  const straight = await draw([{ look: {}, picture: leaning, steady: steady([0, 0, 0, 0, speed, 0], 1) }]);
  for (const y of [15, 135, 255]) { let [n, s] = [0, 0]; for (let x = 0; x < W; x++) if (straight[(y * W + x) * 4]! > 128) { n++; s += x; } assert.ok(Math.abs(s / n - 240) < 1, `строка ${y}: ${s / n}`); }
});

test('Chrome удалил кадр по дороге в видеокарту: картинка та же, ошибки нет', { timeout: 60_000 }, async () => {
  const [a, b] = [shot(wall), shot((x, y) => wall(x + 14, y))];
  const past = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [80_000 - n * 8000, shot((x, y) => wall(x - 9 * n, y))]));
  const layers = () => [{ look: { effects: [effect('echo')] }, picture: a, past }, { look: { motion: {}, opacity: { value: 0.5 } }, picture: a, next: { picture: b, weight: 0.5, flow: true } }];
  const good = await draw(layers());
  // Портим по очереди: один прошлый кадр, все прошлые и сами картинки.
  for (const lose of [1, 7, 20]) {
    await call('open', { width: W, height: H, alpha: false, copy: false });
    const got = await draw(layers(), 80_000, [W, H], { lose });
    assert.ok(mean(got, good) < 0.5, `испорчено ${lose}: ${mean(got, good)}`);
  }
});
