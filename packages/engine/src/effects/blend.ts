import { BLEND_MODES } from '@editor/schema';

/** Вырез: всё, что ниже, остаётся только внутри картинки (титр с knockout). */
export const KNOCKOUT = 100;

/** Режимы наложения (раздел 7.4). Формулы W3C там, где они есть, остальные как в Photoshop. Считаем в обычном sRGB. */
export const blendShader = /* wgsl */ `
struct U { mode: f32, opacity: f32, seed: f32, pad: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var src: texture_2d<f32>;
@group(0) @binding(3) var orig: texture_2d<f32>;
@group(0) @binding(4) var aux: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return vec4f(q * 2.0 - 1.0, 0.0, 1.0);
}
fn enc(c: vec3f) -> vec3f { return select(1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
fn lin(c: vec3f) -> vec3f { return select(pow((max(c, vec3f(0.0)) + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }
fn hash(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * vec3f(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
fn L(c: vec3f) -> f32 { return dot(c, vec3f(0.3, 0.59, 0.11)); }
fn clipc(c0: vec3f) -> vec3f { var c = c0; let l = L(c); let n = min(c.r, min(c.g, c.b)); let x = max(c.r, max(c.g, c.b));
  if (n < 0.0) { c = l + (c - l) * l / (l - n); } if (x > 1.0) { c = l + (c - l) * (1.0 - l) / (x - l); } return c; }
fn setl(c: vec3f, l: f32) -> vec3f { return clipc(c + (l - L(c))); }
fn sat(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
fn sets(c: vec3f, s: f32) -> vec3f { let n = min(c.r, min(c.g, c.b)); let d = sat(c); return select(vec3f(0.0), (c - n) * s / max(d, 0.000001), d > 0.000001); }
fn burn(b: f32, s: f32) -> f32 { if (b >= 0.9995) { return 1.0; } if (s <= 0.0005) { return 0.0; } return 1.0 - min(1.0, (1.0 - b) / s); }
fn dodge(b: f32, s: f32) -> f32 { if (b <= 0.0005) { return 0.0; } if (s >= 0.9995) { return 1.0; } return min(1.0, b / (1.0 - s)); }
fn hard(b: f32, s: f32) -> f32 { return select(1.0 - (1.0 - b) * (2.0 - 2.0 * s), b * 2.0 * s, s <= 0.5); }
fn soft(b: f32, s: f32) -> f32 {
  if (s <= 0.5) { return b - (1.0 - 2.0 * s) * b * (1.0 - b); }
  let d = select(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, b <= 0.25); return b + (2.0 * s - 1.0) * (d - b);
}
fn channel(m: i32, b: f32, s: f32) -> f32 {
  switch m {
${(() => {
  const f: Partial<Record<(typeof BLEND_MODES)[number], string>> = {
    darken: 'min(b, s)', multiply: 'b * s', 'color-burn': 'burn(b, s)', 'linear-burn': 'max(b + s - 1.0, 0.0)',
    lighten: 'max(b, s)', screen: 'b + s - b * s', 'color-dodge': 'dodge(b, s)', 'linear-dodge': 'min(b + s, 1.0)',
    overlay: 'hard(s, b)', 'soft-light': 'soft(b, s)', 'hard-light': 'hard(b, s)', 'vivid-light': 'select(dodge(b, 2.0 * s - 1.0), burn(b, 2.0 * s), s <= 0.5)',
    'linear-light': 'clamp(b + 2.0 * s - 1.0, 0.0, 1.0)', 'pin-light': 'select(max(b, 2.0 * s - 1.0), min(b, 2.0 * s), s <= 0.5)', 'hard-mix': 'select(0.0, 1.0, b + s >= 0.9995)',
    difference: 'abs(b - s)', exclusion: 'b + s - 2.0 * b * s', subtract: 'max(b - s, 0.0)', divide: 'select(min(b / max(s, 0.000001), 1.0), 1.0, s <= 0.0005)',
  };
  return BLEND_MODES.flatMap((m, i) => (f[m] ? [`    case ${i}: { return ${f[m]}; }`] : [])).join('\n');
})()}
    default: { return s; }
  }
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let at = vec2i(p.xy); let bd = textureLoad(orig, at, 0); var s = textureLoad(src, at, 0) * u.opacity; let m = i32(u.mode);
  if (m == ${BLEND_MODES.indexOf('dissolve')}) { let a = select(0.0, 1.0, hash(p.xy + u.seed) < s.a); s = vec4f(s.rgb / max(s.a, 0.00001) * a, a); return s + bd * (1.0 - s.a); }
  if (m == ${KNOCKOUT}) { return bd * mix(1.0, textureLoad(src, at, 0).a, u.opacity); }
  if (m == 0) { return s + bd * (1.0 - s.a); }
  let cb = clamp(enc(bd.rgb / max(bd.a, 0.00001)), vec3f(0.0), vec3f(1.0)); let cs = clamp(enc(s.rgb / max(s.a, 0.00001)), vec3f(0.0), vec3f(1.0)); var r: vec3f;
  if (m == ${BLEND_MODES.indexOf('hue')}) { r = setl(sets(cs, sat(cb)), L(cb)); }
  else if (m == ${BLEND_MODES.indexOf('saturation')}) { r = setl(sets(cb, sat(cs)), L(cb)); }
  else if (m == ${BLEND_MODES.indexOf('color')}) { r = setl(cs, L(cb)); }
  else if (m == ${BLEND_MODES.indexOf('luminosity')}) { r = setl(cb, L(cs)); }
  else if (m == ${BLEND_MODES.indexOf('darker-color')}) { r = select(cb, cs, L(cs) < L(cb)); }
  else if (m == ${BLEND_MODES.indexOf('lighter-color')}) { r = select(cb, cs, L(cs) > L(cb)); }
  else { r = vec3f(channel(m, cb.r, cs.r), channel(m, cb.g, cs.g), channel(m, cb.b, cs.b)); }
  return vec4f(s.rgb * (1.0 - bd.a) + bd.rgb * (1.0 - s.a) + lin(r) * s.a * bd.a, s.a + bd.a * (1.0 - s.a));
}
`;
export const blendIndex = (m: (typeof BLEND_MODES)[number]) => BLEND_MODES.indexOf(m);
