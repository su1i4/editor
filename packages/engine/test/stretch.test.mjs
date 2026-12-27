import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Stretch } from '../src/stretch.mjs';

const RATE = 48_000;
/** Нота с обертоном, как у голоса. */
const tone = (i) => 0.4 * Math.sin((2 * Math.PI * 220 * i) / RATE) + 0.2 * Math.sin((2 * Math.PI * 1320 * i) / RATE);
const read = async (from, count) => { const x = Float32Array.from({ length: count }, (_, i) => tone(from + i)); return [x, x.slice()]; };
/** Сила частоты f в куске. */
const power = (x, f) => {
  let [re, im] = [0, 0];
  x.forEach((v, i) => { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / x.length); re += v * w * Math.cos((2 * Math.PI * f * i) / RATE); im += v * w * Math.sin((2 * Math.PI * f * i) / RATE); });
  return (4 * Math.hypot(re, im)) / x.length;
};

test('высота голоса остаётся на любой скорости, без сохранения плывёт вместе с ней', async () => {
  for (const k of [0.4, 0.75, 1.5, 2, 3]) {
    const [kept] = await new Stretch(read, (t) => t * k, true).render(0, RATE);
    assert.ok(Math.abs(power(kept, 220) - 0.4) < 0.05, `${k}: 220 Гц ${power(kept, 220)}`);
    assert.ok(Math.abs(power(kept, 1320) - 0.2) < 0.05, `${k}: 1320 Гц ${power(kept, 1320)}`);
    assert.ok(power(kept, 220 * k) < 0.03);
    const [free] = await new Stretch(read, (t) => t * k, false).render(0, RATE);
    assert.ok(Math.abs(power(free, 220 * k) - 0.4) < 0.05, `${k}: ${power(free, 220 * k)}`);
  }
});

test('обычная скорость не меняет звук, куски стыкуются без щелчка', async () => {
  const s = new Stretch(read, (t) => t + 777, true);
  const parts = [];
  for (let at = 0; at < 24_000; at += 5000) parts.push(...(await s.render(at, 5000))[0]);
  const worst = Math.max(...parts.map((v, i) => Math.abs(v - tone(i + 777))));
  assert.ok(worst < 1e-4, String(worst));
  const slow = new Stretch(read, (t) => t * 0.6, true);
  const all = [];
  for (let at = 0; at < 48_000; at += 7000) all.push(...(await slow.render(at, 7000))[0]);
  const jump = Math.max(...all.slice(1).map((v, i) => Math.abs(v - all[i])));
  assert.ok(jump < 0.065, `скачок ${jump}`);
});

test('скорость по кривой: материал заканчивается вовремя, остановка молчит', async () => {
  const seen = [0, 0];
  const s = new Stretch(async (from, count) => { seen[0] = Math.min(seen[0], from); seen[1] = Math.max(seen[1], from + count); return read(from, count); }, (t) => (t < 24_000 ? (t * t) / 24_000 / 2 : 12_000), true);
  const [x] = await s.render(0, RATE);
  assert.ok(seen[1] < 12_000 + 4000, String(seen));
  assert.ok(Math.max(...x.slice(30_000).map(Math.abs)) === 0);
});
