import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chain } from '../src/dsp/chain.ts';

const RATE = 48_000;
const source = (l, r = l) => async (from, count) => [l, r].map((f) => Float32Array.from({ length: count }, (_, i) => (from + i < 0 ? 0 : f(from + i))));
const fx = (type, params = {}) => ({ id: type, type, version: 1, enabled: true, maskIds: [], seed: 7, params: Object.fromEntries(Object.entries(params).map(([k, value]) => [k, { value }])) });
const run = async (src, effects, seconds) => (await new Chain(src, { effects, pan: { value: 0 } }, new Map()).render(0, seconds * RATE))[0];
const rms = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)); };
const db = (x) => 20 * Math.log10(Math.max(1e-9, x));
const rnd = (seed) => { let s = seed; return Float32Array.from({ length: 10 * RATE }, () => { s = (s * 48271) % 2147483647; return s / 1073741823.5 - 1; }); };
const hiss = rnd(11);
/** Слоги по 0,25 с с гармониками и паузами по 0,2 с, а раз в три секунды долгая пауза. */
const talking = (i) => { const t = i / RATE; return t % 3 < 2.4 && t % 0.45 < 0.25; };
const voice = (i) => { if (!talking(i)) return 0; const t = i / RATE; const e = Math.sin((Math.PI * (t % 0.45)) / 0.25); let v = 0; for (let h = 1; h < 14; h++) v += Math.sin(2 * Math.PI * (130 + 12 * Math.sin(t * 3)) * h * t) / h; return 0.16 * e * v; };
const near = (f) => (x, from, to) => { const out = []; for (let i = from; i < to; i++) if (f(i)) out.push(x[i]); return rms(out, 0, out.length); };
const said = near((i) => talking(i) && (i / RATE) % 0.45 > 0.06 && (i / RATE) % 0.45 < 0.19);
const quiet = near((i) => (i / RATE) % 3 > 2.55 && (i / RATE) % 3 < 2.95);

test('спектральные эффекты с силой ноль возвращают исходник', async () => {
  for (const type of ['voiceClean', 'dereverb']) {
    const out = await run(source(voice), [fx(type, { strength: 0 })], 2);
    let worst = 0;
    for (let i = 3000; i < 2 * RATE; i++) worst = Math.max(worst, Math.abs(out[i] - voice(i)));
    assert.ok(db(worst) < -90, `${type}: ${db(worst)}`);
  }
});

test('шум голоса: в паузах тихо, сам голос почти не тронут', async () => {
  const dirty = (i) => voice(i) + 0.012 * hiss[i % hiss.length];
  const out = await run(source(dirty), [fx('voiceClean', { strength: 80, floor: -30 })], 9);
  const raw = Float32Array.from({ length: 9 * RATE }, (_, i) => dirty(i));
  const [a, b] = [3 * RATE, 9 * RATE];
  const drop = db(quiet(raw, a, b)) - db(quiet(out, a, b));
  const loss = db(said(raw, a, b)) - db(said(out, a, b));
  assert.ok(drop > 14, `шум в паузах тише на ${drop.toFixed(1)} дБ`);
  assert.ok(Math.abs(loss) < 1, `голос изменился на ${loss.toFixed(2)} дБ`);
  // Ошибка против чистого голоса.
  const err = (x) => { let s = 0; for (let i = a; i < b; i++) s += (x[i] - voice(i)) ** 2; return Math.sqrt(s / (b - a)); };
  assert.ok(db(err(raw)) - db(err(out)) > 4, `ошибка меньше на ${(db(err(raw)) - db(err(out))).toFixed(1)} дБ`);
});

test('эхо комнаты: хвосты короче, слоги на месте', async () => {
  const room = [fx('reverb', { size: 50, decay: 0.8, mix: 45, predelay: 10 })];
  const wet = await run(source(voice), room, 9);
  const out = await run(source(voice), [...room, fx('dereverb', { strength: 80, tail: 0.8 })], 9);
  const gaps = near((i) => (i / RATE) % 3 < 2.4 && (i / RATE) % 0.45 > 0.32);
  const [a, b] = [2 * RATE, 9 * RATE];
  const drop = db(gaps(wet, a, b)) - db(gaps(out, a, b));
  const loss = db(said(wet, a, b)) - db(said(out, a, b));
  assert.ok(drop > 5, `хвост тише на ${drop.toFixed(1)} дБ`);
  assert.ok(loss < 2.5 && drop > loss + 3.5, `слоги тише на ${loss.toFixed(1)} дБ`);
});

test('три полосы: без сжатия ровно, каждая жмёт только своё', async () => {
  const level = async (f, params, a = 0.3) => { const x = await run(source((i) => a * Math.sin((2 * Math.PI * f * i) / RATE)), [fx('multiband', params)], 1); return db(rms(x, RATE / 2, RATE)) - db(a / Math.SQRT2); };
  const off = { lowRatio: 1, midRatio: 1, highRatio: 1 };
  for (const f of [40, 180, 400, 1500, 3500, 9000]) assert.ok(Math.abs(await level(f, off)) < 0.15, `${f} Гц: ${await level(f, off)}`);
  const bass = { ...off, lowRatio: 10, lowThreshold: -30 };
  assert.ok((await level(60, bass, 0.5)) < -15);
  assert.ok(Math.abs(await level(1500, bass, 0.5)) < 0.3 && Math.abs(await level(9000, bass, 0.5)) < 0.3);
  assert.ok(Math.abs((await level(9000, { ...off, highGain: 6 })) - 6) < 0.4);
});

test('улучшение голоса: тихие и громкие слова ближе, верх яснее', async () => {
  const uneven = (i) => voice(i) * ((i / RATE) % 6 < 3 ? 1 : 0.25);
  const out = await run(source(uneven), [fx('enhance', { clarity: 0, warmth: 0, level: 80, deess: 0 })], 9);
  const step = (x) => db(said(x, 0, 3 * RATE)) - db(said(x, 3 * RATE, 6 * RATE));
  assert.ok(step(out) < 12 - 3.5, `разница ${step(out).toFixed(1)} вместо 12 дБ`);
});
