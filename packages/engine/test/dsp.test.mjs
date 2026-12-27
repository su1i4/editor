import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SOUND_EFFECT_TYPES, SOUND_EFFECTS, SOUND_PRESETS } from '@editor/schema';
import { Chain } from '../src/dsp/chain.ts';
import { biquad, responseDb } from '../src/dsp/filters.ts';
import { Convolver, HALF } from '../src/dsp/fft.ts';
import { roomImpulse } from '../src/dsp/units.ts';
import { LoudnessMeter } from '../src/loudness.ts';
import { pitched, Stretch } from '../src/stretch.mjs';

const RATE = 48_000;
const sine = (f, a = 0.5) => (i) => a * Math.sin((2 * Math.PI * f * i) / RATE);
const source = (l, r = l) => async (from, count) => [l, r].map((f) => Float32Array.from({ length: count }, (_, i) => (from + i < 0 ? 0 : f(from + i))));
const fx = (type, params = {}, more = {}) => ({ id: type, type, version: 1, enabled: true, maskIds: [], seed: 7, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'object' ? v : { value: v }])), ...more });
const chain = (src, effects, more = {}) => new Chain(src, { effects, pan: { value: 0 }, ...more }, new Map());
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)); };
const db = (x) => 20 * Math.log10(Math.max(1e-9, x));
const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** Насколько изменился тон частоты f после эффектов. */
const change = async (f, effects, a = 0.3) => { const [l] = await chain(source(sine(f, a)), effects).render(0, RATE); return db(rms(l, RATE / 2) / (a / Math.SQRT2)); };
const speech = (i) => Math.sin(i * 0.031) * 0.3 * (0.5 + 0.5 * Math.sin(i / 9000)) + 0.1 * Math.sin(i * 0.21) + 0.05 * Math.sin(i * 0.77);

test('фильтры: подъём и срез там, где обещает график', async () => {
  const eq = fx('eq', { b3type: 'bell', b3freq: 1000, b3gain: 12, b3q: 1, b7type: 'highshelf', b7freq: 8000, b7gain: -6 });
  assert.ok(Math.abs((await change(1000, [eq])) - 12) < 0.4);
  assert.ok(Math.abs((await change(60, [eq])) - 0) < 0.4);
  assert.ok(Math.abs((await change(18_000, [eq])) + 6) < 0.6);
  assert.ok(Math.abs(responseDb(biquad('bell', 1000, 1, 12), 1000) - 12) < 0.01);
  for (const [slope, want] of [['12', -12], ['24', -24], ['48', -48]]) assert.ok(Math.abs((await change(500, [fx('highpass', { freq: 1000, slope })])) - want) < 2.2, slope);
  assert.ok((await change(8000, [fx('lowpass', { freq: 1000, slope: '24' })])) < -60);
  assert.ok((await change(1000, [fx('notch', { freq: 1000 })])) < -40);
  assert.ok((await change(50, [fx('dehum')])) < -40 && (await change(150, [fx('dehum')])) < -35 && Math.abs(await change(1000, [fx('dehum')])) < 0.5);
});

test('динамика: уровень на выходе как по формуле, лимитер не пропускает пики и между сэмплами', async () => {
  // Тон 0 дБFS, порог −20, 4 к 1: наверху остаётся −15.
  const out = await change(1000, [fx('compressor', { threshold: -20, ratio: 4, knee: 0, attack: 1, release: 500, makeup: 0 })], 1);
  assert.ok(Math.abs(out + 15) < 1, `компрессор ${out}`);
  assert.ok(Math.abs(await change(1000, [fx('compressor', { threshold: -20 })], 0.02)) < 0.1, 'ниже порога не трогает');
  const loud = (i) => (i % 20_000 < 40 ? 1.8 : 0.4) * Math.sin(i * 0.8);
  for (const ceiling of [-1, -6]) {
    const [l] = await chain(source(loud), [fx('limiter', { ceiling, gain: 6 })]).render(0, 2 * RATE);
    assert.ok(db(peak(l)) <= ceiling + 0.01, `лимитер ${db(peak(l))}`);
    const m = new LoudnessMeter(); m.push([l, l]);
    assert.ok(m.peakDb <= ceiling + 0.35, `между сэмплами ${m.peakDb}`);
  }
  // Лимитер смотрит вперёд, но звук из-за этого не опаздывает.
  const click = (i) => (i === 10_000 ? 0.5 : 0);
  const [c] = await chain(source(click), [fx('limiter')]).render(0, RATE);
  assert.equal(c.findIndex((v) => Math.abs(v) > 0.2), 10_000);
  const [h] = await chain(source(click), [fx('limiter'), fx('impulse', { mix: 0 }), fx('limiter')]).render(0, RATE);
  assert.equal(h.findIndex((v) => Math.abs(v) > 0.2), 10_000, 'задержки цепочки сложились и вычлись');
  const halves = (i) => sine(500, i < RATE ? 0.5 : 0.001)(i);
  const [g] = await chain(source(halves), [fx('gate', { release: 20 })]).render(0, 2 * RATE);
  assert.ok(db(rms(g, 1000, RATE - 1000)) > -10 && db(rms(g, 1.6 * RATE)) < -110);
  const [x] = await chain(source(halves), [fx('expander', { threshold: -40, ratio: 2, range: -60 })]).render(0, 2 * RATE);
  assert.ok(Math.abs(db(rms(x, 1.7 * RATE) / rms(Float32Array.from({ length: 1000 }, (_, i) => sine(500, 0.001)(i)))) + 20) < 3);
  assert.ok((await change(8000, [fx('deesser', { threshold: -40, strength: 100 })])) < -6 && Math.abs(await change(300, [fx('deesser', { threshold: -40, strength: 100 })])) < 0.6);
});

