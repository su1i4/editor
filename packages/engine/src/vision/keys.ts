import type { Key, Tick } from '@editor/schema';

/**
 * Выбрасывает ключи, без которых линия почти та же. tolerance: на сколько можно отойти, у каждого числа свой допуск.
 * Сами кадры остаются точными: ключ это всегда настоящий замер.
 */
export function thin(all: readonly { t: Tick; v: number[] }[], tolerance: readonly number[]): Key<number[]>[] {
  const keep = new Set<number>([0, all.length - 1]);
  const work: [number, number][] = [[0, all.length - 1]];
  for (let part = work.pop(); part; part = work.pop()) {
    const [a, b] = part;
    const [p, q] = [all[a]!, all[b]!];
    let [far, at] = [1, -1];
    for (let i = a + 1; i < b; i++) {
      const k = (all[i]!.t - p.t) / (q.t - p.t);
      for (let c = 0; c < p.v.length; c++) {
        const d = Math.abs(p.v[c]! + (q.v[c]! - p.v[c]!) * k - all[i]!.v[c]!) / tolerance[c % tolerance.length]!;
        if (d > far) [far, at] = [d, i];
      }
    }
    if (at < 0) continue;
    keep.add(at);
    work.push([a, at], [at, b]);
  }
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  return [...keep].filter((i) => i >= 0).sort((a, b) => a - b).map((i) => ({ t: all[i]!.t, v: all[i]!.v.map(round), interp: 'linear' }));
}
