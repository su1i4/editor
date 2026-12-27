import { type TransitionType } from '@editor/schema';

/**
 * Шейдеры переходов. src: уходящая картинка, orig: приходящая, обе уже стоят в кадре.
 * p это ход перехода 0..1. При 0 видна первая картинка, при 1 вторая, без остатка. aux: прошлый проход или карта.
 */
export const TRANSITION_HEAD = /* wgsl */ `
fn P() -> f32 { return u.x; }
fn soft3(x: f32) -> f32 { let t = clamp(x, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
/** Горб: 0 на краях, 1 посередине. */
fn bump() -> f32 { return sin(P() * PI); }
fn OZ(uv: vec2f) -> vec4f { return O(uv) * inside(uv); }
/** За краем картинка продолжается зеркально: при быстром движении не видно чёрных полей. */
fn tile(uv: vec2f) -> vec2f { let f = abs(uv) % vec2f(2.0); return select(f, 2.0 - f, f > vec2f(1.0)); }
fn both(uv: vec2f, k: f32) -> vec4f { return mix(T(uv), O(uv), k); }
/** Обычное растворение: смешиваем цвет так, как его видит глаз. */
fn melt(a: vec4f, b: vec4f, k: f32) -> vec4f {
  let x = show(a); let y = show(b); let al = mix(x.a, y.a, k);
  return hide(vec4f((x.rgb * x.a * (1.0 - k) + y.rgb * y.a * k) / max(al, 0.00001), al));
}
/** x: когда эта точка сменится, 0..1. s: ширина мягкого края. */
fn gate(x: f32, s0: f32) -> f32 { let s = max(s0, 0.002); let e = P() * (1.0 + s); return 1.0 - smoothstep(e - s, e, clamp(x, 0.0, 1.0)); }
fn along(uv: vec2f, a: f32) -> f32 {
  let d = dir(a); let reach = 0.5 * (aspect() * abs(d.x) + abs(d.y));
  return dot(rel(uv, vec2f(0.5)), d) / reach * 0.5 + 0.5;
}
fn side(i: f32) -> vec2f { return select(select(select(vec2f(0.0, -1.0), vec2f(0.0, 1.0), i == 2.0), vec2f(-1.0, 0.0), i == 1.0), vec2f(1.0, 0.0), i == 0.0); }
fn zoomed(uv: vec2f, c: vec2f, s: f32) -> vec2f { return tile(c + (uv - c) / s); }
fn farthest(c: vec2f) -> f32 { return length(max(c, 1.0 - c) * vec2f(aspect(), 1.0)); }
`;

const gated = (x: string, s = 'p_softness()') => `return mix(T(uv), O(uv), gate(${x}, ${s}));`;
/** Наезд: обе картинки растут, на середине одна сменяет другую. from и to: масштабы первой и второй. */
const zoom = (a: string, b: string) => `let e = soft3(P()); let k = smoothstep(0.35, 0.65, P()); var c = vec4f(0.0); let j = hash(uv * u.size);
  for (var i = 0; i < 12; i++) { let s = 1.0 + bump() * p_blur() * 0.35 * (f32(i) + j - 6.0) / 6.0; c += mix(T(zoomed(uv, p_center(), ${a} * s)), O(zoomed(uv, p_center(), ${b} * s)), k); } return c / 12.0;`;