test('пространство: хвост гаснет за своё время, эхо приходит вовремя, моно остаётся моно', async () => {
  const click = source((i) => (i < 200 ? 0.8 * Math.sin(i) : 0));
  for (const type of ['reverb', 'impulse']) {
    const [l, r] = await chain(click, [fx(type, { mix: 100, ...(type === 'reverb' ? { decay: 1 } : { space: 'room' }) })]).render(0, 3 * RATE);
    const early = db(rms(l, 0.05 * RATE, 0.15 * RATE));
    assert.ok(early > -45, `${type}: ${early}`);
    assert.ok(db(rms(l, 1.6 * RATE, 1.8 * RATE)) < early - 45, `${type}: хвост ${db(rms(l, 1.6 * RATE, 1.8 * RATE))} против ${early}`);
    assert.ok(peak(l.map((v, i) => v - r[i])) > 1e-4, `${type}: стерео`);
  }
  const [e] = await chain(source((i) => (i === 0 ? 1 : 0)), [fx('repeat', { time: 250, feedback: 50, tone: 20_000, mix: 50 })]).render(0, RATE);
  assert.ok(e[12_000] > 0.3 && Math.abs(e[11_000]) < 1e-4 && e[24_000] > 0.05 && e[24_000] < e[12_000]);
  const [a, b] = await chain(source((i) => (i === 100 ? 1 : 0)), [fx('delay', { left: 0, right: 10 })]).render(0, RATE);
  assert.deepEqual([a.indexOf(1), b.indexOf(1)], [100, 580]);
  const [m1, m2] = await chain(source(sine(700), sine(900)), [fx('widen', { width: 0, mono: 0 })]).render(0, 5000);
  assert.ok(peak(m1.map((v, i) => v - m2[i])) < 1e-6);
  // Свёртка сверяется с прямым счётом.
  const [hl] = [Float32Array.from({ length: 2500 }, (_, i) => Math.sin(i * i) * Math.exp(-i / 600))];
  const x = Float32Array.from({ length: 6000 }, (_, i) => speech(i));
  const [ol, or] = [new Float32Array(6000), new Float32Array(6000)];
  new Convolver(hl, hl.map((v) => v / 2)).run(x, x, ol, or, 0, 6000);
  for (const i of [HALF, 3000, 5999]) { let want = 0; for (let k = 0; k < hl.length && k <= i - HALF; k++) want += hl[k] * x[i - HALF - k]; assert.ok(Math.abs(ol[i] - want) < 1e-4 && Math.abs(or[i] - want / 2) < 1e-4, `${ol[i]} ${want}`); }
  assert.ok(Math.abs(rms(roomImpulse('hall')[0]) ** 2 * roomImpulse('hall')[0].length - 1) < 0.2);
});

test('каждый эффект: меняет звук, не взрывается, повторяется точь-в-точь, с середины звучит так же', { timeout: 120_000 }, async () => {
  const src = source(speech, (i) => speech(i + 300));
  const params = { eq: { b3gain: 9 }, widen: { width: 160, mono: 0 }, dehum: { harmonics: 10 }, gate: { threshold: -9, hold: 0 }, expander: { threshold: -15 }, deesser: { threshold: -50 }, limiter: { ceiling: -12 }, lowpass: { freq: 600 }, highpass: { freq: 500 }, notch: { freq: 1600, q: 2 }, reverb: { decay: 0.8 } };
  const plain = await src(0, 6 * RATE);
  for (const type of SOUND_EFFECT_TYPES) {
    const e = [fx(type, params[type])];
    const [one, two] = [await chain(src, e).render(0, 6 * RATE), chain(src, e)];
    assert.ok(one.every((c) => c.every(Number.isFinite)) && peak(one[0]) < 4, `${type}: ${peak(one[0])}`);
    assert.ok(db(Math.max(...[0, 1].map((c) => rms(one[c].map((v, i) => v - plain[c][i]))))) > -60, `${type}: ничего не меняет`);
    // Экспорт идёт кусками, прослушивание другими кусками: разность обязана быть тише −90 дБ (раздел 12).
    const parts = [];
    for (let at = 0; at < 6 * RATE;) { const n = Math.min(6 * RATE - at, 24_000 + (at % 7) * 311); parts.push(...(await two.render(at, n))[0]); at += n; }
    assert.ok(db(peak(one[0].map((v, i) => v - parts[i]))) < -90, `${type}: куски расходятся ${db(peak(one[0].map((v, i) => v - parts[i])))}`);
    if (['noise', 'robot', 'wobble'].includes(type)) continue; // у этих своя фаза, она зависит от начала
    const [late] = await chain(src, e).render(4 * RATE, RATE);
    const off = db(rms(late.map((v, i) => v - one[0][4 * RATE + i])));
    assert.ok(off < -60, `${type}: с середины иначе ${off}`);
  }
});

