import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findBeats, speechSpans } from '../src/dsp/listen.ts';

const RATE = 48_000;
const noise = (seed) => { let s = seed; return () => { s = (s * 48271) % 2147483647; return s / 1073741823.5 - 1; }; };
/** Барабаны: бочка на долях, рабочий на второй и четвёртой, хэт восьмыми, поверх аккорды и шум. */
function song(tempo, seconds, { start = 0.4, swing = 0, drift = 0 } = {}) {
  const x = new Float32Array(seconds * RATE);
  const r = noise(5);
  for (let i = 0; i < x.length; i++) { const t = i / RATE; x[i] = 0.003 * r() + (t > start ? 0.06 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * (Math.floor(t / 2) % 2 ? 277 : 330) * t)) : 0); }
  const hit = (at, length, f) => { const p = Math.round(at * RATE); for (let i = 0; i < length * RATE && p + i < x.length; i++) x[p + i] += f(i / RATE); };
  const beats = [];
  let at = start;
  for (let n = 0; at < seconds - 0.3; n++) {
    beats.push(at * RATE);
    const gap = 60 / (tempo * (1 + drift * Math.sin(n / 9)));
    hit(at, 0.2, (t) => 0.6 * Math.exp(-t * 18) * Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-t * 40)) * t));
    if (n % 2) hit(at, 0.12, (t) => 0.3 * Math.exp(-t * 30) * r());
    for (const e of [0, 0.5 + swing]) hit(at + gap * e, 0.03, (t) => 0.12 * Math.exp(-t * 120) * r());
    at += gap;
  }
  return { x, beats };
}

test('удары найдены: темп и место не дальше 20 мс', () => {
  for (const [tempo, more] of [[92, {}], [120, {}], [128, { start: 1.3 }], [100, { swing: 0.16 }], [140, {}], [110, { drift: 0.03 }]]) {
    const { x, beats } = song(tempo, 24, more);
    const r = findBeats(x);
    const near = (list, v) => Math.min(...list.map((b) => Math.abs(b - v))) / 48;
    const hit = beats.filter((b) => near(r.at, b) < 20).length / beats.length;
    const extra = r.at.filter((b) => near(beats, b) >= 20).length;
    assert.ok(hit > 0.93 && extra <= 2, `${tempo}: темп ${r.tempo}, попали в ${(hit * 100).toFixed()}% из ${beats.length}, лишних ${extra}`);
    assert.ok(Math.abs(r.tempo - tempo) < tempo * 0.04, `${tempo}: ${r.tempo}`);
  }
});
test('в тишине и ровном шуме ударов нет', () => {
  assert.deepEqual(findBeats(new Float32Array(10 * RATE)).at, []);
  const r = noise(3);
  assert.deepEqual(findBeats(Float32Array.from({ length: 10 * RATE }, () => 0.2 * r())).at, []);
});

test('речь: фразы найдены при тихой и громкой записи, фон и щелчок не считаются', () => {
  const phrases = [[1, 3.2], [4.1, 5], [7, 9.5]];
  for (const [voice, room] of [[0.3, 0.002], [0.03, 0.0005], [0.2, 0.02]]) {
    const r = noise(9);
    const x = Float32Array.from({ length: 12 * RATE }, (_, i) => {
      const t = i / RATE;
      const on = phrases.some(([a, b]) => t >= a && t < b) && (t % 0.25) < 0.19;
      let v = 0;
      if (on) for (let h = 1; h < 12; h++) v += Math.sin(2 * Math.PI * 140 * h * t) / h;
      return voice * v + room * r() + 0.02 * Math.sin(2 * Math.PI * 50 * t) + (i > 10.5 * RATE && i < 10.5 * RATE + 100 ? 0.5 : 0);
    });
    const got = speechSpans(x);
    assert.equal(got.length, 3, JSON.stringify([voice, got.map((s) => [s.from / RATE, s.to / RATE])]));
    got.forEach((s, k) => assert.ok(Math.abs(s.from / RATE - phrases[k][0]) < 0.08 && Math.abs(s.to / RATE - phrases[k][1]) < 0.25, JSON.stringify([s, phrases[k]])));
  }
  assert.deepEqual(speechSpans(new Float32Array(5 * RATE)), []);
});
