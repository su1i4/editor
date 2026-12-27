import { bezier, valueAt, type Animatable } from './animate.js';
import type { Tick } from './time.js';

/**
 * Скорость клипа, которая меняется по ходу (CL-05). Скорость это производная, поэтому
 * место в исходнике равно площади под кривой. t считается от начала клипа на таймлайне.
 */
export type SpeedCurve = Animatable<number>;

/** Площадь под куском кривой по Симпсону. Число отрезков постоянно, поэтому ответ везде один и тот же. */
function area(f: (t: number) => number, a: number, b: number): number {
  const N = 6;
  const h = (b - a) / N;
  let sum = f(a) + f(b);
  for (let i = 1; i < N; i++) sum += f(a + i * h) * (i % 2 ? 4 : 2);
  return (sum * h) / 3;
}
/** Плавный отрезок делим на клетки и помним сумму: таймлайн спрашивает эту площадь на каждом пикселе. */
const CELLS = 48;
const tables = new WeakMap<object, number[]>();
function smooth(key: object, f: (t: number) => number, a: number, b: number, to: number): number {
  const w = (b - a) / CELLS;
  let sums = tables.get(key);
  if (!sums) {
    sums = [0];
    for (let i = 0; i < CELLS; i++) sums.push(sums[i]! + area(f, a + i * w, a + (i + 1) * w));
    tables.set(key, sums);
  }
  const i = Math.min(CELLS - 1, Math.floor((to - a) / w));
  return i < 0 ? 0 : sums[i]! + area(f, a + i * w, to);
}
/** Сколько материала пройдено к каждому ключу, считая от первого. */
const totals = new WeakMap<object, number[]>();
function segment(c: SpeedCurve, i: number, to: number): number {
  const [a, b] = [c.keys![i]!, c.keys![i + 1]!];
  const x = to - a.t;
  if (a.interp === 'hold') return a.v * x;
  if (a.interp === 'linear') return (a.v + (b.v - a.v) * (x / (b.t - a.t)) / 2) * x;
  if (a.out || b.in) {
    const [out, into] = [a.out ?? { x: 1 / 3, y: 1 / 3 }, b.in ?? { x: 2 / 3, y: 2 / 3 }];
    const span = b.t - a.t;
    return smooth(a, (t) => Math.max(0, a.v + (b.v - a.v) * bezier(out, into, (t - a.t) / span)), a.t, b.t, to);
  }
  // У конца отрезка valueAt уже смотрит на следующий ключ, значение там то же самое.
  return smooth(a, (t) => Math.max(0, t >= b.t ? b.v : valueAt(c, t)), a.t, b.t, to);
}
function fromFirst(c: SpeedCurve, t: number): number {
  const keys = c.keys!;
  if (t <= keys[0]!.t) return (t - keys[0]!.t) * keys[0]!.v;
  let sums = totals.get(keys);
  if (!sums) {
    sums = [0];
    for (let i = 0; i + 1 < keys.length; i++) sums.push(sums[i]! + segment(c, i, keys[i + 1]!.t));
    totals.set(keys, sums);
  }
  let i = keys.length - 1;
  while (keys[i]!.t > t) i--;
  return i === keys.length - 1 ? sums[i]! + (t - keys[i]!.t) * keys[i]!.v : sums[i]! + segment(c, i, t);
}

/** Сколько тиков исходника проходит от начала клипа до момента t. До начала клипа ответ отрицательный. */
export function sourceOffset(c: SpeedCurve, t: number): number {
  if (!c.keys?.length) return t * c.value;
  return fromFirst(c, t) - fromFirst(c, 0);
}

/** Обратный вопрос: в какой момент клипа пройдено столько материала. */
export function clipTimeOf(c: SpeedCurve, offset: number): number {
  if (!c.keys?.length) return c.value ? offset / c.value : offset > 0 ? Infinity : 0;
  let [lo, hi] = [-1, 1];
  while (sourceOffset(c, hi) < offset) { if (hi > 1e13) return Infinity; lo = hi; hi *= 2; }
  while (sourceOffset(c, lo) > offset) { if (lo < -1e13) return -Infinity; hi = lo; lo *= 2; }
  for (let i = 0; i < 80 && hi - lo > 1e-6; i++) {
    const mid = (lo + hi) / 2;
    if (sourceOffset(c, mid) < offset) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Сколько материала берёт клип целиком. */
export const usedTicks = (i: { duration: Tick; time: { curve: SpeedCurve } }): Tick => Math.round(sourceOffset(i.time.curve, i.duration));

/** Готовые разгоны. at: доля длины клипа. */
export const SPEED_PRESETS = {
  montage: [[0, 5], [0.3, 0.6], [0.5, 5], [0.75, 0.6], [1, 3]],
  hero: [[0, 5], [0.35, 5], [0.45, 0.4], [0.7, 0.4], [0.8, 5], [1, 5]],
  bullet: [[0, 6], [0.4, 6], [0.48, 0.25], [0.75, 0.25], [0.83, 6], [1, 6]],
  jump: [[0, 1], [0.35, 1], [0.5, 6], [0.65, 1], [1, 1]],
  rampIn: [[0, 1], [0.5, 1], [1, 6]],
  rampOut: [[0, 6], [0.5, 1], [1, 1]],
  flashIn: [[0, 6], [0.25, 4], [0.4, 0.8], [1, 0.8]],
  flashOut: [[0, 0.8], [0.6, 0.8], [0.75, 4], [1, 6]],
} as const satisfies Record<string, readonly (readonly [number, number])[]>;
export type SpeedPreset = keyof typeof SPEED_PRESETS;
export const SPEED_PRESET_KEYS = Object.keys(SPEED_PRESETS) as SpeedPreset[];
