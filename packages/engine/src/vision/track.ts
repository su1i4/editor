import { chain, FLAT, invert, through, type Plane, type Spot, type TrackMode } from '@editor/schema';

/**
 * Трекинг плоскости по характерным точкам (MK-05, MK-06).
 *
 * Каждый кадр сравнивается дважды. Сначала с прошлым кадром: так находим, куда объект уехал. Потом
 * с опорным, где маску нарисовали: так не копится ошибка. Когда объект изменился настолько, что опорный
 * кадр уже не похож, опорой становится последний удачный.
 */
export type Gray = { width: number; height: number; data: Float32Array };

/** Картинка RGBA в яркость 0..255. */
export function toGray(px: Uint8ClampedArray | Uint8Array, width: number, height: number): Gray {
  const data = new Float32Array(width * height);
  for (let i = 0, o = 0; i < data.length; i++, o += 4) data[i] = 0.299 * px[o]! + 0.587 * px[o + 1]! + 0.114 * px[o + 2]!;
  return { width, height, data };
}

/** Вдвое меньше, с лёгким размытием. */
function half(g: Gray): Gray {
  const [w, h] = [g.width >> 1, g.height >> 1];
  const rows = new Float32Array(w * g.height);
  for (let y = 0; y < g.height; y++) {
    const at = y * g.width;
    for (let x = 0; x < w; x++) {
      const c = x * 2;
      const [l, r, rr] = [Math.max(0, c - 1), Math.min(g.width - 1, c + 1), Math.min(g.width - 1, c + 2)];
      rows[y * w + x] = (g.data[at + l]! + g.data[at + rr]!) * 0.125 + (g.data[at + c]! + g.data[at + r]!) * 0.375;
    }
  }
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const c = y * 2;
    const [a, b, d, e] = [Math.max(0, c - 1) * w, c * w, Math.min(g.height - 1, c + 1) * w, Math.min(g.height - 1, c + 2) * w];
    for (let x = 0; x < w; x++) data[y * w + x] = (rows[a + x]! + rows[e + x]!) * 0.125 + (rows[b + x]! + rows[d + x]!) * 0.375;
  }
  return { width: w, height: h, data };
}
export type Pyramid = Gray[];
/** Лёгкое сглаживание: зерно тёмной съёмки не должно притворяться деталями. */
function calm(g: Gray): Gray {
  const { width: w, height: h, data } = g;
  const rows = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0, o = y * w; x < w; x++, o++) rows[o] = (data[x ? o - 1 : o]! + data[x < w - 1 ? o + 1 : o]!) * 0.25 + data[o]! * 0.5;
  for (let y = 0; y < h; y++) { const [a, b] = [y ? -w : 0, y < h - 1 ? w : 0]; for (let x = 0, o = y * w; x < w; x++, o++) out[o] = (rows[o + a]! + rows[o + b]!) * 0.25 + rows[o]! * 0.5; }
  return { width: w, height: h, data: out };
}
export function pyramid(g: Gray, levels = 5): Pyramid {
  const out = [calm(g)];
  while (out.length < levels && out.at(-1)!.width > 40 && out.at(-1)!.height > 40) out.push(half(out.at(-1)!));
  return out;
}

/** Окно вокруг точки: 15×15. */
const R = 7;
const SIDE = 2 * R + 1;
const N = SIDE * SIDE;
/** Ближе к середине окна точки важнее. */
const WEIGHT = Float32Array.from({ length: N }, (_, i) => { const [x, y] = [(i % SIDE) - R, Math.floor(i / SIDE) - R]; return Math.exp(-(x * x + y * y) / (2 * 4.5 * 4.5)); });
const WSUM = WEIGHT.reduce((a, b) => a + b, 0);

