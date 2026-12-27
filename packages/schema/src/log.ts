/** Входные преобразования камер (CC-03). Кривые и охваты взяты из документов производителей. */
export const LOG_PROFILES = ['slog3cine', 'slog3', 'clog2', 'clog3', 'vlog', 'flog', 'flog2', 'dlog', 'logc3', 'logc4', 'applelog'] as const;
export type LogProfile = (typeof LOG_PROFILES)[number];

type XY = [number, number];
type Gamut = readonly [XY, XY, XY];
const GAMUTS = {
  slog3cine: [[0.766, 0.275], [0.225, 0.8], [0.089, -0.087]],
  slog3: [[0.73, 0.28], [0.14, 0.855], [0.1, -0.05]],
  canon: [[0.74, 0.27], [0.17, 1.14], [0.08, -0.1]],
  vlog: [[0.73, 0.28], [0.165, 0.84], [0.1, -0.03]],
  rec2020: [[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]],
  dlog: [[0.71, 0.31], [0.21, 0.88], [0.09, -0.08]],
  awg3: [[0.684, 0.313], [0.221, 0.848], [0.0861, -0.102]],
  awg4: [[0.7347, 0.2653], [0.1424, 0.8576], [0.0991, -0.0308]],
  rec709: [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]],
  p3: [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]],
} as const satisfies Record<string, Gamut>;
export type GamutName = keyof typeof GAMUTS;
const D65: XY = [0.3127, 0.329];

type M3 = [number, number, number, number, number, number, number, number, number];
const mul = (a: M3, b: M3): M3 => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!)) as M3;
function inv(m: M3): M3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((v) => v / det) as M3;
}
const xyz = ([x, y]: XY) => [x / y, 1, (1 - x - y) / y] as const;
/** Из линейного RGB охвата в XYZ с белой точкой D65. Она у всех этих охватов одна. */
function toXyz(name: GamutName): M3 {
  const [r, g, b] = [xyz(GAMUTS[name][0] as XY), xyz(GAMUTS[name][1] as XY), xyz(GAMUTS[name][2] as XY)];
  const p = [r[0], g[0], b[0], r[1], g[1], b[1], r[2], g[2], b[2]] as M3;
  const i = inv(p);
  const w = xyz(D65);
  const s = [0, 1, 2].map((k) => i[k * 3]! * w[0] + i[k * 3 + 1]! * w[1] + i[k * 3 + 2]! * w[2]);
  return p.map((v, k) => v * s[k % 3]!) as M3;
}
/** Матрица между охватами в линейном свете, по строкам. */
export const gamutMatrix = (from: GamutName, to: GamutName): number[] => mul(inv(toXyz(to)), toXyz(from));
export const LOG_GAMUT: Record<LogProfile, GamutName> = {
  slog3cine: 'slog3cine', slog3: 'slog3', clog2: 'canon', clog3: 'canon', vlog: 'vlog', flog: 'rec2020', flog2: 'rec2020', dlog: 'dlog', logc3: 'awg3', logc4: 'awg4', applelog: 'rec2020',
};
