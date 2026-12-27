import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MixEngine, downmix } from '../src/dsp/mix.ts';

const RATE = 48_000;
const v = (value, keys) => ({ value, ...(keys ? { keys: keys.map(([t, x]) => ({ t: t * 240_000, v: x, interp: 'linear' })) } : {}) });
const strip = (id, more = {}) => ({ id, muted: false, gain: v(1), pan: v(0), effects: [], sends: [], out: 'master', ...more });
const fx = (type, params = {}) => ({ id: type, type, version: 1, enabled: true, maskIds: [], seed: 7, params: Object.fromEntries(Object.entries(params).map(([k, value]) => [k, { value }])) });
const src = (l, r = l) => () => async (from, count) => [l, r].map((f) => Float32Array.from({ length: count }, (_, i) => (from + i < 0 ? 0 : f(from + i))));
const engine = (tracks, more = {}, inputs = {}) => new MixEngine({ wide: false, tracks, buses: [], master: strip('master', { out: '' }), ...more }, new Map(Object.entries(inputs)), new Map());
const one = src(() => 0.25);
const tone = (i) => 0.3 * Math.sin(i * 0.031) * (0.6 + 0.4 * Math.sin(i / 5000));
const gap = (a, b, from = 0) => { let m = 0; for (let i = from; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return 20 * Math.log10(m || 1e-12); };
const near = (a, b, e = 1e-5) => assert.ok(Math.abs(a - b) < e, `${a} вместо ${b}`);

test('ручки, mute и мастер', async () => {
  const e = engine([strip('a', { gain: v(0.5) }), strip('b'), strip('c', { muted: true })], { master: strip('master', { gain: v(0.8), out: '' }) }, { a: one, b: one, c: one });
  const [l] = await e.read(0, 1000);
  near(l[500], (0.25 * 0.5 + 0.25) * 0.8);
});
test('панорама не меняет мощность', async () => {
  for (const p of [-1, -0.5, 0.3, 1]) {
    const [l, r] = await engine([strip('a', { pan: v(p) })], {}, { a: src((i) => Math.sin(i * 0.05), (i) => Math.cos(i * 0.05)) }).read(0, RATE);
    let s = 0; for (let i = 0; i < RATE; i++) s += l[i] ** 2 + r[i] ** 2;
    near(s / RATE, 1, 0.01);
  }
});
test('посылы до и после ручки, субмикс в субмикс', async () => {
  const bus = (id, more) => strip(id, more);
  const e = engine([strip('a', { gain: v(0.5), sends: [{ to: 'x', gain: v(1), pre: true }, { to: 'y', gain: v(0.5), pre: false }] })], { buses: [bus('x', { out: 'y', gain: v(0.5) }), bus('y')] }, { a: one });
  const [l] = await e.read(0, 2000);
  // прямой 0.125 + (x: 0.25·0.5) + (y: 0.125·0.5)
  near(l[1500], 0.125 + 0.125 + 0.0625);
});
test('автоматизация идёт по ключам, рука важнее ключей', async () => {
  const e = engine([strip('a', { gain: v(0, [[0, 0], [1, 1]]) })], {}, { a: one });
  near((await e.read(0, RATE))[0][24_000], 0.125, 1e-3);
  e.held.set('a/gain', 0.5);
  near((await e.read(0, 1000))[0][10], 0.125);
});
test('задержка эффектов скомпенсирована: чистка голоса, лимитер и субмикс не сдвигают звук', async () => {
  const quiet = [fx('voiceClean', { strength: 0 }), fx('limiter', { ceiling: 0 })];
  const e = engine([strip('a', { effects: quiet }), strip('b', { out: 'g' })], { buses: [strip('g', { effects: quiet })], master: strip('master', { out: '', effects: [fx('limiter', { ceiling: 0 })] }) }, { a: src(tone), b: src((i) => -tone(i)) });
  const [l] = await e.read(0, 2 * RATE);
  assert.ok(gap(l, new Float32Array(l.length), 4800) < -80, `${gap(l, new Float32Array(l.length), 4800)}`);
});
test('кусками любой длины и с середины звук тот же', async () => {
  const make = () => engine([strip('a', { effects: [fx('compressor'), fx('multiband')], gain: v(1, [[0, 1], [2, 0.3]]), sends: [{ to: 'g', gain: v(0.4), pre: false }] })], { buses: [strip('g', { effects: [fx('eq', { b3gain: 6 })] })] }, { a: src(tone) });
  const all = (await make().read(0, 2 * RATE))[0];
  const e = make();
  const parts = new Float32Array(2 * RATE);
  for (let i = 0, k = 0; i < parts.length; k++) { const n = Math.min(parts.length - i, [128, 1000, 7777, 48_001][k % 4]); parts.set((await e.read(i, n))[0], i); i += n; }
  assert.ok(gap(all, parts) < -120, `${gap(all, parts)}`);
  const late = (await make().read(RATE, RATE))[0];
  assert.ok(gap(late, all.subarray(RATE)) < -60);
});
test('5.1: центр, тылы, сабвуфер, сведение в стерео', async () => {
  const at = async (more) => { const x = await engine([strip('a', more)], { wide: true }, { a: src((i) => 0.4 * Math.sin((i * 2 * Math.PI * 60) / RATE)) }).read(0, RATE); assert.equal(x.length, 6); return x.map((c) => Math.sqrt(c.subarray(RATE / 2).reduce((s, w) => s + w * w, 0) / (RATE / 2))); };
  const whole = 0.4 / Math.SQRT2;
  const front = await at({});
  near(front[0], whole, 1e-3); near(front[1], whole, 1e-3); near(front[2] + front[3] + front[4] + front[5], 0);
  const back = await at({ depth: v(1) });
  near(back[4], whole, 1e-3); near(back[0], 0);
  const mid = await at({ center: v(1) });
  near(mid[2], whole * Math.SQRT2, 1e-3); near(mid[0], 0);
  const low = await at({ lfe: v(1) });
  assert.ok(low[3] > whole * 0.8, `${low}`);
  // Центр и тыл в стерео не теряются.
  const [l] = downmix([0, 0, 1, 1, 0, 0].map((x) => Float32Array.of(x)));
  near(l[0], Math.SQRT1_2);
});
test('сабвуфер не портится от посылов и повторного чтения', async () => {
  const make = (sends) => engine([strip('a', { lfe: v(1), sends })], { wide: true, buses: [strip('g', { gain: v(0) })] }, { a: src(tone) });
  const clean = (await make([]).read(0, RATE))[3];
  const e = make([{ to: 'g', gain: v(1), pre: false }]);
  await e.read(0, RATE / 2);
  await e.read(0, RATE / 2);
  const got = (await e.read(RATE / 2, RATE / 2))[3];
  assert.ok(gap(got, clean.subarray(RATE / 2)) < -90, `${gap(got, clean.subarray(RATE / 2))}`);
});