/** Читает окно вокруг q. warp: как окно лежит в этой картинке. false: вылезло за край. */
function patch(g: Gray, x: number, y: number, warp: readonly [number, number, number, number], out: Float32Array): boolean {
  const { width: w, height: h, data } = g;
  const reach = R * (Math.max(Math.abs(warp[0]) + Math.abs(warp[1]), Math.abs(warp[2]) + Math.abs(warp[3])));
  if (!(x - reach >= 0 && y - reach >= 0 && x + reach < w - 1 && y + reach < h - 1)) return false;
  for (let j = -R, k = 0; j <= R; j++) for (let i = -R; i <= R; i++, k++) {
    const px = x + warp[0] * i + warp[1] * j;
    const py = y + warp[2] * i + warp[3] * j;
    const [ix, iy] = [px | 0, py | 0];
    const [fx, fy] = [px - ix, py - iy];
    const o = iy * w + ix;
    const top = data[o]! + (data[o + 1]! - data[o]!) * fx;
    const low = data[o + w]! + (data[o + w + 1]! - data[o + w]!) * fx;
    out[k] = top + (low - top) * fy;
  }
  return true;
}
/** Вычитает среднее и делит на разброс: вспышка и смена экспозиции трекингу не мешают. 0: ровное место. */
function normalize(p: Float32Array): number {
  let mean = 0;
  for (let i = 0; i < N; i++) mean += p[i]! * WEIGHT[i]!;
  mean /= WSUM;
  let v = 0;
  for (let i = 0; i < N; i++) { p[i]! -= mean; v += p[i]! * p[i]! * WEIGHT[i]!; }
  const s = Math.sqrt(v / WSUM);
  if (s < 1.2) return 0;
  for (let i = 0; i < N; i++) p[i]! /= s;
  return s;
}

const tpl = new Float32Array(N);
const cur = new Float32Array(N);
const gx = new Float32Array(N);
const gy = new Float32Array(N);

