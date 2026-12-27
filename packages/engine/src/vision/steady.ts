import type { Analysis, Item, Plane } from '@editor/schema';

/**
 * Стабилизация (CL-07). Разбор хранит, как камера двигалась от кадра к кадру. Отсюда путь камеры, из него
 * плавный путь, а разница между ними и есть поправка. Меры в высотах кадра, начало в середине.
 */
export type Pose = { x: number; y: number; r: number; z: number };
/** Поправки по кадрам файла: x, y, поворот, ln масштаба, скорость по x и y. */
export type Steady = { from: number; step: number; aspect: number; rolling: number; k: Float32Array };
const WIDE = 6;
export const UNIT = 1e5;

type M = readonly [number, number, number, number]; // [c, s, x, y]: p' = R p + d, где c и s уже с масштабом
const matrix = (p: Pose): M => [Math.cos(p.r) * Math.exp(p.z), Math.sin(p.r) * Math.exp(p.z), p.x, p.y];
const pose = ([c, s, x, y]: M): Pose => ({ x, y, r: Math.atan2(s, c), z: Math.log(Math.hypot(c, s)) });
const after = (a: M, b: M): M => [a[0] * b[0] - a[1] * b[1], a[1] * b[0] + a[0] * b[1], a[0] * b[2] - a[1] * b[3] + a[2], a[1] * b[2] + a[0] * b[3] + a[3]];
const back = ([c, s, x, y]: M): M => { const d = c * c + s * s; const [a, b] = [c / d, -s / d]; return [a, b, -(a * x - b * y), -(b * x + a * y)]; };

/** Во сколько раз приблизить, чтобы поправленный кадр закрыл весь экран. */
function cover(k: M, aspect: number): number {
  const inv = back(k);
  // Угол экрана q при приближении s смотрит в точку inv(q / s): линейно по 1 / s.
  let need = 1;
  for (const [x, y] of [[-aspect / 2, -0.5], [aspect / 2, -0.5], [aspect / 2, 0.5], [-aspect / 2, 0.5]] as const) {
    const [u, v] = [inv[0] * x - inv[1] * y, inv[1] * x + inv[0] * y];
    for (const [a, o, edge] of [[u, inv[2], aspect / 2], [v, inv[3], 0.5]] as const) {
      const room = edge - Math.sign(a) * o;
      need = Math.max(need, room <= 0.001 ? 100 : Math.abs(a) / room);
    }
  }
  return need;
}
const mix = (p: Pose, a: number): Pose => ({ x: p.x * a, y: p.y * a, r: p.r * a, z: p.z * a });

/** Гауссово сглаживание. За краями путь продолжается так же, поэтому начало и конец не дёргаются. */
function smooth(v: number[], sigma: number): number[] {
  const n = v.length;
  if (sigma < 0.3 || n < 3) return v;
  const reach = Math.ceil(sigma * 3);
  const w = Array.from({ length: reach + 1 }, (_, i) => Math.exp(-(i * i) / (2 * sigma * sigma)));
  const read = (i: number): number => (i < 0 ? 2 * v[0]! - v[Math.min(n - 1, -i)]! : i >= n ? 2 * v[n - 1]! - v[Math.max(0, 2 * n - 2 - i)]! : v[i]!);
  return v.map((_, i) => { let [s, t] = [0, 0]; for (let d = -reach; d <= reach; d++) { const k = w[Math.abs(d)]!; s += read(i + d) * k; t += k; } return s / t; });
}

