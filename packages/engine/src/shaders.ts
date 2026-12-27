import { gamutMatrix } from '@editor/schema';
/**
 * Слой рисуется в линейном свете в rgba16float, в конце вывод в sRGB.
 * external читает кадр декодера без копирования. texture нужен браузерам без importExternalTexture.
 * linear рисует картинку, которая уже прошла эффекты.
 */
export type SourceKind = 'external' | 'texture' | 'linear';
export const LAYER_FLOATS = 36;
/** Обычный клип: без обрезки, без цвета и почти без уменьшения. Для него хватает одной выборки на точку. */
export function isPlain(d: Float32Array, width: number, height: number): boolean {
  const neutral = d[8] === 0 && d[9] === 1 && d[10] === 1 && d[11] === 0 && d[12] === 0 && d[13] === 0 && d[14] === 0 && d[15] === 0;
  const turned = d[6]! % 2 === 1;
  const across = Math.hypot(d[0]! * width, d[1]! * height) / 2;
  const down = Math.hypot(d[2]! * width, d[3]! * height) / 2;
  const [sw, sh] = [1 / d[18]!, 1 / d[19]!];
  return neutral && Math.max((turned ? sh : sw) / across, (turned ? sw : sh) / down) < 2;
}

export const layerShader = (mode: SourceKind, plain = false) => /* wgsl */ `
struct Layer {
  ab: vec4f,     // оси клипа в clip space: ширина xy, высота zw
  c: vec4f,      // левый верхний угол, поворот исходника (0..3), прозрачность
  color: vec4f,  // экспозиция, контраст, насыщенность, температура
  crop: vec4f,   // слева, сверху, справа, снизу
  edge: vec4f,   // растушёвка в долях высоты, пропорции клипа, полточки исходника по x и y
  fix: mat3x4f,  // поправка цветовой метки: по строке на канал
  flags: vec4f,  // x: есть поправка
};
@group(0) @binding(0) var<uniform> layer: Layer;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var src: ${mode === 'external' ? 'texture_external' : 'texture_2d<f32>'};

struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) q: vec2f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let q = vec2f(f32(i & 1u), f32(i >> 1u));
  var o: VOut;
  o.pos = vec4f(layer.c.xy + layer.ab.xy * q.x + layer.ab.zw * q.y, 0.0, 1.0);
  o.q = q;
  let r = u32(layer.c.z);
  if (r == 1u) { o.uv = vec2f(q.y, 1.0 - q.x); }
  else if (r == 2u) { o.uv = 1.0 - q; }
  else if (r == 3u) { o.uv = vec2f(1.0 - q.y, q.x); }
  else { o.uv = q; }
  return o;
}

fn toLinear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn read(uv: vec2f) -> vec4f {
  ${mode === 'linear' ? 'return textureSampleLevel(src, smp, uv, 0.0);' : `
  let raw = ${mode === 'external' ? 'textureSampleBaseClampToEdge(src, smp, uv)' : 'textureSampleLevel(src, smp, uv, 0.0)'};
  // Кадр с прозрачностью приходит умноженным на неё, а гамму снимают с чистого цвета.
  var c = raw.rgb / max(raw.a, 0.00001);
  if (layer.flags.x > 0.5) { c = vec4f(c, 1.0) * layer.fix; }
  return vec4f(toLinear(clamp(c, vec3f(0.0), vec3f(1.0))) * raw.a, raw.a);`}
}

@fragment fn fs(v: VOut) -> @location(0) vec4f {
${plain ? '  return read(v.uv) * layer.c.w;' : `
  let dx = dpdx(v.uv); let dy = dpdy(v.uv);
  // Картинка уменьшена: берём несколько точек исходника, иначе тонкие линии мерцают.
  let reach = length(vec2f(length(dx / layer.edge.zw), length(dy / layer.edge.zw)));
  var s: vec4f;
  if (reach > 3.0) {
    s = vec4f(0.0);
    for (var j = 0; j < 4; j++) { for (var i = 0; i < 4; i++) { s += read(v.uv + dx * (f32(i) - 1.5) * 0.25 + dy * (f32(j) - 1.5) * 0.25); } }
    s /= 16.0;
  } else { s = read(v.uv); }

  var c = s.rgb / max(s.a, 0.00001);
  ${mode === 'linear' ? '' : `
  let luma = vec3f(0.2126, 0.7152, 0.0722);
  let t = layer.color.w;
  let gain = vec3f(1.0 + 0.3 * t, 1.0, 1.0 - 0.3 * t);
  c = c * gain / dot(gain, luma);
  c = c * exp2(layer.color.x);
  if (layer.color.y != 1.0) { c = 0.18 * pow(max(c, vec3f(0.0)) / 0.18, vec3f(layer.color.y)); }
  c = max(mix(vec3f(dot(c, luma)), c, layer.color.z), vec3f(0.0));`}

  // Кадрирование с растушёвкой внутрь. Края без растушёвки сглаживаются на полточки.
  var k = 1.0;
  if (any(layer.crop != vec4f(0.0))) {
    let a = layer.edge.y; let f = layer.edge.x;
    let d = vec4f((v.q.x - layer.crop.x) * a, v.q.y - layer.crop.y, (1.0 - layer.crop.z - v.q.x) * a, 1.0 - layer.crop.w - v.q.y);
    let w = max(vec4f(f), fwidth(d));
    let e = select(vec4f(1.0), smoothstep(vec4f(0.0), w, d + select(vec4f(0.0), w * 0.5, w > vec4f(f))), layer.crop > vec4f(0.0));
    k = e.x * e.y * e.z * e.w;
  }
  let o = s.a * k * layer.c.w;
  return vec4f(c * o, o);`}
}
`;

const TO_P3 = gamutMatrix('rec709', 'p3');
/** alpha: прозрачный фон, цвет не умножен на прозрачность. Иначе фон чёрный. */
/** Как показывать на экране (CC-06): p3 для широкого экрана, warn красит полосами цвет вне охвата и пересвет. */
export type ViewMode = { p3: boolean; warn: boolean };
export const outputShader = (alpha: boolean, view: ViewMode = { p3: false, warn: false }) => /* wgsl */ `
@group(0) @binding(0) var comp: texture_2d<f32>;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(q * 2.0 - 1.0, 0.0, 1.0);
}

fn toSrgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}

@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  ${view.warn || view.p3 ? 'var' : 'let'} c = textureLoad(comp, vec2i(p.xy), 0);
  ${view.warn ? 'let bad = any(c.rgb < vec3f(-0.004)) || any(c.rgb > vec3f(1.004)) || all(c.rgb >= vec3f(0.995)); let stripe = fract((p.x + p.y) / 12.0) < 0.5;' : ''}
  ${view.p3 ? `c = vec4f(mat3x3f(${[0, 3, 6, 1, 4, 7, 2, 5, 8].map((i) => TO_P3[i]!.toFixed(9)).join(', ')}) * c.rgb, c.a);` : ''}
  ${view.warn ? 'if (bad && stripe) { return vec4f(1.0, 0.1, 0.75, 1.0); }' : ''}
  ${alpha
    ? 'return vec4f(toSrgb(clamp(c.rgb / max(c.a, 0.0001), vec3f(0.0), vec3f(1.0))), c.a);'
    : 'return vec4f(toSrgb(clamp(c.rgb, vec3f(0.0), vec3f(1.0))), 1.0);'}
}
`;