/** Ищет в картинке b место, похожее на окно a вокруг p. warp: как окно лежит в a. Возвращает место и похожесть. */
function match(a: Gray, p: Spot, warp: readonly [number, number, number, number], b: Gray, from: Spot, steps: number): (Spot & { score: number }) | null {
  if (!patch(a, p.x, p.y, warp, tpl) || !normalize(tpl)) return null;
  let [xx, xy, yy] = [0, 0, 0];
  for (let j = 0, k = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++, k++) {
    gx[k] = (tpl[j * SIDE + Math.min(SIDE - 1, i + 1)]! - tpl[j * SIDE + Math.max(0, i - 1)]!) / (i === 0 || i === SIDE - 1 ? 1 : 2);
    gy[k] = (tpl[Math.min(SIDE - 1, j + 1) * SIDE + i]! - tpl[Math.max(0, j - 1) * SIDE + i]!) / (j === 0 || j === SIDE - 1 ? 1 : 2);
    const w = WEIGHT[k]!;
    xx += gx[k]! * gx[k]! * w; xy += gx[k]! * gy[k]! * w; yy += gy[k]! * gy[k]! * w;
  }
  const det = xx * yy - xy * xy;
  // Вдоль ровной линии место не определить.
  if ((xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 2 < 0.02 * WSUM / 10 || det < 1e-9) return null;
  let { x, y } = from;
  for (let s = 0; s < steps; s++) {
    if (!patch(b, x, y, [1, 0, 0, 1], cur) || !normalize(cur)) return null;
    let [ex, ey] = [0, 0];
    for (let k = 0; k < N; k++) { const d = (tpl[k]! - cur[k]!) * WEIGHT[k]!; ex += d * gx[k]!; ey += d * gy[k]!; }
    const [dx, dy] = [(yy * ex - xy * ey) / det, (xx * ey - xy * ex) / det];
    const k = Math.min(1, 3 / (Math.hypot(dx, dy) || 1));
    x += dx * k;
    y += dy * k;
    if (Math.abs(dx) + Math.abs(dy) < 0.008) break;
  }
  if (Math.hypot(x - from.x, y - from.y) > R * 1.5 || !patch(b, x, y, [1, 0, 0, 1], cur) || !normalize(cur)) return null;
  let score = 0;
  for (let k = 0; k < N; k++) score += tpl[k]! * cur[k]! * WEIGHT[k]!;
  return { x, y, score: score / WSUM };
}

/** Углы и пятна внутри области, разложенные по ней ровно. */
export function corners(g: Gray, inside: (x: number, y: number) => boolean, box: readonly [number, number, number, number], limit: number): Spot[] {
  const [l, t, r, b] = [Math.max(R + 2, Math.floor(box[0])), Math.max(R + 2, Math.floor(box[1])), Math.min(g.width - R - 3, Math.ceil(box[2])), Math.min(g.height - R - 3, Math.ceil(box[3]))];
  const [w, h] = [r - l + 1, b - t + 1];
  if (w < 3 || h < 3) return [];
  // Суммы произведений градиентов считаем скользящим окном: сначала по строкам, потом по столбцам.
  const sums = [0, 1, 2].map(() => new Float32Array(w * h));
  const W = g.width;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y + t) * W + x + l;
    const [dx, dy] = [(g.data[o + 1]! - g.data[o - 1]!) / 2, (g.data[o + W]! - g.data[o - W]!) / 2];
    const k = y * w + x;
    sums[0]![k] = dx * dx; sums[1]![k] = dx * dy; sums[2]![k] = dy * dy;
  }
  const Q = 3;
  for (const s of sums) for (const [n, m, along, across] of [[h, w, 1, w], [w, h, w, 1]] as const) {
    const line = new Float32Array(m);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < m; j++) line[j] = s[i * across + j * along]!;
      let v = 0;
      for (let j = -Q; j < m; j++) {
        if (j + Q < m) v += line[j + Q]!;
        if (j - Q - 1 >= 0) v -= line[j - Q - 1]!;
        if (j >= 0) s[i * across + j * along] = v;
      }
    }
  }
  const found: (Spot & { v: number })[] = [];
  let top = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x;
    const [a, c, d] = [sums[0]![k]!, sums[1]![k]!, sums[2]![k]!];
    const v = (a + d - Math.sqrt((a - d) ** 2 + 4 * c * c)) / 2;
    if (v < 40 || !inside(x + l, y + t)) continue;
    top = Math.max(top, v);
    found.push({ x: x + l, y: y + t, v });
  }
  found.sort((p, q) => q.v - p.v);
  const gap = Math.max(4, Math.sqrt((w * h) / limit) * 0.7);
  const cells = new Map<string, Spot[]>();
  const out: Spot[] = [];
  for (const p of found) {
    if (p.v < top * 0.004 || out.length >= limit) break;
    const [cx, cy] = [Math.floor(p.x / gap), Math.floor(p.y / gap)];
    let close = false;
    for (let j = -1; j <= 1 && !close; j++) for (let i = -1; i <= 1 && !close; i++) close = (cells.get(`${cx + i},${cy + j}`) ?? []).some((q) => Math.hypot(q.x - p.x, q.y - p.y) < gap);
    if (close) continue;
    const key = `${cx},${cy}`;
    cells.set(key, [...(cells.get(key) ?? []), p]);
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

type Pair = { a: Spot; b: Spot; w: number };
/** Решает систему методом Гаусса. null: вырождена. */
function solve(m: number[][], v: number[]): number[] | null {
  const n = v.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    if (Math.abs(m[p]![c]!) < 1e-10) return null;
    [m[c], m[p]] = [m[p]!, m[c]!];
    [v[c], v[p]] = [v[p]!, v[c]!];
    for (let r = c + 1; r < n; r++) {
      const k = m[r]![c]! / m[c]![c]!;
      if (!k) continue;
      for (let i = c; i < n; i++) m[r]![i]! -= k * m[c]![i]!;
      v[r]! -= k * v[c]!;
    }
  }
  for (let c = n - 1; c >= 0; c--) { for (let i = c + 1; i < n; i++) v[c]! -= m[c]![i]! * v[i]!; v[c]! /= m[c]![c]!; }
  return v;
}
/** Сдвиг, масштаб и поворот по парам точек. */
function similarity(p: readonly Pair[]): Plane | null {
  let [W, ax, ay, bx, by] = [0, 0, 0, 0, 0];
  for (const { a, b, w } of p) { W += w; ax += a.x * w; ay += a.y * w; bx += b.x * w; by += b.y * w; }
  if (W <= 0) return null;
  ax /= W; ay /= W; bx /= W; by /= W;
  let [s, c, d] = [0, 0, 0];
  for (const { a, b, w } of p) {
    const [x, y, u, v] = [a.x - ax, a.y - ay, b.x - bx, b.y - by];
    c += w * (x * u + y * v); s += w * (x * v - y * u); d += w * (x * x + y * y);
  }
  if (d < 1e-6) return [1, 0, bx - ax, 0, 1, by - ay, 0, 0, 1];
  c /= d; s /= d;
  return [c, -s, bx - c * ax + s * ay, s, c, by - s * ax - c * ay, 0, 0, 1];
}
/** Перспектива по парам точек, от четырёх. */
function homography(p: readonly Pair[]): Plane | null {
  if (p.length < 4) return null;
  // Числа приводим к одному размеру, иначе решение теряет точность.
  const frame = (k: 'a' | 'b'): [number, number, number] => {
    let [W, x, y, d] = [0, 0, 0, 0];
    for (const q of p) { W += q.w; x += q[k].x * q.w; y += q[k].y * q.w; }
    x /= W; y /= W;
    for (const q of p) d += q.w * Math.hypot(q[k].x - x, q[k].y - y);
    return [x, y, Math.SQRT2 / (d / W || 1)];
  };
  const [ax, ay, ak] = frame('a');
  const [bx, by, bk] = frame('b');
  const m = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const v = new Array<number>(8).fill(0);
  for (const { a, b, w } of p) {
    const [x, y, X, Y] = [(a.x - ax) * ak, (a.y - ay) * ak, (b.x - bx) * bk, (b.y - by) * bk];
    for (const [r, t] of [[[x, y, 1, 0, 0, 0, -x * X, -y * X], X], [[0, 0, 0, x, y, 1, -x * Y, -y * Y], Y]] as const) {
      for (let i = 0; i < 8; i++) { const k = w * r[i]!; if (!k) continue; v[i]! += k * t; for (let j = 0; j < 8; j++) m[i]![j]! += k * r[j]!; }
    }
  }
  // Самую чуть тянем к обычному сдвигу с поворотом: без этого пустая середина рисует несуществующую перспективу.
  m[6]![6]! += 1e-4 * p.length;
  m[7]![7]! += 1e-4 * p.length;
  const h = solve(m, v);
  if (!h) return null;
  const back: Plane = [1 / bk, 0, bx, 0, 1 / bk, by, 0, 0, 1];
  const out = chain(chain(back, [...h, 1]), [ak, 0, -ax * ak, 0, ak, -ay * ak, 0, 0, 1]);
  return out.map((x) => x / out[8]!);
}

