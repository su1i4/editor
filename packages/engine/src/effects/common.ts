import { type EffectDef, type EffectType } from '@editor/schema';

/** Общая часть всех шейдеров эффектов. Цвет в текстурах линейный и умножен на прозрачность. */
export const HEAD = /* wgsl */ `
struct U {
  size: vec2f, time: f32, frame: f32,
  seed: f32, pass_: f32, x: f32, y: f32,
  extra: vec4f,
  p: array<vec4f, 10>,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var src: texture_2d<f32>;
@group(0) @binding(3) var orig: texture_2d<f32>;
@group(0) @binding(4) var aux: texture_2d<f32>;

const PI = 3.14159265;
const LUMA = vec3f(0.2126, 0.7152, 0.0722);

struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut;
  o.pos = vec4f(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0);
  o.uv = q;
  return o;
}

fn T(uv: vec2f) -> vec4f { return textureSampleLevel(src, smp, uv, 0.0); }
fn O(uv: vec2f) -> vec4f { return textureSampleLevel(orig, smp, uv, 0.0); }
fn A(uv: vec2f) -> vec4f { return textureSampleLevel(aux, smp, uv, 0.0); }
fn inside(uv: vec2f) -> f32 { return select(0.0, 1.0, all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0))); }
fn Z(uv: vec2f) -> vec4f { return T(uv) * inside(uv); }
fn enc3(c: vec3f) -> vec3f { return select(1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
fn lin3(c: vec3f) -> vec3f { return select(pow((max(c, vec3f(0.0)) + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }
/** Обычный цвет, как его видит человек: sRGB, без умножения на прозрачность. */
fn show(c: vec4f) -> vec4f { return vec4f(enc3(c.rgb / max(c.a, 0.00001)), c.a); }
fn hide(c: vec4f) -> vec4f { return vec4f(lin3(c.rgb) * c.a, c.a); }
fn S(uv: vec2f) -> vec4f { return show(T(uv)); }
fn lum(c: vec3f) -> f32 { return dot(c, LUMA); }
fn aspect() -> f32 { return u.size.x / u.size.y; }
/** Сдвиг, заданный в долях высоты, в координаты текстуры. */
fn off(v: vec2f) -> vec2f { return vec2f(v.x / aspect(), v.y); }
/** Точка относительно центра в долях высоты. */
fn rel(uv: vec2f, c: vec2f) -> vec2f { return (uv - c) * vec2f(aspect(), 1.0); }
fn rot(v: vec2f, a: f32) -> vec2f { let s = sin(a); let c = cos(a); return vec2f(v.x * c - v.y * s, v.x * s + v.y * c); }
fn dir(a: f32) -> vec2f { return vec2f(cos(a), sin(a)); }
fn hash(p: vec2f) -> f32 {
  var q = fract(vec3f(p.xyx) * vec3f(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
fn hash2(p: vec2f) -> vec2f { return vec2f(hash(p), hash(p + vec2f(37.17, 91.7))); }
fn noise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), w.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), w.x), w.y);
}
fn fbm(p: vec2f) -> f32 { return 0.5 * noise(p) + 0.3 * noise(p * 2.03 + 7.1) + 0.2 * noise(p * 4.1 + 3.7); }
fn hsv(c: vec3f) -> vec3f {
  let hi = max(c.r, max(c.g, c.b)); let d = hi - min(c.r, min(c.g, c.b));
  var h = 0.0;
  if (d > 0.00001) {
    if (hi == c.r) { h = (c.g - c.b) / d; } else if (hi == c.g) { h = 2.0 + (c.b - c.r) / d; } else { h = 4.0 + (c.r - c.g) / d; }
  }
  return vec3f(fract(h / 6.0 + 1.0), select(0.0, d / hi, hi > 0.00001), hi);
}
fn rgb(c: vec3f) -> vec3f {
  let k = abs(fract(c.x + vec3f(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3f(1.0), clamp(k - 1.0, vec3f(0.0), vec3f(1.0)), c.y);
}
/** Половина ширины размытия в точках и вес: 1 / sigma = 2 / r. */
fn blur(uv: vec2f, d: vec2f, r: f32) -> vec4f {
  let n = clamp(ceil(r * u.size.y), 1.0, 48.0);
  var c = T(uv); var w = 1.0;
  // Широкое размытие берёт по две соседние точки за раз: выборка между ними уже их среднее.
  let wide = n > 3.0;
  for (var i = select(1.0, 1.5, wide); i < n + 1.0; i += select(1.0, 2.0, wide)) {
    let t = i / n; let k = exp(-2.0 * t * t) * select(1.0, 2.0, wide); let o = off(d * t * r);
    c += (T(uv + o) + T(uv - o)) * k; w += 2.0 * k;
  }
  return c / w;
}
fn blurAxis(uv: vec2f, r: f32) -> vec4f { return blur(uv, select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), u.pass_ == 0.0 || u.x > 0.5), r); }
`;

const SLOTS: Record<string, number> = { number: 1, bool: 1, choice: 1, lut: 0, curve: 0, image: 0, color: 3, point: 2 };

/** Делает из описания параметров функции p_имя(), чтобы в шейдерах не было номеров ячеек. */
export function paramFunctions(def: Pick<EffectDef, 'params'>): string {
  let at = 0;
  const cell = (i: number) => `u.p[${i >> 2}].${'xyzw'[i & 3]}`;
  return Object.entries(def.params).map(([name, p]) => {
    const n = SLOTS[p.type]!;
    if (!n) return '';
    const cells = Array.from({ length: n }, (_, i) => cell(at + i));
    at += n;
    return n === 1 ? `fn p_${name}() -> f32 { return ${cells[0]}; }` : `fn p_${name}() -> vec${n}f { return vec${n}f(${cells.join(', ')}); }`;
  }).join('\n');
}

/** Раскладывает значения по ячейкам в том же порядке. Проценты приходят в долях, углы в радианах. */
export function packParams(def: Pick<EffectDef, 'params'>, read: (name: string) => unknown, out: Float32Array, at: number): void {
  for (const [name, p] of Object.entries(def.params)) {
    const v = read(name) ?? p.value;
    if (p.type === 'number') out[at++] = (v as number) * (p.unit === '%' ? 0.01 : p.unit === '°' ? Math.PI / 180 : 1);
    else if (p.type === 'bool') out[at++] = v ? 1 : 0;
    else if (p.type === 'choice') out[at++] = Math.max(0, p.options.indexOf(v as string));
    else if (p.type === 'color') for (const i of [1, 3, 5]) out[at++] = parseInt((v as string).slice(i, i + 2), 16) / 255;
    else if (p.type === 'point') {
      out[at++] = (v as { x: number }).x;
      out[at++] = (v as { y: number }).y;
    }
  }
}

/** Проход: имя шейдера и чем его кормить. aux: таблица, кривая или прошлый кадр. */
export type Pass = { code: string; aux?: 'curve' | 'hsl' | 'lut' | 'matte' | { back: number }; x?: number };
export type EffectShaders = Record<EffectType, Pass[]>;
