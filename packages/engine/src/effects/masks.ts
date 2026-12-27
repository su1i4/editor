import { boxToQuad, FLAT, invert, valueAt, type Mask, type PathNode, type Plane, type Spot, type Tick, through } from '@editor/schema';

/** Столько же пускает документ: у каждого лица в кадре своя маска. */
export const MAX_MASKS = 32;
const FLOATS = 24;
export const MASK_FLOATS = 16 + MAX_MASKS * FLOATS;
/** Во сколько точек разворачиваем контур пера. */
export const PATH_POINTS = 192;

/** Смешивает эффект с исходным по силе и маскам. keep: без эффекта, просто вырезает по маскам. */
export const maskShader = /* wgsl */ `
struct M { a: vec4f, b: vec4f, c: vec4f, h0: vec4f, h1: vec4f, h2: vec4f };
struct U { size: vec2f, amount: f32, count: f32, cx: vec4f, cy: vec4f, clip: vec4f, m: array<M, ${MAX_MASKS}> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var src: texture_2d<f32>;
@group(0) @binding(3) var orig: texture_2d<f32>;
@group(0) @binding(4) var aux: texture_2d<f32>;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut; o.pos = vec4f(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0); o.uv = q; return o;
}
/** Точка контура. В текстуре половинная точность, поэтому число лежит двумя частями. */
fn knot(row: i32, i: i32) -> vec2f { let t = textureLoad(aux, vec2i(i, row), 0); return t.xy + t.zw; }
/** Расстояние до замкнутой ломаной, внутри меньше нуля. */
fn outline(row: i32, n: i32, uv: vec2f) -> f32 {
  let k = vec2f(u.clip.x, 1.0); let p = uv * k;
  var best = 1e9; var wind = 0; var a = knot(row, n - 1) * k;
  for (var i = 0; i < n; i++) {
    let b = knot(row, i) * k; let e = b - a; let w = p - a;
    let q = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
    best = min(best, dot(q, q));
    let side = e.x * w.y - e.y * w.x;
    if (a.y <= p.y) { if (b.y > p.y && side > 0.0) { wind++; } } else if (b.y <= p.y && side < 0.0) { wind--; }
    a = b;
  }
  return sqrt(best) * select(1.0, -1.0, wind != 0);
}
fn one(m: M, at: vec2f) -> f32 {
  let asp = u.clip.x;
  // Маска нарисована на своём кадре, а объект уехал: возвращаем точку туда, где рисовали.
  let hw = dot(m.h2.xyz, vec3f(at, 1.0));
  if (hw <= 0.00001) { return select(0.0, m.c.z, m.c.w > 0.5); }
  let uv = vec2f(dot(m.h0.xyz, vec3f(at, 1.0)), dot(m.h1.xyz, vec3f(at, 1.0))) / hw;
  let a = select(m.b.z, 0.0, m.a.x == 3.0); let v0 = (uv - m.a.zw) * vec2f(asp, 1.0);
  let v = vec2f(v0.x * cos(a) + v0.y * sin(a), -v0.x * sin(a) + v0.y * cos(a));
  let half = max(m.b.xy * vec2f(asp, 1.0) * 0.5 + m.c.y, vec2f(0.0));
  var d: f32;
  if (m.a.x == 0.0) { let r = m.b.w * min(half.x, half.y); let q = abs(v) - half + r; d = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r; }
  else if (m.a.x == 1.0) { let h = max(half, vec2f(0.0001)); let k = length(v / h); let g = length(v / (h * h)); d = select(k * (k - 1.0) / max(g, 0.0001), -min(h.x, h.y), k < 0.0001); }
  else if (m.a.x == 2.0) { d = v.y - m.c.y; }
  else {
    // Далеко от контура ломаную не обходим.
    let far = max(m.a.zw - uv, uv - m.b.xy) * vec2f(asp, 1.0); let gap = max(far.x, far.y);
    d = select(outline(i32(m.b.w), i32(m.b.z), uv), gap, gap > m.c.x + max(m.c.y, 0.0) + u.clip.y) - m.c.y;
  }
  if (m.a.x < 2.0 && min(half.x, half.y) <= 0.0) { d = 1.0; }
  let f = max(m.c.x, u.clip.y);
  var k = 1.0 - smoothstep(-f, f, d);
  k = select(k, 1.0 - k, m.c.w > 0.5);
  return k * m.c.z;
}
@fragment fn fs(v: VOut) -> @location(0) vec4f {
  // Маска живёт в координатах клипа, а рисуем, возможно, уже в координатах кадра.
  let p = vec2f(dot(u.cx.xyz, vec3f(v.uv, 1.0)), dot(u.cy.xyz, vec3f(v.uv, 1.0)));
  var k = 0.0; let n = i32(u.count);
  if (n == 0) { k = 1.0; }
  for (var i = 0; i < n; i++) {
    let m = u.m[i]; let a = one(m, p);
    if (i == 0) { k = select(a, 1.0 - a, m.a.y == 1.0); }
    else if (m.a.y == 0.0) { k = max(k, a); }
    else if (m.a.y == 1.0) { k = k * (1.0 - a); }
    else { k = k * a; }
  }
  k *= u.amount;
  let fx = textureSampleLevel(src, smp, v.uv, 0.0);
  if (u.clip.z > 0.5) { return fx * k; }
  return mix(textureSampleLevel(orig, smp, v.uv, 0.0), fx, k);
}
`;