/** Модель, с которой согласно большинство точек. Случайность своя, поэтому результат всегда одинаков. */
function robust(pairs: Pair[], kind: 'similarity' | 'perspective', limit: number): { plane: Plane; good: Pair[] } | null {
  if (pairs.length < 3) return null;
  let seed = 12345;
  const pick = () => { seed = (seed * 48271) % 2147483647; return seed % pairs.length; };
  const off = (m: Plane, q: Pair) => { const p = through(m, q.a.x, q.a.y); return Math.hypot(p.x - q.b.x, p.y - q.b.y); };
  let best: Pair[] = [];
  for (let i = 0; i < 80 && best.length < pairs.length * 0.95; i++) {
    const [p, q] = [pairs[pick()]!, pairs[pick()]!];
    if (p === q || Math.hypot(p.a.x - q.a.x, p.a.y - q.a.y) < 3) continue;
    const m = similarity([p, q]);
    if (!m) continue;
    // Перспектива отличается от поворота с масштабом немного: для отбора хватает запаса.
    const good = pairs.filter((x) => off(m, x) < limit * (kind === 'perspective' ? 2.5 : 1));
    if (good.length > best.length) best = good;
  }
  if (best.length < 3) return null;
  const spread = () => { const [xs, ys] = [best.map((q) => q.a.x), best.map((q) => q.a.y)]; return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); };
  const fit = kind === 'perspective' && best.length >= 8 && spread() > 12 ? homography : similarity;
  let m = fit(best) ?? similarity(best);
  for (let i = 0; i < 6 && m; i++) {
    const now = m;
    // Чем дальше точка от модели, тем меньше ей веры. Границу задаёт обычный разброс.
    const r = pairs.map((q) => off(now, q));
    const mid = [...r].sort((a, b) => a - b)[r.length >> 1]!;
    const c = Math.min(limit, Math.max(0.35, mid * 4));
    const used = pairs.flatMap((q, k) => (r[k]! < c ? [{ ...q, w: q.w * (1 - (r[k]! / c) ** 2) ** 2 }] : []));
    if (used.length < 3) break;
    best = used;
    m = (used.length >= 8 ? fit(used) : similarity(used)) ?? now;
  }
  return m && m.every(Number.isFinite) ? { plane: m, good: best } : null;
}

