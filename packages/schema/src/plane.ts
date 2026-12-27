/** Преобразование плоскости 3×3 по строкам. Делением на третью строку получается перспектива. */
export type Plane = readonly number[];
export type Spot = { x: number; y: number };
export const FLAT: Plane = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function through(m: Plane, x: number, y: number): Spot {
  const w = m[6]! * x + m[7]! * y + m[8]! || 1e-9;
  return { x: (m[0]! * x + m[1]! * y + m[2]!) / w, y: (m[3]! * x + m[4]! * y + m[5]!) / w };
}
/** Сначала b, потом a. */
export const chain = (a: Plane, b: Plane): Plane => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[c + 3]! + a[r * 3 + 2]! * b[c + 6]!));
export function invert(m: Plane): Plane {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  const [A, B, C] = [e * i - f * h, f * g - d * i, d * h - e * g];
  const det = a * A + b * B + c * C || 1e-12;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
}

/** Единичный квадрат в четыре угла: слева сверху и дальше по часовой. */
function toQuad(q: readonly number[]): Plane {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = q as [number, number, number, number, number, number, number, number];
  const [sx, sy] = [x0 - x1 + x2 - x3, y0 - y1 + y2 - y3];
  const [dx1, dy1, dx2, dy2] = [x1 - x2, y1 - y2, x3 - x2, y3 - y2];
  const det = dx1 * dy2 - dx2 * dy1 || 1e-12;
  const [g, h] = [(sx * dy2 - dx2 * sy) / det, (dx1 * sy - sx * dy1) / det];
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}
/** box: левый верхний и правый нижний углы. */
export const boxCorners = ([l, t, r, b]: readonly [number, number, number, number]): number[] => [l, t, r, t, r, b, l, b];
/** Куда уехала плоскость, если углы box оказались в quad. */
export const boxToQuad = (box: readonly [number, number, number, number], quad: readonly number[]): Plane => chain(toQuad(quad), invert(toQuad(boxCorners(box))));
export const quadOf = (m: Plane, corners: readonly number[]): number[] => {
  const out: number[] = [];
  for (let i = 0; i < corners.length; i += 2) { const p = through(m, corners[i]!, corners[i + 1]!); out.push(p.x, p.y); }
  return out;
};
