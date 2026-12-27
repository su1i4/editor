import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LOG_PROFILES } from '@editor/schema';
import { at, draw, effect, mean, picture } from './bench.js';

const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const enc = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
function lab(rgb: readonly number[]): [number, number, number] {
  const [r, g, b] = rgb as [number, number, number];
  const xyz = [(0.4123908 * r + 0.3575843 * g + 0.1804808 * b) / 0.9504559, 0.212639 * r + 0.7151687 * g + 0.0721923 * b, (0.0193308 * r + 0.1191948 * g + 0.9505322 * b) / 1.0890578];
  const [x, y, z] = xyz.map((t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116)) as [number, number, number];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
/** ΔE2000 по статье Шармы. */
function delta(p: readonly number[], q: readonly number[]): number {
  const [l1, a1, b1] = lab(p); const [l2, a2, b2] = lab(q);
  const rad = Math.PI / 180;
  const c = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 0.5 * (1 - Math.sqrt(c ** 7 / (c ** 7 + 25 ** 7)));
  const [x1, x2] = [a1 * (1 + g), a2 * (1 + g)];
  const [c1, c2] = [Math.hypot(x1, b1), Math.hypot(x2, b2)];
  const hue = (b: number, a: number) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) / rad + 360) % 360);
  const [h1, h2] = [hue(b1, x1), hue(b2, x2)];
  let dh = h2 - h1;
  if (c1 * c2 === 0) dh = 0; else if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh / 2) * rad);
  const L = (l1 + l2) / 2; const C = (c1 + c2) / 2;
  const H = c1 * c2 === 0 ? h1 + h2 : Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;
  const T = 1 - 0.17 * Math.cos((H - 30) * rad) + 0.24 * Math.cos(2 * H * rad) + 0.32 * Math.cos((3 * H + 6) * rad) - 0.2 * Math.cos((4 * H - 63) * rad);
  const sl = 1 + (0.015 * (L - 50) ** 2) / Math.sqrt(20 + (L - 50) ** 2); const sc = 1 + 0.045 * C; const sh = 1 + 0.015 * C * T;
  const rt = -Math.sin(60 * Math.exp(-(((H - 275) / 25) ** 2)) * rad) * 2 * Math.sqrt(C ** 7 / (C ** 7 + 25 ** 7));
  const [u, v, w] = [(l2 - l1) / sl, (c2 - c1) / sc, dH / sh];
  return Math.sqrt(u * u + v * v + w * w + rt * v * w);
}

/** Эталон посчитан библиотекой colour-science: tools/log-reference.py. */
const reference = JSON.parse(readFileSync(new URL('../../test/log-reference.json', import.meta.url), 'utf8')) as Record<string, { input: number[][]; linear: number[][] }>;

test('Log-профили: шахматка ColorChecker не дальше ΔE2000 = 1 от эталона (раздел 9)', async () => {
  const worst: string[] = [];
  for (const profile of LOG_PROFILES) {
    const { input, linear } = reference[profile]!;
    const src = picture(24 * 20, 270, (x) => input[Math.floor(x / 20)]!);
    const out = await draw([{ picture: src, look: { effects: [effect('log', { profile })], motion: { fit: 'stretch' } } }]);
    const d = linear.map((want, i) => delta(want.map((v) => Math.min(1, Math.max(0, v))), at(out, i * 20 + 10, 135).map((v) => lin(v / 255))));
    const top = Math.max(...d);
    worst.push(`${profile} ${top.toFixed(2)}`);
    assert.ok(top <= 1, `${profile}: ΔE ${top.toFixed(2)} у поля ${d.indexOf(top)}: ${at(out, d.indexOf(top) * 20 + 10, 135)}, ждали ${linear[d.indexOf(top)]!.map((v) => Math.round(enc(Math.max(0, v)) * 255))}`);
  }
  console.log(`# наибольшая ΔE2000: ${worst.join(', ')}`);
});