/** Линейная часть преобразования рядом с точкой. */
function bend(m: Plane, x: number, y: number): [number, number, number, number] {
  const w = m[6]! * x + m[7]! * y + m[8]!;
  const p = through(m, x, y);
  return [(m[0]! - p.x * m[6]!) / w, (m[1]! - p.x * m[7]!) / w, (m[3]! - p.y * m[6]!) / w, (m[4]! - p.y * m[7]!) / w];
}
const NEAR = [1, 0, 0, 1] as const;

/** Точки прошлого кадра ищем в новом, от грубой картинки к точной. */
function hop(before: Pyramid, seen: readonly Spot[], guess: Plane, now: Pyramid, limit: number) {
  const top = Math.min(now.length, before.length) - 1;
  const pairs: Pair[] = [];
  let trust = 0;
  for (const p of seen) {
    const to = through(guess, p.x, p.y);
    let d = { x: to.x - p.x, y: to.y - p.y };
    let last: ReturnType<typeof match> = null;
    for (let l = top; l >= 0; l--) {
      const k = 1 / 2 ** l;
      // Середина точки уровня сдвинута на полточки.
      const here = (v: number) => (v + 0.5) * k - 0.5;
      const from = { x: here(p.x), y: here(p.y) };
      const r = match(before[l]!, from, NEAR, now[l]!, { x: from.x + d.x * k, y: from.y + d.y * k }, l ? 8 : 14);
      if (r) d = { x: (r.x - from.x) / k, y: (r.y - from.y) / k };
      last = r;
    }
    if (!last || last.score < 0.6) continue;
    pairs.push({ a: p, b: { x: p.x + d.x, y: p.y + d.y }, w: last.score ** 2 });
    trust += last.score;
  }
  const r = robust(pairs, 'similarity', Math.max(limit, 2));
  return r && { ...r, score: trust / Math.max(1, pairs.length), trust: (trust / Math.max(1, pairs.length)) * Math.min(1, r.good.length / Math.max(4, pairs.length * 0.4)) };
}


/** Движение всей картинки: у большинства точек оно общее, это и есть камера. */
export class CameraTracker {
  private before: Pyramid | null = null;
  /** null: первый кадр. lost: склейка или ровный кадр, движения не видно. */
  next(now: Pyramid): { plane: Plane; lost: boolean } | null {
    const { before } = this;
    this.before = now;
    if (!before) return null;
    const { width: w, height: h } = before[0]!;
    const points = corners(before[0]!, () => true, [0, 0, w, h], 220);
    const r = points.length < 8 ? null : hop(before, points, FLAT, now, 1.2);
    if (!r || r.good.length < Math.max(6, points.length * 0.12) || r.trust < 0.45) return { plane: FLAT, lost: true };
    return { plane: r.plane, lost: false };
  }
}

export type Tracked = { plane: Plane; /** 0..1, насколько найденное похоже на то, что искали. */ trust: number };
export type Region = { inside: (x: number, y: number) => boolean; box: readonly [number, number, number, number]; /** Точка, вокруг которой считается сдвиг. */ center: Spot };

/** Ведёт кусок картинки по кадрам. Все координаты в точках того кадра, на котором нарисована область. */
export class PlaneTracker {
  private anchor: { image: Gray; points: Spot[]; /** Из первого кадра в опорный. */ plane: Plane };
  private before: Pyramid;
  private plane: Plane = FLAT;
  private speed: Plane = FLAT;
  private weak = 0;
  readonly points: number;

  constructor(first: Pyramid, private readonly region: Region, private readonly mode: TrackMode, private readonly count = 140) {
    this.before = first;
    const points = corners(first[0]!, region.inside, region.box, count);
    this.points = points.length;
    this.anchor = { image: first[0]!, points, plane: FLAT };
  }
  /** Хватает ли в области деталей, за которые можно зацепиться. */
  get ready(): boolean { return this.points >= 4; }

