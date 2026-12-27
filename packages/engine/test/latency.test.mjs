import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SteadyLatency } from '../src/latency.ts';

test('задержка колонок: дрожь и выброс не видны, наушники подхватываются', () => {
  const l = new SteadyLatency();
  let now = 0;
  const feed = (v) => l.push(v, (now += 200));
  // Дрожь 8 и 16 мс, как на настоящем маке.
  const calm = Array.from({ length: 60 }, (_, i) => feed(i % 2 ? 0.016 : 0.008)).slice(24);
  assert.ok(Math.max(...calm) - Math.min(...calm) < 0.002, `размах ${Math.max(...calm) - Math.min(...calm)}`);
  const before = l.push(0.008, now);
  assert.ok(Math.abs(feed(0.09) - before) < 0.002, 'одиночный выброс');
  // Настоящая смена устройства.
  let steps = 0;
  while (l.push(0, now) < 0.17 && steps < 100) { feed(0.18); steps++; }
  assert.ok(steps <= 20, `подхватил за ${steps} замеров`);
  assert.equal(new SteadyLatency().push(0, 1), 0);
});
