import { valueAt, type Mask, type Tick } from '@editor/schema';

export const MAX_MASKS = 8;
export const MASK_FLOATS = 16 + MAX_MASKS * 12;

/** Смешивает эффект с исходным по силе и маскам. keep: без эффекта, просто вырезает по маскам. */
export const maskShader = /* wgsl */ `
struct M { a: vec4f, b: vec4f, c: vec4f };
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
fn one(m: M, uv: vec2f) -> f32 {
  let asp = u.clip.x;
  let a = m.b.z; let v0 = (uv - m.a.zw) * vec2f(asp, 1.0);
  let v = vec2f(v0.x * cos(a) + v0.y * sin(a), -v0.x * sin(a) + v0.y * cos(a));
  let half = max(m.b.xy * vec2f(asp, 1.0) * 0.5 + m.c.y, vec2f(0.0));
  var d: f32;
  if (m.a.x == 0.0) { let r = m.b.w * min(half.x, half.y); let q = abs(v) - half + r; d = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r; }
  else if (m.a.x == 1.0) { let h = max(half, vec2f(0.0001)); let k = length(v / h); let g = length(v / (h * h)); d = select(k * (k - 1.0) / max(g, 0.0001), -min(h.x, h.y), k < 0.0001); }
  else { d = v.y - m.c.y; }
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

const KIND: Record<string, number> = { rectangle: 0, ellipse: 1, linear: 2 };
const MODE = { add: 0, subtract: 1, intersect: 2 };

/** inverse: из координат рисунка в координаты клипа, две строки по три числа. */
export function packMasks(out: Float32Array, o: { width: number; height: number; amount: number; masks: readonly Mask[]; t: Tick; inverse: readonly number[]; clipAspect: number; cut: boolean }): void {
  const masks = o.masks.filter((m) => m.kind in KIND).slice(0, MAX_MASKS);
  out.set([o.width, o.height, o.amount, masks.length, ...o.inverse.slice(0, 3), 0, ...o.inverse.slice(3, 6), 0, o.clipAspect, 0.75 / o.height, o.cut ? 1 : 0, 0]);
  masks.forEach((m, i) => {
    const p = (name: string) => { const a = m.params[name]; return a ? (valueAt(a, o.t) as number) : 0; };
    out.set([
      KIND[m.kind]!, MODE[m.mode], p('x'), p('y'), p('width'), p('height'), (p('rotation') * Math.PI) / 180, p('radius'),
      valueAt(m.feather, o.t), valueAt(m.expansion, o.t), valueAt(m.opacity, o.t), m.inverted ? 1 : 0,
    ], 16 + i * 12);
  });
}