test('готовые звучания собираются и слышны', async () => {
  for (const [name, list] of Object.entries(SOUND_PRESETS)) {
    for (const [type, p] of list) for (const k of Object.keys(p)) assert.ok(SOUND_EFFECTS[type].params[k], `${name}: ${type}.${k}`);
    const [l] = await chain(source(speech), list.map(([t, p]) => fx(t, p))).render(0, 2 * RATE);
    const level = db(rms(l, RATE / 2));
    assert.ok(level > -40 && level < -3 && peak(l) < 1.6, `${name}: ${level}, пик ${peak(l)}`);
  }
});

test('каналы, панорама, ключи громкости и сила эффекта', async () => {
  const src = source(sine(400, 0.4), sine(600, 0.2));
  const run = async (more, effects = []) => chain(src, effects, more).render(0, RATE);
  const [l0, r0] = await src(0, RATE);
  const near = (a, b) => peak(a.map((v, i) => v - b[i])) < 1e-6;
  let [l, r] = await run({ channels: 'left' }); assert.ok(near(l, l0) && near(r, l0));
  [l, r] = await run({ channels: 'swap' }); assert.ok(near(l, r0) && near(r, l0));
  [l, r] = await run({ channels: 'mono' }); assert.ok(near(l, r) && near(l, l0.map((v, i) => (v + r0[i]) / 2)));
  [l, r] = await run({ pan: { value: -1 } }); assert.ok(peak(r) < 1e-6 && near(l, l0.map((v, i) => v + r0[i])));
  [l] = await run({ gain: { value: 1, keys: [{ t: 0, v: 0, interp: 'linear' }, { t: 240_000, v: 1, interp: 'linear' }] } });
  assert.ok(Math.abs(l[24_030] / l0[24_030] - 0.5) < 0.01 && Math.abs(l[0]) < 1e-6);
  [l] = await run({}, [fx('lowpass', { freq: 100 }, { amount: { value: 0 } })]); assert.ok(near(l, l0));
});

test('высота: скорость та же, тон сдвинут на полутона', async () => {
  const power = (x, f) => { let [a, b] = [0, 0]; x.forEach((v, i) => { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / x.length); a += v * w * Math.cos((2 * Math.PI * f * i) / RATE); b += v * w * Math.sin((2 * Math.PI * f * i) / RATE); }); return (4 * Math.hypot(a, b)) / x.length; };
  const src = source(sine(440, 0.4));
  for (const st of [-12, -5, 3, 7, 12]) {
    const want = 440 * 2 ** (st / 12);
    const [x] = await pitched(src, (t) => t, st, true).render(0, RATE);
    assert.ok(Math.abs(power(x, want) - 0.4) < 0.06, `${st}: ${power(x, want)}`);
  }
  const [fast] = await pitched(src, (t) => t * 2, 12, false).render(0, RATE);
  assert.ok(power(fast, 1760) > 0.3, 'скорость и сдвиг складываются');
  void Stretch;
});

test('измерители: эталонный тон, пик между сэмплами, моментальная и короткая', () => {
  // Тон 1 кГц −23 дБFS в обоих каналах это −23 LUFS (EBU Tech 3341).
  const m = new LoudnessMeter();
  const x = Float32Array.from({ length: 5 * RATE }, (_, i) => sine(1000, 10 ** (-23 / 20))(i));
  m.push([x, x]);
  for (const k of ['integrated', 'short', 'momentary']) assert.ok(Math.abs(m[k] + 23) < 0.1, `${k} ${m[k]}`);
  const t = new LoudnessMeter();
  // Четверть частоты со сдвигом 45°: сэмплы до 0,707, а сама волна до единицы.
  const y = Float32Array.from({ length: RATE }, (_, i) => Math.sin((Math.PI / 2) * i + Math.PI / 4));
  t.push([y, y]);
  assert.ok(Math.abs(t.peak - Math.SQRT1_2) < 1e-6 && Math.abs(t.truePeak - 1) < 0.03, `true peak ${t.truePeak}`);
});

test('измеритель громкости не растёт со временем', async () => {
  const { LoudnessMeter } = await import('../src/loudness.ts');
  const m = new LoudnessMeter();
  const x = Float32Array.from({ length: 48_000 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / 48_000));
  for (let i = 0; i < 20; i++) m.push([x, x]);
  const [size, level] = [m.steps.length, m.integrated];
  for (let i = 0; i < 40; i++) m.push([x, x]);
  assert.equal(m.steps.length, size);
  assert.ok(Math.abs(m.integrated - level) < 0.02);
  assert.ok(Math.abs(level + 20) < 0.2, `тон −20 дБ в двух каналах: ${level}`);
});
