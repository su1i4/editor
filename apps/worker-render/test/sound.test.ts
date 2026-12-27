import { call } from './bench.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toDb, type Effect } from '@editor/schema';
import { newEffect, soundPreset } from '@editor/timeline';

const RATE = 48_000;
/** Похоже на речь: тон с огибающей, паузы и щелчки. */
function wav(seconds: number, f: (i: number, c: number) => number): string {
  const n = seconds * RATE;
  const b = Buffer.alloc(44 + n * 8);
  b.write('RIFF'); b.writeUInt32LE(36 + n * 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 8, 28); b.writeUInt16LE(8, 32); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(n * 8, 40);
  for (let i = 0; i < n; i++) for (let c = 0; c < 2; c++) b.writeFloatLE(f(i, c), 44 + i * 8 + c * 4);
  return b.toString('base64');
}
const talk = wav(12, (i, c) => (Math.sin(i / 14_000) > -0.4 ? 0.35 : 0) * Math.sin(i * (0.03 + c * 0.004)) * (0.6 + 0.4 * Math.sin(i / 2100)) + (i % 31_000 < 60 ? 0.3 * Math.sin(i) : 0));
const fx = (type: string, params: Record<string, unknown> = {}): Effect => { const e = newEffect(type, type, 9); return { ...e, params: { ...e.params, ...Object.fromEntries(Object.entries(params).map(([k, value]) => [k, { value }])) } }; };
const floats = (s: string) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
type Both = { live: string[]; made: string[]; meters: { integrated: number | null; truePeak: number } };
const run = async (o: object) => { const r = await call<Both>('sound', { files: { a: talk }, ...o }); const made = r.made.map(floats); return { live: r.live.map((x, c) => align(floats(x), made[c]!)), made, meters: r.meters }; };
const gap = (a: Float32Array, b: Float32Array, from = 0, to = a.length) => { let m = 0; for (let i = from; i < to; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!)); return toDb(m); };
/** Прослушивание снимает воркер, и номер самого первого куска он иногда называет с ошибкой в кусок-другой. */
const align = (live: Float32Array, made: Float32Array) => [0, -128, 128, -256, 256].map((d) => Float32Array.from(made, (_, i) => live[i + d] ?? 0)).sort((a, b) => gap(a, made, 9600, 60_000) - gap(b, made, 9600, 60_000))[0]!;
const top = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const T = 240_000;
const clip = (more: object) => ({ id: 'c', sourceId: 'a', start: 0, duration: 7 * T, sourceIn: T / 2, gain: 0.9, fadeIn: 0, fadeOut: 0, keepPitch: true, ...more });

test('экспорт совпадает с прослушиванием: разница тише −90 дБ (раздел 12)', { timeout: 120_000 }, async () => {
  const keys = (v: number[]) => ({ value: v[0], keys: v.map((x, i) => ({ t: i * 2 * T, v: x, interp: 'linear' })) });
  const cases: Record<string, object[]> = {
    'без обработки': [clip({ fadeIn: T, fadeOut: T, fadeInShape: 'smooth', fadeOutShape: 'power' })],
    'цепочка эффектов, ключи, панорама': [clip({ fadeOut: T / 2, work: { effects: [fx('eq', { b3gain: 6 }), fx('compressor'), fx('reverb'), fx('repeat'), fx('limiter', { ceiling: -3 })], pan: keys([-1, 1, 0]), gain: keys([0.2, 1.4, 0.7]), channels: 'swap' } })],
    'высота, скорость и радио': [clip({ speed: 1.3, pitch: 4, work: { effects: soundPreset('radio'), pan: { value: 0.3 } } }), clip({ id: 'd', start: 2 * T, duration: 3 * T, reverse: true, gain: 0.4 })],
  };
  for (const [name, audio] of Object.entries(cases)) {
    const r = await run({ audio, seconds: 7 });
    assert.ok(top(r.made[0]!) > 0.05, `${name}: в экспорте тишина`);
    for (const c of [0, 1]) assert.ok(gap(r.live[c]!, r.made[c]!) < -90, `${name}, канал ${c}: ${gap(r.live[c]!, r.made[c]!)} дБ`);
    if (name === 'без обработки') assert.ok(r.meters.integrated !== null && r.meters.integrated < -8 && r.meters.integrated > -30 && Math.abs(r.meters.truePeak - top(r.made[0]!)) < 0.1, JSON.stringify(r.meters));
  }
});

test('с середины звучит то же самое, что и с начала', { timeout: 60_000 }, async () => {
  const audio = [clip({ work: { effects: [fx('eq', { b3gain: 6 }), fx('compressor'), fx('limiter')], pan: { value: 0 } } })];
  const [all, part] = [await run({ audio, seconds: 6 }), await run({ audio, seconds: 6, from: 3 * T })];
  assert.ok(gap(all.made[0]!.subarray(3 * RATE), part.live[0]!, 0, 2.9 * RATE) < -60);
  assert.ok(gap(part.made[0]!, part.live[0]!, 0, 2.9 * RATE) < -90);
});

test('микшер: субмиксы, посылы, автоматизация и 5.1 в экспорте те же, что на слух', { timeout: 120_000 }, async () => {
  const strip = (id: string, more: object = {}) => ({ id, muted: false, gain: { value: 1 }, pan: { value: 0 }, effects: [], sends: [], out: 'master', ...more });
  const keys = (v: number[]) => ({ value: v[0], keys: v.map((x, i) => ({ t: i * 1.5 * T, v: x, interp: 'linear' })) });
  const audio = [clip({ track: 'A1', work: { effects: [fx('voiceClean')], pan: { value: 0 } } }), clip({ id: 'd', track: 'A2', start: T, duration: 4 * T, sourceIn: 3 * T })];
  const mix = (wide: boolean) => ({
    wide,
    tracks: [strip('A1', { gain: keys([1, 0.3, 0.8, 0.5]), effects: [fx('multiband')], sends: [{ to: 'hall', gain: { value: 0.4 }, pre: false }], ...(wide ? { center: { value: 0.7 }, lfe: { value: 0.5 } } : {}) }), strip('A2', { pan: keys([-0.8, 0.8]), out: 'group', ...(wide ? { depth: { value: 0.6 } } : {}) })],
    buses: [strip('hall', { effects: [fx('reverb', { mix: 100 })] }), strip('group', { gain: { value: 0.7 }, effects: [fx('compressor')] })],
    master: strip('master', { out: '', effects: [fx('limiter', { ceiling: -1 })] }),
  });
  for (const wide of [false, true]) {
    const r = await run({ audio, seconds: 6, mix: mix(wide) });
    assert.equal(r.made.length, wide ? 6 : 2);
    r.made.forEach((x, c) => { assert.ok(top(x) > 0.01, `канал ${c} молчит`); assert.ok(gap(r.live[c]!, x) < -90, `wide ${wide}, канал ${c}: ${gap(r.live[c]!, x)} дБ`); });
  }
});
