import type { Tick } from './time.js';

/** Значение, которое может меняться во времени. t ключа: тики от начала клипа на таймлайне. */
export type Handle = { x: number; y: number };
export type Key<T = unknown> = { t: Tick; v: T; interp: 'linear' | 'hold' | 'bezier'; in?: Handle | undefined; out?: Handle | undefined };
export type Animatable<T = unknown> = { value: T; keys?: Key<T>[] | undefined };

/**
 * Форма перехода от ключа к следующему. Ручки в долях отрезка, как cubic-bezier в CSS:
 * x время, y изменение. bezier без ручек: авто-Безье, гладкая кривая через соседние ключи.
 */
export const EASINGS = {
  linear: { interp: 'linear' },
  hold: { interp: 'hold' },
  easeIn: { interp: 'bezier', out: { x: 0.42, y: 0 }, in: { x: 1, y: 1 } },
  easeOut: { interp: 'bezier', out: { x: 0, y: 0 }, in: { x: 0.58, y: 1 } },
  easeInOut: { interp: 'bezier', out: { x: 0.42, y: 0 }, in: { x: 0.58, y: 1 } },
  strong: { interp: 'bezier', out: { x: 0.8, y: 0 }, in: { x: 0.2, y: 1 } },
  overshoot: { interp: 'bezier', out: { x: 0.34, y: 0.6 }, in: { x: 0.64, y: 1.4 } },
  auto: { interp: 'bezier' },
} as const satisfies Record<string, { interp: Key['interp']; in?: Handle; out?: Handle }>;
export type Easing = keyof typeof EASINGS;
export const EASING_KEYS = Object.keys(EASINGS) as Easing[];

/** Какая из готовых форм стоит на ключе. null: своя. in лежит на следующем ключе. */
export function easingOf(key: Key, next: Key | undefined): Easing | null {
  if (key.interp !== 'bezier') return key.interp;
  if (!key.out && !next?.in) return 'auto';
  const same = (a: Handle | undefined, b: Handle | undefined) => a?.x === b?.x && a?.y === b?.y;
  return EASING_KEYS.find((k) => { const e: { interp: string; in?: Handle; out?: Handle } = EASINGS[k]; return e.interp === 'bezier' && !!e.out && same(e.out, key.out) && same(e.in, next?.in); }) ?? null;
}

const cubic = (a: number, b: number, u: number) => 3 * a * (1 - u) * (1 - u) * u + 3 * b * (1 - u) * u * u + u * u * u;
export function bezier(out: Handle, into: Handle, x: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (cubic(out.x, into.x, mid) < x) lo = mid;
    else hi = mid;
  }
  return cubic(out.y, into.y, (lo + hi) / 2);
}

const COLOR = /^#[0-9a-f]{6}$/i;
const channels = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

/** Точка контура: у неё бывают ручки. */
type Bent = Handle & { in?: Handle; out?: Handle };
const SIDES = ['in', 'out'] as const;

/** Раскладывает значение на числа: так одна и та же интерполяция годится для числа, цвета, точки и контура. */
function numbers(v: unknown): number[] | null {
  if (typeof v === 'number') return [v];
  if (typeof v === 'string') return COLOR.test(v) ? channels(v) : null;
  if (Array.isArray(v)) {
    const all = v.map(numbers);
    return all.some((x) => !x) ? null : (all as number[][]).flat();
  }
  if (v && typeof v === 'object' && 'x' in v && 'y' in v && typeof v.x === 'number' && typeof v.y === 'number') return [v.x, v.y, ...SIDES.flatMap((k) => { const h = (v as Bent)[k]; return h ? [h.x, h.y] : []; })];
  return null;
}
function build(like: unknown, n: number[], at = { i: 0 }): unknown {
  if (typeof like === 'number') return n[at.i++]!;
  if (typeof like === 'string') return `#${[0, 1, 2].map(() => Math.round(Math.min(255, Math.max(0, n[at.i++]!))).toString(16).padStart(2, '0')).join('')}`;
  if (Array.isArray(like)) return like.map((x) => build(x, n, at));
  const out: Bent = { ...(like as Handle), x: n[at.i++]!, y: n[at.i++]! };
  for (const k of SIDES) if (out[k]) out[k] = { x: n[at.i++]!, y: n[at.i++]! };
  return out;
}

export function valueAt<T>(a: Animatable<T>, t: Tick): T {
  const { keys } = a;
  if (!keys?.length) return a.value;
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.t <= t) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return keys[0]!.v;
  const a0 = keys[lo - 1]!;
  const b0 = keys[lo];
  if (!b0 || a0.interp === 'hold') return a0.v;
  const [from, to] = [numbers(a0.v), numbers(b0.v)];
  if (!from || !to || from.length !== to.length) return a0.v;
  const span = b0.t - a0.t;
  const x = (t - a0.t) / span;
  if (a0.interp === 'linear') return build(a0.v, from.map((v, i) => v + (to[i]! - v) * x)) as T;
  if (a0.out || b0.in) {
    const y = bezier(a0.out ?? { x: 1 / 3, y: 1 / 3 }, b0.in ?? { x: 2 / 3, y: 2 / 3 }, x);
    return build(a0.v, from.map((v, i) => v + (to[i]! - v) * y)) as T;
  }
  // Авто: наклон в ключе задают соседи, а на вершинах он нулевой, чтобы кривая не вылетала за значения.
  const [p, n] = [keys[lo - 2], keys[lo + 1]];
  const [before, after] = [p && numbers(p.v), n && numbers(n.v)];
  const slope = (l: number, lt: number, m: number, mt: number, r: number, rt: number) => {
    const [d1, d2] = [(m - l) / (mt - lt), (r - m) / (rt - mt)];
    return d1 * d2 <= 0 ? 0 : (2 * d1 * d2) / (d1 + d2);
  };
  return build(a0.v, from.map((v, i) => {
    const w = to[i]!;
    const m0 = before?.length === from.length ? slope(before[i]!, p!.t, v, a0.t, w, b0.t) * span : 0;
    const m1 = after?.length === from.length ? slope(v, a0.t, w, b0.t, after[i]!, n!.t) * span : 0;
    const [x2, x3] = [x * x, x * x * x];
    return (2 * x3 - 3 * x2 + 1) * v + (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) * w + (x3 - x2) * m1;
  })) as T;
}

/** Все анимируемые значения внутри объекта клипа. */
const isAnimatable = (v: unknown): v is Animatable => !!v && typeof v === 'object' && 'value' in v;
/** Меняет время всех ключей. Возвращает тот же объект, если ключей нет: нетронутое не копируем. */
export function mapKeys<T>(node: T, f: (t: Tick) => Tick): T {
  if (!node || typeof node !== 'object') return node;
  if (isAnimatable(node)) {
    if (!node.keys?.length) return node;
    return { ...node, keys: node.keys.map((k) => ({ ...k, t: f(k.t) })) };
  }
  let changed = false;
  const entries = Object.entries(node).map(([k, v]) => {
    const next = mapKeys(v, f);
    if (next !== v) changed = true;
    return [k, next] as const;
  });
  if (!changed) return node;
  return (Array.isArray(node) ? entries.map(([, v]) => v) : Object.fromEntries(entries)) as T;
}