/** first, last: какие секунды файла показывает клип. Край подбираем только по ним. */
export function steadyPath(a: Analysis, o: NonNullable<Item['stabilize']>, first: number, last: number): Steady {
  const total = a.data.length / 4;
  const at = (s: number) => Math.min(total, Math.max(0, Math.floor((s - a.from) / a.step + 0.01)));
  const [lo, hi] = [at(first), at(last)];
  const n = hi - lo + 1;
  const moves: Pose[] = Array.from({ length: n }, (_, i) => { const k = (lo + i - 1) * 4; return i === 0 ? { x: 0, y: 0, r: 0, z: 0 } : { x: a.data[k]! / UNIT, y: a.data[k + 1]! / UNIT, r: a.data[k + 2]! / UNIT, z: a.data[k + 3]! / UNIT }; });
  // Путь: куда к этому кадру уехала точка с первого.
  const path: M[] = [];
  for (const m of moves) path.push(path.length ? after(matrix(m), path.at(-1)!) : matrix(m));
  const poses = path.map(pose);
  for (let i = 1; i < n; i++) { while (poses[i]!.r - poses[i - 1]!.r > Math.PI) poses[i]!.r -= 2 * Math.PI; while (poses[i]!.r - poses[i - 1]!.r < -Math.PI) poses[i]!.r += 2 * Math.PI; }
  let want: Pose[];
  if (o.mode === 'tripod') { const still = poses[n >> 1]!; want = poses.map(() => still); }
  else {
    // От едва заметного до двух секунд.
    const sigma = (o.strength ** 2 * 2) / a.step;
    const [x, y, r, z] = (['x', 'y', 'r', 'z'] as const).map((k) => smooth(poses.map((p) => p[k]), sigma)) as [number[], number[], number[], number[]];
    want = poses.map((_, i) => ({ x: x[i]!, y: y[i]!, r: r[i]!, z: z[i]! }));
  }
  let fix = path.map((p, i) => pose(after(matrix(want[i]!), back(p))));
  let zoom = 1;
  if (o.edges === 'zoom') {
    const most = 1 + o.crop;
    // Где края не спрятать и с самым большим приближением, поправку ослабляем, и ослабляем плавно.
    const share = fix.map((p) => { if (cover(matrix(p), a.aspect) <= most) return 1; let [l, h] = [0, 1]; for (let i = 0; i < 14; i++) { const m = (l + h) / 2; if (cover(matrix(mix(p, m)), a.aspect) <= most) l = m; else h = m; } return l; });
    if (share.some((v) => v < 1)) {
      const reach = Math.max(1, Math.round(0.4 / a.step));
      const low = share.map((_, i) => { let m = 1; for (let d = -reach; d <= reach; d++) m = Math.min(m, share[Math.min(n - 1, Math.max(0, i + d))]!); return m; });
      const soft = smooth(low, reach / 3);
      fix = fix.map((p, i) => mix(p, Math.min(share[i]!, soft[i]!)));
    }
    zoom = Math.min(most, Math.max(...fix.map((p) => cover(matrix(p), a.aspect))));
  }
  const k = new Float32Array(n * WIDE);
  fix.forEach((p, i) => {
    const m = after([zoom, 0, 0, 0], matrix(p));
    const q = pose(m);
    const v = moves[Math.min(n - 1, Math.max(n > 1 ? 1 : 0, i))]!;
    k.set([q.x, q.y, q.r, q.z, v.x, v.y], i * WIDE);
  });
  return { from: a.from + lo * a.step, step: a.step, aspect: a.aspect, rolling: o.rolling, k };
}

/** Поправка для этой секунды файла. between: кадр дорисован между двумя настоящими. */
export function steadyAt(s: Steady, seconds: number, between = false): { pose: Pose; vx: number; vy: number } {
  const n = s.k.length / WIDE;
  const at = Math.min(n - 1, Math.max(0, (seconds - s.from) / s.step + (between ? 0 : 0.01)));
  const i = Math.floor(at);
  const t = between ? at - i : 0;
  const v = (c: number) => { const a = s.k[i * WIDE + c]!; return t ? a + (s.k[Math.min(n - 1, i + 1) * WIDE + c]! - a) * t : a; };
  return { pose: { x: v(0), y: v(1), r: v(2), z: v(3) }, vx: v(4), vy: v(5) };
}
/** Та же поправка в долях клипа: куда попадёт точка исходного кадра. */
export function steadyPlane(s: Steady, seconds: number, between = false): Plane {
  const [c, q, x, y] = matrix(steadyAt(s, seconds, between).pose);
  const A = s.aspect;
  return [c, -q / A, 0.5 - c * 0.5 + (q / A) * 0.5 + x / A, q * A, c, 0.5 - q * A * 0.5 - c * 0.5 + y, 0, 0, 1];
}