export const TRANSITION_SHADERS: Record<Exclude<TransitionType, 'constantPower' | 'constantGain' | 'exponential'>, string[]> = {
  cross: ['return melt(T(uv), O(uv), P());'],
  film: ['return mix(T(uv), O(uv), P());'],
  dipBlack: ['let k = abs(P() * 2.0 - 1.0); let c = select(T(uv), O(uv), P() > 0.5); return vec4f(lin3(enc3(c.rgb) * k), mix(1.0, c.a, k));'],
  dipWhite: ['let k = abs(P() * 2.0 - 1.0); let c = select(T(uv), O(uv), P() > 0.5); return vec4f(lin3(mix(vec3f(1.0), enc3(c.rgb), k)), mix(1.0, c.a, k));'],
  additive: ['let c = T(uv) * min(1.0, 2.0 - 2.0 * P()) + O(uv) * min(1.0, 2.0 * P()); return min(c, vec4f(1.0));'],

  push: ['let d = side(p_side()); let e = soft3(P()); return Z(uv + d * e) + OZ(uv + d * (e - 1.0));'],
  slide: ['let q = uv + side(p_side()) * (soft3(P()) - 1.0); return select(T(uv), O(q), inside(q) > 0.5);'],
  whip: [`let d = side(p_side()); let e = soft3(soft3(P())); var c = vec4f(0.0); let j = hash(uv * u.size);
    for (var i = 0; i < 24; i++) { let q = uv + d * (e + bump() * bump() * p_blur() * 0.5 * (f32(i) + j - 12.0) / 24.0);
      let far = dot(q - 0.5, d) > 0.5; c += select(T(tile(q)), O(tile(q - d)), far); } return c / 24.0;`],
  zoomIn: [zoom('(1.0 + 2.0 * e)', '(0.4 + 0.6 * e)')],
  zoomOut: [zoom('(1.0 - 0.6 * e)', '(3.0 - 2.0 * e)')],
  spin: [`let w = select(-1.0, 1.0, p_turn() == 0.0); let e = soft3(P()); let k = smoothstep(0.35, 0.65, P()); var c = vec4f(0.0); let j = hash(uv * u.size); let v = rel(uv, vec2f(0.5));
    for (var i = 0; i < 12; i++) { let b = bump() * p_blur() * 0.6 * (f32(i) + j - 6.0) / 6.0;
      c += mix(T(tile(0.5 + off(rot(v, -w * (e * PI * 0.5 + b))))), O(tile(0.5 + off(rot(v, w * ((1.0 - e) * PI * 0.5 - b))))), k); } return c / 12.0;`],

  wipe: [gated('along(uv, p_angle())')],
  radialWipe: [`let q = select(uv, 1.0 - uv, vec2<bool>(p_corner() == 1.0 || p_corner() == 2.0, p_corner() >= 2.0)); ${gated('atan2(q.y, q.x * aspect()) / (PI * 0.5)')}`],
  clock: [`let v = rel(uv, p_center()); let a = fract(atan2(select(-v.x, v.x, p_turn() == 0.0), -v.y) / (2.0 * PI) + 1.0); ${gated('a')}`],
  blinds: [gated('fract(along(uv, p_angle()) * p_count() * 0.99999)')],
  iris: [`let v = abs(rel(uv, p_center())); let m = max(p_center(), 1.0 - p_center()) * vec2f(aspect(), 1.0); var x: f32;
    if (p_shape() == 0.0) { x = length(v) / length(m); } else if (p_shape() == 1.0) { x = (v.x + v.y) / (m.x + m.y); } else if (p_shape() == 2.0) { x = max(v.x / m.x, v.y / m.y); }
    else { let w = rel(uv, p_center()); x = length(w) * (1.0 + 0.55 * cos(5.0 * atan2(w.x, w.y) + PI)) / (1.55 * length(m)); } ${gated('x')}`],
  gradient: [`let q = uv * vec2f(aspect(), 1.0); var x: f32;
    if (p_pattern() == 1.0) { x = (uv.x + uv.y) * 0.5; } else if (p_pattern() == 2.0) { let l = length(rel(uv, vec2f(0.5))) / farthest(vec2f(0.5)); x = fract(l * 5.0) * 0.6 + l * 0.4; }
    else if (p_pattern() == 3.0) { x = length(fract(q * 8.0) - 0.5) * 1.1 + noise(floor(q * 8.0) + 3.0) * 0.22; } else if (p_pattern() == 4.0 && u.y > 0.5) { x = lum(enc3(A(uv).rgb)); }
    else { x = (fbm(q * 3.5 + u.seed) - 0.18) / 0.64; } ${gated('x')}`],

  glitch: [`let b = bump(); let f = floor(u.time * 24.0); let row = floor(uv.y * 22.0); let h = hash(vec2f(row, f + u.seed)); let bigger = hash(vec2f(floor(uv.y * 6.0), f + 9.0));
    let s = b * p_strength() * ((h - 0.5) * 0.25 * step(0.55, h) + (bigger - 0.5) * 0.2 * step(0.6, bigger)); let q = tile(uv + vec2f(s, 0.0)); let sp = vec2f(b * p_strength() * 0.02, 0.0);
    let k = select(0.0, 1.0, hash(vec2f(row, 3.0 + floor(u.time * 12.0))) * 0.8 + 0.1 < P()); let r = both(tile(q + sp), k); let g = both(q, k); let l = both(tile(q - sp), k); return vec4f(r.r, g.g, l.b, g.a);`],
  filmBurn: [`let c = melt(T(uv), O(uv), smoothstep(0.3, 0.7, P())); let q = uv * vec2f(aspect(), 1.0); let n = fbm(q * 1.4 + vec2f(u.time * 0.9, u.seed)); let b = bump();
    let heat = smoothstep(1.0 - b * 0.85, 1.35 - b * 0.6, n + 0.35 * (1.0 - uv.x) + b * 0.25) * b * p_strength() * 0.6; return vec4f(c.rgb + (lin3(p_color()) * 1.6 + vec3f(0.5) * heat) * heat * c.a, c.a);`],
  blur: [
    `let k = smoothstep(0.25, 0.75, P()); let r = p_radius() * bump(); var c = vec4f(0.0); var w = 0.0; for (var i = -24.0; i <= 24.0; i += 1.0) { let g = exp(-2.0 * i * i / 576.0); c += both(uv + off(vec2f(r * i / 24.0, 0.0)), k) * g; w += g; } return c / w;`,
    'let r = p_radius() * bump(); var c = vec4f(0.0); var w = 0.0; for (var i = -24.0; i <= 24.0; i += 1.0) { let g = exp(-2.0 * i * i / 576.0); c += A(uv + vec2f(0.0, r * i / 24.0)) * g; w += g; } return c / w;',
  ],
  pixels: [`let s = off(vec2f(max(p_size() * bump(), 1.0 / u.size.y))); let q = (floor(uv / s) + 0.5) * s; return both(clamp(q, vec2f(0.0), vec2f(1.0)), smoothstep(0.35, 0.65, P()));`],
  warp: [`let q = uv * vec2f(aspect(), 1.0) / p_size(); let v = (vec2f(noise(q + u.seed), noise(q + 41.0)) - 0.5) * p_strength(); let e = soft3(P());
    return melt(T(tile(uv + off(v * e))), O(tile(uv - off(v * (1.0 - e)))), e);`],
  ink: [`let v = rel(uv, vec2f(0.5)); let q = uv * vec2f(aspect(), 1.0) / p_size(); let x = clamp(length(v) / farthest(vec2f(0.5)) * 0.55 + (fbm(q * 2.0 + u.seed) - 0.2) * 0.75, 0.0, 1.0);
    let k = gate(x, p_softness()); let rim = 4.0 * k * (1.0 - k); let c = mix(T(uv), O(uv), k); return vec4f(c.rgb * (1.0 - 0.45 * rim), c.a);`],
  // Лист заворачивается на цилиндр радиуса r. x: вдоль движения, в высотах кадра.
  page: [`let d = side(p_side()); let size = select(1.0, aspect(), d.x != 0.0); let r = p_radius(); let x = (dot(uv - 0.5, d) + 0.5) * size;
    let f = mix(size, -PI * r - 0.01, P()); let to = d / size;
    if (x > f + r) { let far = (x - f - r) / r; let c = O(uv); return vec4f(c.rgb * (1.0 - 0.45 * exp(-3.0 * far) * step(0.001, P())), c.a); }
    if (x > f) { let a = asin(clamp((x - f) / r, 0.0, 1.0)); let back = f + r * (PI - a); let front = f + r * a;
      if (back <= size) { let c = T(uv + to * (back - x)); return vec4f(mix(c.rgb, vec3f(0.75) * c.a, 0.7) * (0.55 + 0.45 * cos(a)), c.a); }
      if (front <= size) { let c = T(uv + to * (front - x)); return vec4f(c.rgb * (0.6 + 0.4 * cos(a)), c.a); }
      let c = O(uv); return vec4f(c.rgb * (1.0 - 0.45 * step(0.001, P())), c.a); }
    let over = f + PI * r + (f - x);
    if (over <= size) { let c = T(uv + to * (over - x)); return vec4f(mix(c.rgb, vec3f(0.75) * c.a, 0.7), c.a); }
    return T(uv);`],
};