  /** null: объект потерян, этому кадру верить нельзя. */
  next(now: Pyramid): Tracked | null {
    const { region, anchor } = this;
    const kind = this.mode === 'perspective' ? 'perspective' : 'similarity';
    const size = Math.max(region.box[2] - region.box[0], region.box[3] - region.box[1]);
    const limit = Math.min(6, Math.max(1.2, size * 0.02));

    // 1. От прошлого кадра: точки ищем там, куда они ехали.
    const toBefore = chain(this.plane, invert(anchor.plane));
    const guess = this.speed;
    const seen = anchor.points.map((p) => through(toBefore, p.x, p.y)).filter((p) => p.x > 2 && p.y > 2 && p.x < now[0]!.width - 3 && p.y < now[0]!.height - 3);
    const enough = Math.max(4, Math.min(12, anchor.points.length * 0.25));
    const found = hop(this.before, seen, guess, now, limit) ?? (guess === FLAT ? null : hop(this.before, seen, FLAT, now, limit));
    if (!found || found.good.length < enough) return null;
    const rough = chain(found.plane, this.plane);

    // 2. От опорного кадра: окно изгибаем так, как объект повернулся.
    // На зернистой картинке даже верное место похоже не полностью: планку задаёт то, как похожи соседние кадры.
    const usual = found.score;
    const refined = this.refine(rough, now[0]!, kind, limit, Math.min(0.7, usual - 0.15));
    let plane = rough;
    let trust = found.trust * 0.8;
    if (refined && refined.good.length >= Math.max(4, anchor.points.length * 0.3) && refined.trust > Math.min(0.72, usual - 0.08)) {
      ({ plane, trust } = refined);
      this.weak = 0;
    } else this.weak++;

    if (!sane(plane, region) || trust < 0.4) return null;
    this.speed = chain(plane, invert(this.plane));
    this.plane = plane;
    this.before = now;
    // Опорный кадр больше не помогает или объект стал другого размера: берём опорой нынешний.
    const [a, b, c, d] = bend(chain(plane, invert(anchor.plane)), region.center.x, region.center.y);
    const zoom = Math.sqrt(Math.abs(a * d - b * c));
    if (this.weak >= 2 || zoom > 1.7 || zoom < 0.6) this.settle(now[0]!);
    return { plane: this.shown(plane), trust };
  }

  private refine(rough: Plane, image: Gray, kind: 'similarity' | 'perspective', limit: number, least: number) {
    const { anchor } = this;
    let plane = chain(rough, invert(anchor.plane));
    let out: { plane: Plane; good: Pair[]; trust: number } | null = null;
    for (let round = 0; round < 2; round++) {
      const back = invert(plane);
      const pairs: Pair[] = [];
      let sum = 0;
      for (const p of anchor.points) {
        const q = through(plane, p.x, p.y);
        const r = match(anchor.image, p, bend(back, q.x, q.y), image, q, 12);
        if (!r || r.score < least) continue;
        pairs.push({ a: p, b: { x: r.x, y: r.y }, w: r.score ** 3 });
        sum += r.score;
      }
      const r = robust(pairs, kind, limit);
      if (!r) return out;
      plane = r.plane;
      out = { plane: chain(plane, anchor.plane), good: r.good, trust: (sum / pairs.length) * Math.min(1, r.good.length / (pairs.length * 0.5)) };
    }
    return out;
  }

  /** Новая опора: свежие точки внутри области, где бы она сейчас ни была. */
  private settle(image: Gray): void {
    const back = invert(this.plane);
    const { box, inside } = this.region;
    const c = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].map(([x, y]) => through(this.plane, x!, y!));
    const points = corners(image, (x, y) => { const p = through(back, x, y); return inside(p.x, p.y); }, [Math.min(...c.map((p) => p.x)), Math.min(...c.map((p) => p.y)), Math.max(...c.map((p) => p.x)), Math.max(...c.map((p) => p.y))], this.count);
    if (points.length < 4) return;
    this.anchor = { image, points, plane: this.plane };
    this.weak = 0;
  }
  /** Наружу отдаём только то, что просили: сдвиг или сдвиг с поворотом. */
  private shown(m: Plane): Plane {
    if (this.mode !== 'position') return m;
    const { center } = this.region;
    const p = through(m, center.x, center.y);
    return [1, 0, p.x - center.x, 0, 1, p.y - center.y, 0, 0, 1];
  }
}

/** Область не вывернулась наизнанку, не схлопнулась и не раздулась. */
function sane(m: Plane, { box, center }: Region): boolean {
  const spots = [center, { x: box[0], y: box[1] }, { x: box[2], y: box[1] }, { x: box[2], y: box[3] }, { x: box[0], y: box[3] }];
  return spots.every((p) => {
    if (m[6]! * p.x + m[7]! * p.y + m[8]! <= 0.05) return false;
    const [a, b, c, d] = bend(m, p.x, p.y);
    const k = a * d - b * c;
    return k > 0.002 && k < 400;
  });
}