const gradient = picture(480, 270, (x, y) => { const h = (x / 480) * 6; const k = (n: number) => { const t = (n + h) % 6; return Math.max(0, Math.min(1, Math.abs(t - 3) - 1)); }; const s = 1 - y / 270; const v = 200; return [k(0), k(4), k(2)].map((c) => v * (1 - s + s * c)); });
const show = (e: ReturnType<typeof effect>) => draw([{ picture: gradient, look: { effects: [e] } }]);

test('кривые HSL и колёса: без правки ничего не меняют, правка трогает только своё', async () => {
  const plain = await draw([{ picture: gradient, look: {} }]);
  for (const type of ['hslCurves', 'wheels']) assert.ok(mean(plain, await show(effect(type))) < 0.6, `${type} сам по себе меняет картинку`);
  // Красному (тон 0) убираем насыщенность: красный сереет, голубой остаётся.
  const dull = [{ x: 0, y: 0.5 }, { x: 0.02, y: 0 }, { x: 0.12, y: 0.5 }, { x: 0.88, y: 0.5 }, { x: 0.98, y: 0 }, { x: 1, y: 0.5 }];
  const r = await show(effect('hslCurves', { hueSat: dull }));
  const chroma = (p: number[]) => Math.max(...p) - Math.min(...p);
  assert.ok(chroma(at(r, 2, 40)) < 0.25 * chroma(at(plain, 2, 40)), `красный ${at(r, 2, 40)}`);
  assert.ok(Math.abs(chroma(at(r, 240, 40)) - chroma(at(plain, 240, 40))) < 4, `голубой ${at(r, 240, 40)}`);
  // Тон по кругу: шва на красном нет.
  const spin = await show(effect('hslCurves', { hueHue: [{ x: 0, y: 0.5 }, { x: 0.5, y: 0.75 }, { x: 1, y: 0.5 }] }));
  assert.ok(at(spin, 0, 40).every((v, i) => Math.abs(v - at(spin, 479, 40)[i]!) < 8), `${at(spin, 0, 40)} и ${at(spin, 479, 40)}`);
  const grey = picture(480, 270, (x) => Array(3).fill((x / 480) * 255));
  const run = (p: object) => draw([{ picture: grey, look: { effects: [effect('wheels', p as never)] } }]);
  const base = await run({});
  const spots = [24, 240, 456];
  for (const mode of ['lgg', 'log']) {
    const low = await run({ mode, shadowsLevel: 60 }); const top = await run({ mode, highlightsLevel: -40 });
    const by = (b: Buffer) => spots.map((x) => Math.abs(at(b, x, 100)[0]! - at(base, x, 100)[0]!));
    const [a, b] = [by(low), by(top)];
    assert.ok(a[0]! > 25 && a[2]! < a[0]! * 0.35, `${mode} тени: ${a}`);
    assert.ok(b[2]! > 20 && b[0]! < b[2]! * 0.25, `${mode} света: ${b}`);
  }
  // Колесо, сдвинутое к красному, красит серое в красный.
  const [red, green] = at(await run({ mids: { x: 0.8, y: 0.5 } }), 240, 100) as [number, number];
  assert.ok(red > green + 30, `${red} ${green}`);
});

test('вторичная коррекция: меняется только выбранный цвет, матте видно', async () => {
  const plain = await draw([{ picture: gradient, look: {} }]);
  const pick = { hue: 120, hueWidth: 40, hueSoft: 10, satLow: 30, blur: 0 };
  const out = await show(effect('secondary', { ...pick, hueShift: 120 }));
  const x = 160; // зелёный
  assert.ok(at(plain, x, 20)[1]! > 150 && at(out, x, 20)[2]! > 150 && at(out, x, 20)[1]! < 90, `зелёный стал ${at(out, x, 20)}`);
  assert.ok(at(out, 2, 20).every((v, i) => Math.abs(v - at(plain, 2, 20)[i]!) <= 2), 'красный не тронут');
  const matte = await show(effect('secondary', { ...pick, matte: true }));
  assert.ok(Math.max(...at(matte, 2, 20)) < 45 && at(matte, x, 20)[1]! > 150);
});