const KIND: Record<string, number> = { rectangle: 0, ellipse: 1, linear: 2, path: 3 };

/** Кривые Безье в ломаную: на прямые точек не тратим, длинным дугам достаётся больше. */
export function flatten(nodes: readonly PathNode[], limit = PATH_POINTS): { x: number; y: number }[] {
  const segments = nodes.map((a, i) => { const b = nodes[(i + 1) % nodes.length]!; return { a, b, bent: !!(a.out || b.in) }; });
  const bent = segments.filter((s) => s.bent).length;
  const each = Math.max(1, Math.min(24, Math.floor((limit - (segments.length - bent)) / Math.max(1, bent))));
  return segments.flatMap(({ a, b, bent: curved }) => {
    if (!curved) return [{ x: a.x, y: a.y }];
    const [p, q] = [{ x: a.x + (a.out?.x ?? 0), y: a.y + (a.out?.y ?? 0) }, { x: b.x + (b.in?.x ?? 0), y: b.y + (b.in?.y ?? 0) }];
    return Array.from({ length: each }, (_, i) => {
      const t = i / each;
      const [k0, k1, k2, k3] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      return { x: k0 * a.x + k1 * p.x + k2 * q.x + k3 * b.x, y: k0 * a.y + k1 * p.y + k2 * q.y + k3 * b.y };
    });
  }).slice(0, limit);
}
const drawable = (masks: readonly Mask[]) => masks.filter((m) => m.kind in KIND).slice(0, MAX_MASKS);
/** Контуры пера в этот момент, по одному на строку таблицы. */
export function pathRows(masks: readonly Mask[], t: Tick): PathNode[][] {
  return drawable(masks).flatMap((m) => (m.kind === 'path' && m.params.path ? [valueAt(m.params.path, t) as PathNode[]] : []));
}
const MODE = { add: 0, subtract: 1, intersect: 2 };

/** inverse: из координат рисунка в координаты клипа, две строки по три числа. */
export function packMasks(out: Float32Array, o: { width: number; height: number; amount: number; masks: readonly Mask[]; t: Tick; inverse: readonly number[]; clipAspect: number; cut: boolean }): void {
  const masks = drawable(o.masks);
  let row = 0;
  out.set([o.width, o.height, o.amount, masks.length, ...o.inverse.slice(0, 3), 0, ...o.inverse.slice(3, 6), 0, o.clipAspect, 0.75 / o.height, o.cut ? 1 : 0, 0]);
  masks.forEach((m, i) => {
    const p = (name: string) => { const a = m.params[name]; return a ? (valueAt(a, o.t) as number) : 0; };
    const at = 16 + i * FLOATS;
    const back = m.track ? invert(boxToQuad(m.track.box, valueAt(m.track.quad, o.t))) : FLAT;
    out.set([valueAt(m.feather, o.t), valueAt(m.expansion, o.t), valueAt(m.opacity, o.t), m.inverted ? 1 : 0, back[0]!, back[1]!, back[2]!, 0, back[3]!, back[4]!, back[5]!, 0, back[6]!, back[7]!, back[8]!, 0], at + 8);
    if (m.kind === 'path') {
      // Рамка контура и место его точек в таблице.
      const points = m.params.path ? flatten(valueAt(m.params.path, o.t) as PathNode[]) : [];
      const [xs, ys] = [points.map((q) => q.x), points.map((q) => q.y)];
      out.set([3, MODE[m.mode], Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), points.length, row++], at);
    } else out.set([KIND[m.kind]!, MODE[m.mode], p('x'), p('y'), p('width'), p('height'), (p('rotation') * Math.PI) / 180, p('radius')], at);
  });
}

/** Куда маска уехала к этому моменту. */
export const maskPlane = (m: Mask, t: Tick): Plane => (m.track ? boxToQuad(m.track.box, valueAt(m.track.quad, t)) : FLAT);
/** Контур маски на своём кадре, до трекинга, в долях клипа. aspect: ширина клипа к высоте. */
export function maskShape(m: Mask, t: Tick, aspect: number): Spot[] {
  if (m.kind === 'path') return m.params.path ? flatten(valueAt(m.params.path, t) as PathNode[]) : [];
  const p = (name: string) => { const a = m.params[name]; return a ? (valueAt(a, t) as number) : 0; };
  // Градиент делит весь кадр: вести его можно только вместе со всем кадром.
  if (m.kind === 'linear') return [{ x: 0.02, y: 0.02 }, { x: 0.98, y: 0.02 }, { x: 0.98, y: 0.98 }, { x: 0.02, y: 0.98 }];
  const a = (p('rotation') * Math.PI) / 180;
  const unit = m.kind === 'ellipse' ? Array.from({ length: 48 }, (_, i) => [Math.cos((i / 24) * Math.PI) / 2, Math.sin((i / 24) * Math.PI) / 2] as const) : ([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const);
  return unit.map(([u, v]) => { const [dx, dy] = [u * p('width') * aspect, v * p('height')]; return { x: p('x') + (dx * Math.cos(a) - dy * Math.sin(a)) / aspect, y: p('y') + dx * Math.sin(a) + dy * Math.cos(a) }; });
}
export const maskOutline = (m: Mask, t: Tick, aspect: number): Spot[] => { const plane = maskPlane(m, t); return maskShape(m, t, aspect).map((q) => through(plane, q.x, q.y)); };
