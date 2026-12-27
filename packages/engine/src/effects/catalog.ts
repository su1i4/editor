import { gamutMatrix, LOG_GAMUT, LOG_PROFILES, type EffectType } from '@editor/schema';
import type { Pass } from './common';

const one = (code: string): Pass[] => [{ code }];
/** Подготовка, размытие по двум осям, сборка. */
const blurred = (first: string, radius: string, last: string): Pass[] => [
  { code: first }, { code: `return blur(uv, vec2f(1.0, 0.0), ${radius});` }, { code: `return blur(uv, vec2f(0.0, 1.0), ${radius});` }, { code: last },
];
/** Обычный цвет туда и обратно: тело меняет c.rgb. */
const grade = (body: string): Pass[] => one(`var c = S(uv); let k = lum(c.rgb); ${body} return hide(vec4f(clamp(c.rgb, vec3f(0.0), vec3f(1.0)), c.a));`);
/** Искажение: тело считает, откуда взять точку. */
const warp = (body: string, edge = 'Z'): Pass[] => one(`${body} return ${edge}(q);`);

const SOBEL = `
  let e = vec2f(1.0 / u.size.x, 1.0 / u.size.y) * max(1.0, W * u.size.y);
  var g = vec2f(0.0);
  for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
    let l = lum(S(uv + vec2f(f32(i), f32(j)) * e).rgb);
    g += vec2f(f32(i) * select(1.0, 2.0, j == 0), f32(j) * select(1.0, 2.0, i == 0)) * l;
  } }`;
/** Насколько цвет похож на образец: 1 внутри допуска, плавно до 0. */
const NEAR = (c: string) => `let hs = hsv(c.rgb); let hk = hsv(${c}); let dh = abs(fract(hs.x - hk.x + 0.5) - 0.5) * 2.0;
  let d = length(vec3f(dh * min(hs.y, hk.y) * 2.0, (hs.y - hk.y) * 0.7, (hs.z - hk.z) * 0.35));
  let near = 1.0 - smoothstep(p_tolerance(), p_tolerance() + max(p_softness(), 0.001), d);`;
const FLOW = `vec2f(noise(uv * vec2f(aspect(), 1.0) / p_size() + u.seed + u.time * p_speed()), noise(uv * vec2f(aspect(), 1.0) / p_size() + 57.0 + u.seed - u.time * p_speed())) - 0.5`;

/** Все шейдеры каталога. Описание параметров лежит в schema/src/effects.ts. */
/** Цифры табло: семь сегментов, рисуются формулой и поэтому чёткие в любом размере. 10 двоеточие, 11 точка. */
const BOARD = `
const SEGMENTS = array<u32, 10>(0x3Fu, 0x06u, 0x5Bu, 0x4Fu, 0x66u, 0x6Du, 0x7Du, 0x07u, 0x7Fu, 0x6Fu);
fn bar(p: vec2f, a: vec2f, b: vec2f) -> f32 { let e = b - a; return length(p - a - e * clamp(dot(p - a, e) / dot(e, e), 0.0, 1.0)); }
fn put(g: ptr<function, array<i32, 11>>, n: i32, v: i32) -> i32 { (*g)[n] = (v / 10) % 10; (*g)[n + 1] = v % 10; return n + 2; }
/** p: от левого верхнего угла знака, высота 1, ширина цифры 0.5. */
fn glyph(p: vec2f, k: i32) -> f32 {
  if (k == 10) { return min(length(p - vec2f(0.09, 0.32)), length(p - vec2f(0.09, 0.68))) - 0.065; }
  if (k == 11) { return length(p - vec2f(0.09, 0.93)) - 0.065; }
  let l = 0.07; let r = 0.43; let t = 0.07; let m = 0.5; let b = 0.93; let s = SEGMENTS[k]; let g = 0.045; var d = 1e3;
  if ((s & 1u) != 0u) { d = min(d, bar(p, vec2f(l + g, t), vec2f(r - g, t))); } if ((s & 2u) != 0u) { d = min(d, bar(p, vec2f(r, t + g), vec2f(r, m - g))); }
  if ((s & 4u) != 0u) { d = min(d, bar(p, vec2f(r, m + g), vec2f(r, b - g))); } if ((s & 8u) != 0u) { d = min(d, bar(p, vec2f(l + g, b), vec2f(r - g, b))); }
  if ((s & 16u) != 0u) { d = min(d, bar(p, vec2f(l, m + g), vec2f(l, b - g))); } if ((s & 32u) != 0u) { d = min(d, bar(p, vec2f(l, t + g), vec2f(l, m - g))); }
  if ((s & 64u) != 0u) { d = min(d, bar(p, vec2f(l + g, m), vec2f(r - g, m))); }
  return d - 0.06;
}
fn wide(k: i32) -> f32 { return select(0.62, 0.3, k >= 10); }
fn board(uv: vec2f, g: ptr<function, array<i32, 11>>, n: i32, at: vec2f, size: f32, c: vec3f, plate: f32, opacity: f32) -> vec4f {
  var all = -0.12; for (var i = 0; i < n; i++) { all += wide((*g)[i]); }
  let p = rel(uv, at) / size + vec2f(all * 0.5, 0.5); let px = 1.0 / (u.size.y * size); var out = T(uv);
  if (plate > 0.0) { let h = vec2f(all, 1.0) * 0.5 + 0.22; let q = abs(p - vec2f(all, 1.0) * 0.5) - h + 0.15; let d = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - 0.15; out = over(out, vec3f(0.0), clamp(0.5 - d / px, 0.0, 1.0) * plate * opacity); }
  if (p.y < -0.1 || p.y > 1.1) { return out; }
  var x = 0.0; var d = 1e3;
  for (var i = 0; i < n; i++) { let k = (*g)[i]; if (abs(p.x - x - wide(k) * 0.5) < 0.6) { d = min(d, glyph(p - vec2f(x, 0.0), k)); } x += wide(k); }
  return over(out, c, clamp(0.5 - d / px, 0.0, 1.0) * opacity);
}`;

export const SHADERS: Record<EffectType, Pass[]> = {
  // ---------- цвет ----------
  basic: one(`
    let t = T(uv); var l = t.rgb / max(t.a, 0.00001);
    let k = 0.01;
    let gain = vec3f(1.0 + 0.35 * p_temperature() * k + 0.12 * p_tint() * k, 1.0 - 0.2 * p_tint() * k, 1.0 - 0.35 * p_temperature() * k + 0.12 * p_tint() * k);
    l = l * gain / dot(gain, LUMA) * exp2(p_exposure());
    var c = enc3(l);
    let y = clamp(lum(c), 0.0, 1.0);
    // Каждая ручка тянет свой участок яркости, края остаются на месте.
    let hi = smoothstep(0.35, 0.95, y); let lo = 1.0 - smoothstep(0.05, 0.65, y);
    var n = y + 0.28 * p_highlights() * k * hi * (1.0 - y * 0.6) + 0.28 * p_shadows() * k * lo * (0.35 + y) ;
    n += 0.25 * p_whites() * k * y * y * y + 0.25 * p_blacks() * k * pow(1.0 - y, 3.0);
    let co = p_contrast() * k;
    n = 0.5 + (n - 0.5) * select(1.0 + co, 1.0 + co * 0.8, co < 0.0) + 0.0;
    c = max(c + (n - y), vec3f(0.0)) ;
    let g = lum(c); let mx = max(c.r, max(c.g, c.b)); let mn = min(c.r, min(c.g, c.b));
    let sat = 1.0 + p_saturation() * k + p_vibrance() * k * (1.0 - clamp(mx - mn, 0.0, 1.0)) * 0.8;
    c = max(vec3f(g) + (c - g) * max(sat, 0.0), vec3f(0.0));
    return vec4f(lin3(c) * t.a, t.a);`),
  curves: [{ aux: 'curve', code: `
    var c = clamp(S(uv), vec4f(0.0), vec4f(1.0));
    let at = (c.rgb * 255.0 + 0.5) / 256.0;
    return hide(vec4f(A(vec2f(at.r, 0.5)).r, A(vec2f(at.g, 0.5)).g, A(vec2f(at.b, 0.5)).b, c.a));` }],
  // Сигнал камеры в линейный свет сцены, потом из охвата камеры в Rec.709. Всё, что ярче белого, сохраняется для следующих эффектов.
  log: one(`let t = T(uv); let v = enc3(t.rgb / max(t.a, 0.00001)); let id = i32(p_profile()); var l = LOG_TO_709[id] * vec3f(decodeLog(v.r, id), decodeLog(v.g, id), decodeLog(v.b, id)) * exp2(p_exposure());
    let top = max(l.r, max(l.g, l.b)); let knee = 0.6;
    if (p_rolloff() > 0.0 && top > knee) { let down = knee + (1.0 - knee) * (1.0 - exp(-(top - knee) / (1.0 - knee))); l *= mix(1.0, down / top, p_rolloff()); }
    return vec4f(l * t.a, t.a);`),
  // Lift, gamma и gain считаются в обычном цвете, как их крутит колорист. В режиме log каждое колесо сдвигает только свой участок яркости.
  wheels: one(`let t = T(uv); let l = t.rgb / max(t.a, 0.00001); var c = sign(l) * enc3(abs(l)); let k = 0.01;
    let s = turn(p_shadows()) + p_shadowsLevel() * k; let m = turn(p_mids()) + p_midsLevel() * k; let h = turn(p_highlights()) + p_highlightsLevel() * k; let o = turn(p_offset()) + p_offsetLevel() * k;
    if (p_mode() == 0.0) {
      c = (c + s * 0.3 * (1.0 - c)) * (1.0 + h * 0.6);
      c = sign(c) * pow(abs(c), exp2(-m));
    } else {
      let y = clamp(lum(c), 0.0, 1.0); let lo = 1.0 - smoothstep(0.0, 0.45, y); let hi = smoothstep(0.5, 1.0, y);
      c += (s * lo + m * (1.0 - lo) * (1.0 - hi) + h * hi) * 0.3;
    }
    c += o * 0.2; let g = lum(c); c = vec3f(g) + (c - g) * max(1.0 + p_saturation() * k, 0.0);
    return vec4f(sign(c) * lin3(abs(c)) * t.a, t.a);`),
  hslCurves: [{ aux: 'hsl', code: `let t = S(uv); var c = max(t.rgb, vec3f(0.0)); let q = hsv(c); let y0 = lum(c);
    let at = (vec3f(q.x, clamp(y0, 0.0, 1.0), clamp(q.y, 0.0, 1.0)) * 255.0 + 0.5) / 256.0;
    let some = smoothstep(0.02, 0.15, q.y);
    let turned = rgb(vec3f(q.x + (A(vec2f(at.x, 0.3)).r - 0.5) * some, q.yz)); let g = lum(turned);
    // Поворот тона не должен менять яркость.
    c = turned * select(1.0, y0 / g, g > 0.0001);
    let sat = mix(1.0, A(vec2f(at.x, 0.1)).r * 2.0, some) * A(vec2f(at.y, 0.7)).r * 2.0 * A(vec2f(at.z, 0.9)).r * 2.0;
    c = vec3f(y0) + (c - y0) * sat;
    c = c * exp2((A(vec2f(at.x, 0.5)).r - 0.5) * 3.0 * some);
    return hide(vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), t.a));` }],
  // Матте по тону, насыщенности и яркости, чистка и размытие, потом коррекция только внутри него.
  secondary: [
    { code: `let c = S(uv); let q = hsv(c.rgb); let y = lum(c.rgb); let d = abs(fract(q.x - p_hue() / (2.0 * PI) + 0.5) - 0.5) * 2.0 * PI;
      var a = 1.0 - smoothstep(p_hueWidth() * 0.5, p_hueWidth() * 0.5 + p_hueSoft() + 0.0001, d); if (p_hueWidth() >= 2.0 * PI - 0.001) { a = 1.0; }
      a *= band(q.y, p_satLow(), p_satHigh(), p_satSoft()) * band(y, p_lumaLow(), p_lumaHigh(), p_lumaSoft()); return vec4f(vec3f(a), 1.0);` },
    { code: 'return blur(uv, vec2f(1.0, 0.0), max(p_blur(), 0.00001));' }, { code: 'return blur(uv, vec2f(0.0, 1.0), max(p_blur(), 0.00001));' },
    { code: `let t = O(uv); let cl = p_clean() * 0.49; var a = clamp((T(uv).r - cl) / (1.0 - 2.0 * cl), 0.0, 1.0); a = mix(a, 1.0 - a, p_invert());
      if (p_matte() > 0.5) { return vec4f(lin3(mix(vec3f(0.12), show(t).rgb, a)) * t.a, t.a); }
      let k = 0.01; var l = t.rgb / max(t.a, 0.00001);
      let gain = vec3f(1.0 + 0.35 * p_temperature() * k + 0.12 * p_tint() * k, 1.0 - 0.2 * p_tint() * k, 1.0 - 0.35 * p_temperature() * k + 0.12 * p_tint() * k);
      l = l * gain / dot(gain, LUMA) * exp2(p_exposure()); var c = enc3(l); let y = lum(c);
      c = max(c + (y - 0.5) * p_contrast() * k, vec3f(0.0)); let g = lum(c);
      if (p_hueShift() != 0.0) { let q = hsv(c); let r = rgb(vec3f(q.x + p_hueShift() / (2.0 * PI), q.yz)); let w = lum(r); c = r * select(1.0, g / w, w > 0.0001); }
      c = max(vec3f(g) + (c - g) * max(1.0 + p_saturation() * k, 0.0), vec3f(0.0));
      return vec4f(mix(t.rgb, lin3(c) * t.a, a), t.a);` },
  ],
  // Тетраэдры, как tetrahedral в FFmpeg. x: сторона таблицы, y: 1 для одномерной.
  lut: [{ aux: 'lut', code: `
    let c = clamp(S(uv), vec4f(0.0), vec4f(1.0)); let n = u.x;
    if (n < 2.0) { return T(uv); }
    let s = clamp((c.rgb - u.extra.x) / (u.extra.y - u.extra.x), vec3f(0.0), vec3f(1.0)) * (n - 1.0);
    let a = floor(s); let b = min(a + 1.0, vec3f(n - 1.0)); let f = s - a;
    if (u.y > 0.5) {
      let w = u.extra.z;
      let r0 = textureLoad(aux, vec2u(u32(a.r % w), u32(a.r / w)), 0).r; let r1 = textureLoad(aux, vec2u(u32(b.r % w), u32(b.r / w)), 0).r;
      let g0 = textureLoad(aux, vec2u(u32(a.g % w), u32(a.g / w)), 0).g; let g1 = textureLoad(aux, vec2u(u32(b.g % w), u32(b.g / w)), 0).g;
      let b0 = textureLoad(aux, vec2u(u32(a.b % w), u32(a.b / w)), 0).b; let b1 = textureLoad(aux, vec2u(u32(b.b % w), u32(b.b / w)), 0).b;
      return hide(vec4f(mix(vec3f(r0, g0, b0), vec3f(r1, g1, b1), f), c.a));
    }
    let c000 = cell(a, n); let c111 = cell(b, n);
    var o: vec3f;
    if (f.r > f.g) {
      if (f.g > f.b) { o = (1.0 - f.r) * c000 + (f.r - f.g) * cell(vec3f(b.r, a.g, a.b), n) + (f.g - f.b) * cell(vec3f(b.r, b.g, a.b), n) + f.b * c111; }
      else if (f.r > f.b) { o = (1.0 - f.r) * c000 + (f.r - f.b) * cell(vec3f(b.r, a.g, a.b), n) + (f.b - f.g) * cell(vec3f(b.r, a.g, b.b), n) + f.g * c111; }
      else { o = (1.0 - f.b) * c000 + (f.b - f.r) * cell(vec3f(a.r, a.g, b.b), n) + (f.r - f.g) * cell(vec3f(b.r, a.g, b.b), n) + f.g * c111; }
    } else {
      if (f.b > f.g) { o = (1.0 - f.b) * c000 + (f.b - f.g) * cell(vec3f(a.r, a.g, b.b), n) + (f.g - f.r) * cell(vec3f(a.r, b.g, b.b), n) + f.r * c111; }
      else if (f.b > f.r) { o = (1.0 - f.g) * c000 + (f.g - f.b) * cell(vec3f(a.r, b.g, a.b), n) + (f.b - f.r) * cell(vec3f(a.r, b.g, b.b), n) + f.r * c111; }
      else { o = (1.0 - f.g) * c000 + (f.g - f.r) * cell(vec3f(a.r, b.g, a.b), n) + (f.r - f.b) * cell(vec3f(b.r, b.g, a.b), n) + f.b * c111; }
    }
    return hide(vec4f(o, c.a));` }],
  vignette: grade(`let q = rel(uv, p_center()) / vec2f(mix(1.0, aspect(), p_roundness()), 1.0) * 2.0;
    let m = smoothstep(p_size() - p_softness() * 0.5, p_size() + p_softness() * 0.5 + 0.001, length(q) * 0.7071);
    let s = p_strength() * 0.01; c = vec4f(select(c.rgb + (1.0 - c.rgb) * s * m, c.rgb * (1.0 + s * m), s < 0.0), c.a);`),
  bw: grade(`c = vec4f(vec3f(dot(c.rgb, vec3f(p_red(), p_green(), p_blue()))), c.a);`),
  sepia: grade(`c = vec4f(dot(c.rgb, vec3f(0.393, 0.769, 0.189)), dot(c.rgb, vec3f(0.349, 0.686, 0.168)), dot(c.rgb, vec3f(0.272, 0.534, 0.131)), c.a);`),
  duotone: grade(`c = vec4f(mix(p_dark(), p_light(), k), c.a);`),
  tint: grade(`let tl = lum(p_color()); c = vec4f(select(mix(p_color(), vec3f(1.0), (k - tl) / max(1.0 - tl, 0.001)), p_color() * k / max(tl, 0.001), k < tl), c.a);`),
  invert: grade(`c = vec4f(1.0 - c.rgb, c.a);`),
  replaceColor: grade(`${NEAR('p_from()')} let to = hsv(p_to()); c = vec4f(mix(c.rgb, rgb(vec3f(to.x, clamp(hs.y * to.y / max(hk.y, 0.05), 0.0, 1.0), clamp(hs.z * to.z / max(hk.z, 0.05), 0.0, 1.0))), near), c.a);`),
  keepColor: grade(`${NEAR('p_color()')} c = vec4f(mix(vec3f(k), c.rgb, near), c.a);`),
  gradientMap: grade(`c = vec4f(select(mix(p_middle(), p_light(), k * 2.0 - 1.0), mix(p_dark(), p_middle(), k * 2.0), k < 0.5), c.a);`),

  // ---------- размытие ----------
  gaussian: [{ code: 'return blur(uv, vec2f(1.0, 0.0), p_radius());' }, { code: 'return blur(uv, vec2f(0.0, 1.0), p_radius());' }],
  directional: one(`var c = vec4f(0.0); let d = off(dir(p_angle()) * p_length() * 0.5); for (var i = -24.0; i <= 24.0; i += 1.0) { c += T(uv + d * i / 24.0); } return c / 49.0;`),
  radial: one(`var c = vec4f(0.0); let q = rel(uv, p_center()); for (var i = -24.0; i <= 24.0; i += 1.0) { c += T(p_center() + off(rot(q, p_angle() * 0.5 * i / 24.0))); } return c / 49.0;`),
  zoomBlur: one(`var c = vec4f(0.0); let j = hash(uv * u.size); for (var i = 0.0; i < 48.0; i += 1.0) { c += T(mix(uv, p_center(), p_strength() * (i + j) / 48.0)); } return c / 48.0;`),
  lens: one(`var c = vec4f(0.0); var w = 0.0; let turn = hash(uv * u.size) * 0.4;
    for (var i = 0.0; i < 96.0; i += 1.0) {
      let a = i * 2.39996 + turn; var r = sqrt((i + 0.5) / 96.0);
      if (p_blades() >= 3.0) { let seg = 2.0 * PI / p_blades(); let m = a - seg * floor(a / seg) - seg * 0.5; r *= cos(seg * 0.5) / cos(m); }
      let s = T(uv + off(dir(a) * r * p_radius())); let k = 1.0 + p_highlights() * 12.0 * pow(clamp(lum(s.rgb), 0.0, 1.0), 4.0);
      c += s * k; w += k;
    } return c / w;`),
  tiltShift: ['vec2f(1.0, 0.0)', 'vec2f(0.0, 1.0)'].map((d) => ({ code: `
    let q = rot(rel(uv, p_position()), -p_angle()); let r = p_radius() * smoothstep(p_width() * 0.5, p_width() * 0.5 + p_softness() + 0.001, abs(q.y)); return blur(uv, ${d}, r);` })),
  motionBlur: one('return (T(uv) * u.x + A(uv)) / (u.x + 1.0);'),
  bilateral: one(`let c0 = soft(T(uv)); var c = vec4f(0.0); var w = 0.0; let rad = p_radius() * u.size.y; let n = clamp(ceil(rad), 1.0, 7.0);
    for (var j = -n; j <= n; j += 1.0) { for (var i = -n; i <= n; i += 1.0) {
      let o = vec2f(i, j) / n; let s = T(uv + o * rad / u.size); let d = distance(soft(s), c0) / max(p_threshold(), 0.001);
      let k = exp(-2.0 * dot(o, o) - 2.0 * d * d); c += s * k; w += k;
    } } return c / w;`),

  // ---------- резкость ----------
  sharpen: one(`let e = 1.0 / u.size; let c = S(uv);
    let b = (S(uv + vec2f(e.x, 0.0)) + S(uv - vec2f(e.x, 0.0)) + S(uv + vec2f(0.0, e.y)) + S(uv - vec2f(0.0, e.y))) * 0.25;
    return hide(vec4f(clamp(c.rgb + (c.rgb - b.rgb) * p_strength() * 2.0, vec3f(0.0), vec3f(1.0)), c.a));`),
  unsharp: [{ code: 'return blur(uv, vec2f(1.0, 0.0), p_radius());' }, { code: 'return blur(uv, vec2f(0.0, 1.0), p_radius());' },
    { code: `let c = show(O(uv)); let d = c.rgb - S(uv).rgb; let k = smoothstep(p_threshold(), p_threshold() + 0.02, abs(lum(d)) + 0.0001);
      return hide(vec4f(clamp(c.rgb + d * p_strength() * k, vec3f(0.0), vec3f(1.0)), c.a));` }],
  clarity: [{ code: 'return blur(uv, vec2f(1.0, 0.0), 0.05);' }, { code: 'return blur(uv, vec2f(0.0, 1.0), 0.05);' },
    { code: `let c = show(O(uv)); let d = lum(c.rgb) - lum(S(uv).rgb); let y = lum(c.rgb); let mid = 1.0 - pow(abs(y * 2.0 - 1.0), 2.0);
      return hide(vec4f(clamp(c.rgb + d * p_strength() * 0.01 * mid, vec3f(0.0), vec3f(1.0)), c.a));` }],

  // ---------- искажение ----------
  lensDistort: warp(`let v = rel(uv, p_center()); let k = p_strength() * 0.01; let q = p_center() + off(v * (1.0 + k * dot(v, v) * 1.5) / (1.0 + max(k, 0.0) * 0.375));`),
  wave: warp(`let d = dir(p_angle()); let v = rel(uv, vec2f(0.5)); let q = uv + off(vec2f(-d.y, d.x) * sin((dot(v, d) / p_length() - u.time * p_speed()) * 2.0 * PI) * p_height());`, 'T'),
  ripple: warp(`let v = rel(uv, p_center()); let r = length(v); let q = uv + off(v / max(r, 0.0001) * sin((r / p_length() - u.time * p_speed()) * 2.0 * PI) * p_height() * smoothstep(0.0, 0.05, r));`, 'T'),
  twirl: warp(`let v = rel(uv, p_center()); let k = 1.0 - clamp(length(v) / max(p_radius(), 0.0001), 0.0, 1.0); let q = p_center() + off(rot(v, -p_angle() * k * k));`),
  bulge: warp(`let v = rel(uv, p_center()); let r = length(v) / max(p_radius(), 0.0001); let s = p_strength() * 0.01; let q = select(uv, p_center() + off(v * pow(max(r, 0.0001), select(-s * 0.7, s, s > 0.0))), r < 1.0);`),
  mirror: warp(`let n = dir(p_angle()); let v = rel(uv, p_position()); let d = dot(v, n); let q = select(uv, p_position() + off(v - 2.0 * d * n), d > 0.0);`),
  // Обратная билинейная задача для четырёхугольника даёт перегиб, поэтому считаем настоящую перспективу.
  cornerPin: one(`let a = p_topLeft(); let b = p_topRight(); let c = p_bottomRight(); let d = p_bottomLeft();
    let d1 = b - c; let d2 = d - c; let s = a - b + c - d; let det = d1.x * d2.y - d2.x * d1.y;
    if (abs(det) < 0.000001) { return vec4f(0.0); }
    let g = (s.x * d2.y - d2.x * s.y) / det; let h = (d1.x * s.y - s.x * d1.y) / det;
    let m = mat3x3f(vec3f(b - a + g * b, g), vec3f(d - a + h * d, h), vec3f(a, 1.0));
    let i0 = cross(m[1], m[2]); let i1 = cross(m[2], m[0]); let i2 = cross(m[0], m[1]);
    let p = vec3f(uv, 1.0); let w = dot(i2, p); let q = vec2f(dot(i0, p), dot(i1, p)) / w;
    if (w * dot(m[0], i0) <= 0.0) { return vec4f(0.0); }
    return Z(q);`),
  displace: warp(`let c = S(uv); let n = ${FLOW}; let v = select(select(n, vec2f(lum(c.rgb) - 0.5), p_map() == 1.0), vec2f(c.r, c.g) - 0.5, p_map() == 2.0); let q = uv + off(v * p_strength() * 2.0);`, 'T'),
  polar: warp(`var q: vec2f; if (p_mode() == 0.0) { let v = rel(uv, vec2f(0.5)); q = vec2f(fract(atan2(v.x, -v.y) / (2.0 * PI) + 1.0), 1.0 - length(v) * 2.0); }
    else { let a = uv.x * 2.0 * PI; q = vec2f(0.5) + off(vec2f(sin(a), -cos(a)) * (1.0 - uv.y) * 0.5); }`),
  kaleidoscope: warp(`let v = rot(rel(uv, p_center()), -p_angle()); let seg = 2.0 * PI / p_segments(); var a = atan2(v.y, v.x); a = abs(a - seg * floor(a / seg) - seg * 0.5);
    var q = p_center() + off(rot(dir(a) * length(v), p_angle())); q = 1.0 - abs(1.0 - q + 2.0 * floor(q * 0.5));`, 'T'),

  // ---------- стиль ----------
  glitch: one(`let t = floor(u.time * p_speed()) + u.seed; let row = floor(uv.y / p_size()); let r = hash(vec2f(row, t)); let on = step(1.0 - p_strength() * 0.7, r);
    let sh = (hash(vec2f(row, t + 5.0)) - 0.5) * 0.3 * p_strength() * on; let q = vec2f(fract(uv.x + sh + 1.0), uv.y); let k = 0.012 * p_strength() * (0.4 + on);
    let a = T(q + vec2f(k, 0.0)); let b = T(q); let c = T(q - vec2f(k, 0.0)); return vec4f(a.r, b.g, c.b, max(a.a, max(b.a, c.a)));`),
  rgbSplit: one(`let d = off(dir(p_angle()) * p_distance()); let a = T(uv + d); let b = T(uv); let c = T(uv - d); return vec4f(a.r, b.g, c.b, max(a.a, max(b.a, c.a)));`),
  vhs: one(`let s = p_strength(); let line = floor(uv.y * 240.0); let t = floor(u.time * 30.0) + u.seed;
    let bend = (noise(vec2f(uv.y * 6.0, t * 0.3)) - 0.5) * 0.012 * s + (hash(vec2f(line, t)) - 0.5) * 0.003 * s; let roll = smoothstep(0.96, 1.0, sin(uv.y * 3.0 + t * 0.12)) * 0.03 * s;
    let q = uv + vec2f(bend + roll, 0.0); let a = S(q); var chroma = vec3f(0.0); for (var i = 0.0; i < 9.0; i += 1.0) { chroma += S(q + vec2f(0.0018 * i * s, 0.0)).rgb; } chroma /= 9.0;
    var c = vec3f(lum(a.rgb)) + (chroma - lum(chroma)) * (1.0 + 0.2 * s); c += (hash(uv * vec2f(320.0, 240.0) + t) - 0.5) * 0.16 * s;
    c = mix(c, c * 0.92 + 0.05, s); c *= 1.0 - 0.12 * s * step(0.5, fract(uv.y * 240.0)); return hide(vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), a.a));`),
  crt: one(`let v = uv * 2.0 - 1.0; let q = (v * (1.0 + p_curve() * 0.35 * dot(v.yx, v.yx) * 0.5)) * 0.5 + 0.5; let c = S(q) * inside(q);
    // Строки тоньше двух точек дали бы муар: в мелком превью они гаснут.
    let dk = p_dark() * clamp((u.size.y / p_lines() - 1.5) / 1.5, 0.0, 1.0); let l = 0.5 + 0.5 * cos(q.y * p_lines() * 2.0 * PI); let m = vec3f(0.5) + 0.5 * cos((q.x * p_lines() * aspect() + vec3f(0.0, 1.0, 2.0) / 3.0) * 2.0 * PI);
    return hide(vec4f(clamp(c.rgb * (1.0 - dk * (1.0 - l)) * mix(vec3f(1.0), m * 1.4, dk * 0.4) * (1.0 + dk * 0.4), vec3f(0.0), vec3f(1.0)), c.a));`),
  halftone: one(`let c = S(uv); var o = vec3f(0.0); let ang = vec3f(0.26, 1.31, 0.0) + p_angle();
    for (var i = 0; i < 3; i++) { let v = rot(rel(uv, vec2f(0.5)), ang[select(2, i, p_colored() > 0.5)]) / p_size(); let mid = floor(v) + 0.5; let at = vec2f(0.5) + off(rot(mid * p_size(), -ang[select(2, i, p_colored() > 0.5)]));
      let s = lin3(S(at).rgb); let ink = 1.0 - select(lum(s), s[i], p_colored() > 0.5); let e = 1.5 / (p_size() * u.size.y); o[i] = 1.0 - (1.0 - smoothstep(sqrt(ink) * 0.72 - e, sqrt(ink) * 0.72 + e, length(v - mid))) * step(0.004, ink); }
    return hide(vec4f(o, c.a));`),
  pixelate: one(`let s = off(vec2f(p_size())); let a = (floor(uv / s)) * s; var c = vec4f(0.0); for (var j = 0; j < 4; j++) { for (var i = 0; i < 4; i++) { c += T(min(a + (vec2f(f32(i), f32(j)) + 0.5) / 4.0 * s, vec2f(1.0))); } } return c / 16.0;`),
  mosaic: one(`let v = rel(uv, vec2f(0.0)) / p_size(); let i = floor(v); var best = vec2f(9.0); var at = vec2f(0.0);
    for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let g = i + vec2f(f32(x), f32(y)); let q = g + 0.15 + 0.7 * hash2(g + u.seed); let d = distance(v, q); if (d < best.x) { best = vec2f(d, best.x); at = q; } else if (d < best.y) { best.y = d; } } }
    return T(clamp(off(at * p_size()), vec2f(0.0), vec2f(1.0))) * mix(1.0, smoothstep(p_gap(), p_gap() + 0.06, best.y - best.x), step(0.001, p_gap()));`),
  posterize: grade(`c = vec4f(floor(clamp(c.rgb, vec3f(0.0), vec3f(0.9999)) * p_levels()) / (p_levels() - 1.0), c.a);`),
  threshold: grade(`c = vec4f(vec3f(step(p_level(), k)), c.a);`),
  emboss: one(`let d = off(dir(p_angle()) * p_size()); let c = S(uv); let v = lum(S(uv - d).rgb) - lum(S(uv + d).rgb); return hide(vec4f(vec3f(clamp(0.5 + v * p_strength(), 0.0, 1.0)), c.a));`),
  edges: one(`${SOBEL.replace('W', '0.001')} return hide(vec4f(mix(p_back(), p_line(), clamp(length(g) * p_strength(), 0.0, 1.0)), T(uv).a));`),
  sketch: one(`${SOBEL.replace('W', 'p_size()')} let c = S(uv); let k = lum(c.rgb); let v = rel(uv, vec2f(0.0)) / p_size();
    let h1 = step(0.5, fract((v.x + v.y) * 0.18)); let h2 = step(0.5, fract((v.x - v.y) * 0.18));
    let tone = 1.0 - 0.35 * h1 * smoothstep(0.55, 0.3, k) - 0.35 * h2 * smoothstep(0.35, 0.12, k);
    return hide(vec4f(vec3f(clamp(mix(1.0, tone, 0.9) - length(g) * p_strength() * 1.6, 0.0, 1.0)), c.a));`),

  // ---------- свет ----------
  glow: blurred(`let c = T(uv); let l = lum(enc3(c.rgb)); return c * smoothstep(p_threshold(), p_threshold() + 0.2, l);`, 'p_radius()', `let c = O(uv); let g = T(uv) * p_strength() * 1.5; return vec4f(c.rgb + g.rgb, max(c.a, clamp(g.a, 0.0, 1.0) * step(0.001, c.a)));`),
  rays: one(`let c = T(uv); var g = vec3f(0.0); let j = hash(uv * u.size); for (var i = 0.0; i < 64.0; i += 1.0) { let k = (i + j) / 64.0; let s = T(mix(uv, p_center(), k * p_length())); g += s.rgb * smoothstep(p_threshold(), p_threshold() + 0.2, lum(enc3(s.rgb))) * (1.0 - k); }
    return vec4f(c.rgb + g / 32.0 * p_strength() * 1.5 * c.a, c.a);`),
  flare: one(`let c = T(uv); let l = p_position(); let v = rel(uv, l); let d = length(v); let s = max(p_size(), 0.01); let tint = lin3(p_color()); let a = atan2(v.y, v.x);
    var g = tint * (exp(-d * 9.0 / s) * 1.6 + 0.16 * exp(-abs(v.y) * 90.0 / s) * exp(-abs(v.x) * 2.2 / s) + 0.12 * pow(abs(cos(a * 4.0)), 40.0) * exp(-d * 5.0 / s));
    let axis = rel(vec2f(0.5), l); for (var i = 1.0; i <= 6.0; i += 1.0) { let q = distance(v, axis * (0.45 * i)); let r = s * (0.05 + 0.05 * fract(i * 0.618)); g += mix(tint, rgb(vec3f(fract(i * 0.21), 0.5, 1.0)), 0.6) * 0.09 * (1.0 - smoothstep(r * 0.85, r, q)) * (0.4 + 0.6 * smoothstep(0.0, r, q)); }
    return vec4f(c.rgb + g * p_strength() * c.a, c.a);`),
  leak: one(`let c = S(uv); let t = u.time * p_speed() * 0.3; let v = uv * vec2f(1.2, 0.8); var l = pow(fbm(v * 1.6 + vec2f(t, t * 0.6 + u.seed)), 2.0) * 1.6; l *= smoothstep(0.1, 1.0, abs(uv.x - 0.5 + 0.35 * sin(t * 1.7 + u.seed)) * 1.7);
    let g = mix(p_color(), rgb(vec3f(fract(hsv(p_color()).x + 0.08), 0.7, 1.0)), noise(v * 2.0 - t)) * l * p_strength() * 1.4; return hide(vec4f(1.0 - (1.0 - c.rgb) * (1.0 - clamp(g, vec3f(0.0), vec3f(1.0))), c.a));`),
  strobe: grade(`c = vec4f(mix(c.rgb, p_color(), p_opacity() * step(fract(u.time * p_rate()), p_duty())), c.a);`),
  neon: blurred(`${SOBEL.replace('W', '0.004')} let k = smoothstep(0.15, 0.9, length(g)) * T(uv).a; return vec4f(lin3(p_color()) * k, k);`, 'p_radius()', `let c = O(uv); ${SOBEL.replace('W', '0.004').replace(/S\(/g, 'SO(')} let k = smoothstep(0.25, 1.0, length(g)); let g2 = T(uv).rgb * p_strength() * 1.6 + mix(lin3(p_color()), vec3f(1.0), 0.6) * k; return vec4f(c.rgb * 0.18 + g2 * c.a, c.a);`),

  // ---------- плёнка ----------
  grain: one(`let c = S(uv); let g = floor(rel(uv, vec2f(0.0)) / p_size()) + floor(u.frame) * vec2f(17.0, 31.0) + u.seed; let v = rel(uv, vec2f(0.0)) / p_size() + floor(u.frame) * vec2f(17.3, 31.7) + u.seed;
    var n = vec3f(noise(v) + noise(v * 1.9 + 11.0) - 1.0); if (p_colored() > 0.5) { n = vec3f(n.r, noise(v + 71.0) + noise(v * 1.9 + 91.0) - 1.0, noise(v + 131.0) + noise(v * 1.9 + 171.0) - 1.0); }
    let k = lum(c.rgb); return hide(vec4f(clamp(c.rgb + n * p_strength() * 0.7 * (0.35 + 1.3 * k * (1.0 - k) * 2.0), vec3f(0.0), vec3f(1.0)), c.a + g.x * 0.0));`),
  dust: grade(`let f = floor(u.time * 12.0) + u.seed; let v = rel(uv, vec2f(0.0)); var m = 0.0;
    for (var i = 0.0; i < 14.0; i += 1.0) { let r = hash2(vec2f(i, f)); let on = step(hash(vec2f(f, i + 3.0)), p_dust()); let q = (v - r * vec2f(aspect(), 1.0)) * (220.0 + 500.0 * hash(vec2f(i, f + 9.0))); m += on * (1.0 - smoothstep(0.6, 1.2, length(q) + noise(q * 2.0 + i) * 0.8)) * select(-1.0, 1.0, hash(vec2f(i, f + 2.0)) > 0.4); }
    for (var i = 0.0; i < 5.0; i += 1.0) { let slow = floor(u.time * 3.0 + i * 0.37) + u.seed; let on = step(hash(vec2f(i, slow)), p_scratches() * 0.7); let x = hash(vec2f(i + 20.0, slow)) + (noise(vec2f(uv.y * 3.0, f)) - 0.5) * 0.004; m += on * (1.0 - smoothstep(0.0, 0.0011, abs(uv.x - x))) * (0.3 + 0.5 * noise(vec2f(uv.y * 40.0, i + f))); }
    c = vec4f(c.rgb + m * 0.75, c.a);`),
  fade: grade(`let s = p_strength(); c = vec4f(mix(c.rgb, mix(vec3f(k), c.rgb, 0.65) * vec3f(0.86, 0.84, 0.78) + vec3f(0.11, 0.09, 0.1), s), c.a);`),
  weave: one(`let t = floor(u.time * max(p_speed(), 0.01)); let o = (hash2(vec2f(t, u.seed)) - 0.5) * p_strength(); let c = T(clamp(uv + off(o), vec2f(0.0), vec2f(1.0))); return vec4f(c.rgb * (1.0 + (hash(vec2f(t, u.seed + 4.0)) - 0.5) * p_flicker()), c.a);`),
  halation: blurred(`let c = T(uv); return vec4f(lin3(p_color()) * smoothstep(p_threshold(), 1.0, lum(enc3(c.rgb))), c.a);`, 'p_radius()', `let c = O(uv); return vec4f(c.rgb + T(uv).rgb * p_strength() * (1.0 - 0.6 * clamp(lum(c.rgb), 0.0, 1.0)) * c.a, c.a);`),

  // ---------- форма ----------
  shadow: blurred('return vec4f(0.0, 0.0, 0.0, Z(uv - off(dir(p_angle()) * p_distance())).a);', 'p_radius()', `let c = O(uv); let a = T(uv).a * p_opacity(); return c + vec4f(lin3(p_color()) * a, a) * (1.0 - c.a);`),
  innerShadow: blurred('return vec4f(0.0, 0.0, 0.0, 1.0 - Z(uv - off(dir(p_angle()) * p_distance())).a);', 'p_radius()', `let c = O(uv); let a = T(uv).a * p_opacity(); return vec4f(mix(c.rgb, lin3(p_color()) * c.a, a), c.a);`),
  stroke: one(`let c = T(uv); var a = 0.0; let px = 0.75 / u.size.y; for (var r = 1.0; r <= 3.0; r += 1.0) { for (var i = 0.0; i < 24.0; i += 1.0) { a = max(a, Z(uv + off(dir((i + r * 0.33) * PI / 12.0) * max(p_width() * r / 3.0 - px, 0.0))).a); } } a *= step(0.00001, p_width()); return c + vec4f(lin3(p_color()) * a, a) * (1.0 - c.a);`),
  round: one(`let half = vec2f(aspect(), 1.0) * 0.5; let r = p_radius() * min(half.x, half.y); let q = abs(rel(uv, vec2f(0.5))) - half + r; let d = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r; let e = 0.7 / u.size.y; return T(uv) * (1.0 - smoothstep(-e, e, d));`),
  border: one(`let q = vec2f(aspect(), 1.0) * 0.5 - abs(rel(uv, vec2f(0.5))); let e = 0.5 / u.size.y; let k = 1.0 - smoothstep(p_width() - e, p_width() + e, min(q.x, q.y)); let c = T(uv); return mix(c, vec4f(lin3(p_color()), 1.0), k * step(0.00001, p_width()));`),
  // Низ картинки ищем по столбцам прозрачности: клип мог сдвинуться и повернуться.
  reflection: one(`let c = T(uv); var low = -1.0; for (var i = 0.0; i < 128.0; i += 1.0) { let y = 1.0 - (i + 0.5) / 128.0; if (T(vec2f(uv.x, y)).a > 0.5) { low = y; break; } }
    if (low < 0.0) { return c; } let y0 = low + 0.5 / 128.0 + p_gap(); let d = uv.y - y0; let q = vec2f(uv.x, y0 - p_gap() - d); let k = p_opacity() * (1.0 - clamp(d / max(p_length(), 0.001), 0.0, 1.0)) * step(0.0, d); return c + Z(q) * k * (1.0 - c.a);`),

  // ---------- движение ----------
  shake: one(`let t = u.time * p_speed(); let n = vec3f(noise(vec2f(t, u.seed)), noise(vec2f(t, u.seed + 31.0)), noise(vec2f(t, u.seed + 67.0))) * 2.0 - 1.0;
    let z = 1.0 + p_strength() * 2.0 + abs(p_rotation()) * 1.2; let q = vec2f(0.5) + off(rot(rel(uv, vec2f(0.5)), n.z * p_rotation()) / z + n.xy * p_strength()); return T(q);`),
  punch: one(`let k = pow(1.0 - fract(u.time * p_rate()), 1.0 + p_sharpness() * 6.0) * p_strength(); return T(vec2f(0.5) + (uv - 0.5) / (1.0 + k));`),
  echo: one('return max(T(uv), A(uv) * pow(p_decay(), u.x));'),
  trail: one('let a = A(uv); let c = T(uv); let k = p_strength() * (1.0 - (u.x - 1.0) / max(p_count(), 1.0)) * 0.6; return mix(c, max(c, a), k);'),
  afterimage: one('let a = A(uv); let c = T(uv); return vec4f(c.rgb + a.rgb * lin3(p_color()) * p_opacity() * (1.0 - clamp(lum(enc3(c.rgb)), 0.0, 1.0)) * c.a, c.a);'),

  // ---------- ключ ----------
  // Матте, сжатие и чистка, затем цвет: ореол убираем по разнице зелёного (или синего) с остальными.
  chromaKey: [
    { code: `let c = S(uv); let k = p_color(); let y = lum(c.rgb); let ky = lum(k); let d = distance((c.rgb - y) * 1.0, (k - ky)) / max(length(k - ky), 0.05);
      let a = smoothstep(p_tolerance(), p_tolerance() + max(p_softness(), 0.01), d * 0.75); return vec4f(vec3f(a), 1.0);` },
    { code: `var a = T(uv).r; let r = p_shrink(); if (r > 0.0) { for (var i = 0.0; i < 16.0; i += 1.0) { a = min(a, T(uv + off(dir(i * PI / 8.0) * r)).r); a = min(a, T(uv + off(dir(i * PI / 8.0) * r * 0.5)).r); } }
      let cl = p_clean() * 0.49; a = clamp((a - cl) / (1.0 - 2.0 * cl), 0.0, 1.0); return vec4f(vec3f(a), 1.0);` },
    { code: `let c = show(O(uv)); let a = T(uv).r; if (p_matte() > 0.5) { return vec4f(vec3f(lin3(vec3f(a))), 1.0); }
      let k = p_color(); var o = c.rgb; let sp = p_spill();
      if (k.g >= k.b && k.g >= k.r) { o.g = mix(o.g, min(o.g, (o.r + o.b) * 0.5), sp); } else if (k.b >= k.r) { o.b = mix(o.b, min(o.b, max(o.r, o.g)), sp); } else { o.r = mix(o.r, min(o.r, max(o.g, o.b)), sp); }
      o += (lum(c.rgb) - lum(o)) * 0.5 * sp;
      return vec4f(lin3(max(o, vec3f(0.0))) * c.a * a, c.a * a);` },
  ],
  removeBackground: [{ aux: 'matte', code: `
    let c = T(uv); let far = abs(p_shift()) * 0.02; let soft = p_softness() * 0.03;
    var m = enc3(A(uv).rgb).g;
    if (far > 0.0) { for (var i = 0; i < 16; i++) { let q = enc3(A(uv + off(dir(f32(i) * PI / 8.0) * far * select(0.5, 1.0, i % 2 == 0))).rgb).g; m = select(min(m, q), max(m, q), p_shift() > 0.0); } }
    if (soft > 0.0) { var s = m; var w = 1.0; for (var i = 0; i < 24; i++) { let r = sqrt((f32(i) + 0.5) / 24.0); let k = 1.0 - r * 0.7; s += k * enc3(A(uv + off(dir(f32(i) * 2.399963) * soft * r)).rgb).g; w += k; } m = s / w; }
    if (p_show() > 0.5) { return vec4f(lin3(vec3f(m)), 1.0); }
    // Полупрозрачный край держит цвет старого фона: берём цвет у ближайших точек, где человек уже плотный.
    var rgb = c.rgb;
    if (p_clean() > 0.0 && m > 0.003 && m < 0.98) {
      var near = c.rgb * 0.0001; var w = 0.0001;
      for (var i = 0; i < 40; i++) { let r = sqrt((f32(i) + 0.5) / 40.0); let at = uv + off(dir(f32(i) * 2.399963) * r * 0.05); let k = pow(enc3(A(at).rgb).g, 6.0) * (1.1 - r); near += T(at).rgb * k; w += k; }
      rgb = mix(c.rgb, near / w, p_clean() * clamp((1.0 - m) * 3.0, 0.0, 1.0) * clamp(w, 0.0, 1.0));
    }
    return vec4f(rgb, c.a) * m;` }],
  fill: one('return over(T(uv), p_color(), p_opacity());'),
  gradient: one(`let v = rel(uv, p_center()); let d = dir(p_angle());
    // Прямой градиент при размере 100% укладывается от края до края под любым углом.
    let reach = (abs(d.x) * aspect() + abs(d.y)) * 0.5 * max(p_size(), 0.001);
    let k = select(dot(v, d) / reach * 0.5 + 0.5, length(v) / (0.5 * length(vec2f(aspect(), 1.0)) * max(p_size(), 0.001)), p_kind() > 0.5);
    let c = mix(p_start(), p_end(), clamp(k, 0.0, 1.0)) + (hash(uv * u.size) - 0.5) / 255.0; return over(T(uv), c, p_opacity());`),
  grid: one(`let v = rot(rel(uv, p_center()), -p_angle()); let q = abs(fract(v / p_size() + 0.5) - 0.5) * p_size(); let px = 1.0 / u.size.y;
    let d = p_width() * 0.5 - min(q.x, q.y); return over(T(uv), p_color(), clamp(d / px + 0.5, 0.0, 1.0) * p_opacity());`),
  fractal: one(`let p = rel(uv, vec2f(0.5)) / max(p_size(), 0.01) * 4.0 + u.seed; let t = u.time * p_speed() * 0.25;
    // Два слоя плывут навстречу: рисунок кипит, а не едет.
    let n = (fbm(p + vec2f(t, t * 0.6)) + fbm(p * 1.3 - vec2f(t * 0.8, t) + 19.0)) * 0.5;
    return over(T(uv), mix(p_dark(), p_light(), clamp((n - 0.5) * (1.0 + p_contrast() * 1.5) + 0.5, 0.0, 1.0)), p_opacity());`),
  particles: one(`var a = 0.0; let to = dir(p_angle()) * vec2f(1.0, -1.0);
    for (var l = 0; l < 4; l++) {
      let f = f32(l); let near = 1.0 - f * 0.2; let cell = max(p_size() * 5.0, 0.03) * (1.0 + f * 0.35);
      let v = (rel(uv, vec2f(0.5)) - to * p_speed() * u.time * near) / cell + f * 17.3 + u.seed; let id = floor(v);
      for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
        let q = id + vec2f(f32(i), f32(j)); let h = hash2(q + f * 7.7); let g = hash2(q * 1.7 + 3.1);
        if (g.x > p_count()) { continue; }
        let sw = sin(u.time * (0.6 + h.x) + h.y * 6.28) * p_sway() * 0.3;
        let at = q + 0.5 + (h - 0.5) * 0.6 + vec2f(to.y, -to.x) * sw;
        let r = p_size() * 0.5 * near * (1.0 - p_spread() * g.y); let d = length(v - at) * cell; let edge = max(r * p_softness(), 0.7 / u.size.y);
        let tw = 1.0 - p_twinkle() * (0.5 + 0.5 * sin(u.time * (2.0 + 5.0 * h.y) + h.x * 6.28));
        a = max(a, (1.0 - smoothstep(r - edge, r + 0.7 / u.size.y, d)) * tw * near);
      } }
    }
    return over(T(uv), p_color(), a * p_opacity());`),
  timer: one(`let v = u.extra; var g = array<i32, 11>(); var n = 0; let f = i32(p_format());
    if (f == 1) { n = put(&g, n, i32(v.x)); g[n] = 10; n++; } let m = select(i32(v.y), i32(v.x) * 60 + i32(v.y), f != 1);
    if (m >= 100) { g[n] = min(9, m / 100); n++; } n = put(&g, n, m % 100); g[n] = 10; n++; n = put(&g, n, i32(v.z)); if (f == 2) { g[n] = 11; n++; g[n] = i32(v.w) / 10; n++; }
    return board(uv, &g, n, p_position(), p_size(), p_color(), p_plate(), p_opacity());`),
  timecode: one(`let v = u.extra; var g = array<i32, 11>(); var n = 0;
    n = put(&g, n, i32(v.x)); g[n] = 10; n++; n = put(&g, n, i32(v.y)); g[n] = 10; n++; n = put(&g, n, i32(v.z)); g[n] = 10; n++; n = put(&g, n, i32(v.w));
    return board(uv, &g, n, p_position(), p_size(), p_color(), p_plate(), p_opacity());`),
  // T копит сумму прошлых кадров и вес, O всегда нынешний кадр.
  denoise: [
    { code: `let px = 1.0 / u.size; let c = O(uv); let a = A(uv);
      // Сравниваем не точки, а пятна 3×3: зерно не должно выдавать себя за движение.
      var d = vec3f(0.0); for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) { let o = vec2f(f32(i), f32(j)) * px * 1.5; d += enc3(O(uv + o).rgb) - enc3(A(uv + o).rgb); } }
      let k = length(d / 9.0) / (0.012 + 0.05 * p_temporal()); let w = exp(-k * k) * p_temporal();
      let was = select(T(uv), vec4f(0.0), u.y == 0.0); return was + vec4f(a.rgb * w, w);` },
    { code: `let px = 1.0 / u.size; let o = O(uv); var c = o.rgb; if (u.y > 0.0) { let s = T(uv); c = (o.rgb + s.rgb) / (1.0 + s.w); }
      if (p_spatial() <= 0.0) { return vec4f(c, o.a); }
      let e0 = enc3(c); var sum = e0; var w = 1.0; let th = 0.015 + 0.2 * p_spatial();
      for (var i = 0; i < 28; i++) { let r = sqrt((f32(i) + 0.5) / 28.0) * (1.5 + 3.5 * p_spatial()) * max(1.0, u.size.y / 1080.0); let at = uv + dir(f32(i) * 2.399963) * r * px;
        let q0 = O(at); var q = q0.rgb; if (u.y > 0.0) { let s = T(at); q = (q0.rgb + s.rgb) / (1.0 + s.w); } let e = enc3(q); let d = length(e - e0) / th; let k = exp(-d * d); sum += e * k; w += k; }
      return vec4f(lin3(mix(sum / w, enc3(o.rgb), p_detail() * 0.5)), o.a);` },
  ],
  deinterlace: one(`let n = max(u.extra.z, 2.0); let y = floor(uv.y * n); let at = vec2f(uv.x, (y + 0.5) / n); let c = T(at);
    if (abs(y % 2.0 - p_field()) < 0.5) { return c; }
    // Чужую строку собираем из соседних вдоль самого гладкого направления.
    let s = vec2f(1.0 / u.size.x, 1.0 / n); var best = 1e9; var fill = c;
    for (var i = -3; i <= 3; i++) { let o = vec2f(f32(i) * s.x, s.y); let a = T(at - o); let b = T(at + o); let d = length(enc3(a.rgb) - enc3(b.rgb)) + abs(f32(i)) * 0.004; if (d < best) { best = d; fill = (a + b) * 0.5; } }
    let up = lum(enc3(T(at - vec2f(0.0, s.y)).rgb)); let dn = lum(enc3(T(at + vec2f(0.0, s.y)).rgb)); let me = lum(enc3(c.rgb));
    // Гребёнка: строка торчит из обеих соседних в одну сторону. Там, где её нет, картинку не трогаем.
    let comb = select(0.0, min(abs(me - up), abs(me - dn)), (me - up) * (me - dn) > 0.0);
    return mix(c, fill, smoothstep(p_threshold() * 0.5, p_threshold() + 0.001, comb));`),
  deband: one(`let c = S(uv); var sum = vec3f(0.0); var ok = 1.0; let th = (0.5 + 5.5 * p_strength()) / 255.0; let r = hash(uv * u.size + u.frame % 64.0); let a0 = hash(uv.yx * u.size + 7.0 + u.frame % 64.0) * 2.0 * PI;
    for (var i = 0; i < 4; i++) { let o = off(dir(a0 + f32(i) * PI * 0.5) * p_radius() * (0.2 + 0.8 * r)); let q = S(uv + o).rgb; let d = abs(q - c.rgb); ok *= 1.0 - smoothstep(th * 0.8, th * 1.2, max(d.x, max(d.y, d.z))); sum += q; }
    let g = (hash(uv * u.size + 31.0 + u.frame % 64.0) - 0.5) * p_grain() * 4.0 / 255.0; return hide(vec4f(clamp(mix(c.rgb, sum * 0.25, ok * clamp(p_strength() * 2.0, 0.0, 1.0)) + g, vec3f(0.0), vec3f(1.0)), c.a));`),
  deflicker: [
    { code: 'let was = select(T(uv), vec4f(0.0), u.y == 0.0); return was + vec4f(vec3f(row(aux, uv)), 1.0);' },
    { code: `let c = O(uv); if (u.y == 0.0) { return c; } let now = row(orig, uv); let s = T(uv); let want = (s.r + now) / (s.a + 1.0);
      return vec4f(c.rgb * mix(1.0, clamp((want + 0.0005) / (now + 0.0005), 0.6, 1.7), p_strength()), c.a);` },
  ],
  lumaKey: one(`let c = T(uv); let k = lum(enc3(c.rgb / max(c.a, 0.00001))); var a = smoothstep(p_threshold() - p_softness() * 0.5, p_threshold() + p_softness() * 0.5 + 0.001, k); a = mix(a, 1.0 - a, p_invert()); if (p_matte() > 0.5) { return vec4f(lin3(vec3f(a)), 1.0); } return c * a;`),
};
const matrices = LOG_PROFILES.map((p) => { const m = gamutMatrix(LOG_GAMUT[p], 'rec709'); return `mat3x3f(${[0, 3, 6, 1, 4, 7, 2, 5, 8].map((i) => m[i]!.toFixed(9)).join(', ')})`; }).join(',\n  ');
/** Номер профиля совпадает с местом в LOG_PROFILES. Одни камеры пишут в файл код 0..1023 как есть, другие укладывают кривую в обычный видеодиапазон. */
const LOG = `
const LOG_TO_709 = array<mat3x3f, ${LOG_PROFILES.length}>(
  ${matrices});
fn ten(x: f32) -> f32 { return pow(10.0, x); }
fn decodeLog(v: f32, id: i32) -> f32 {
  let c = (v * 876.0 + 64.0) / 1023.0;
  switch id {
    case 0, 1: { return select((c * 1023.0 - 95.0) * 0.01125 / (171.2102946929 - 95.0), ten((c * 1023.0 - 420.0) / 261.5) * 0.19 - 0.01, c >= 171.2102946929 / 1023.0); }
    case 2: { return 0.9 * select(-(ten((0.092864125 - c) / 0.24136077) - 1.0), ten((c - 0.092864125) / 0.24136077) - 1.0, c >= 0.092864125) / 87.099375; }
    case 3: {
      if (c < 0.097465473) { return -0.9 * (ten((0.12783901 - c) / 0.36726845) - 1.0) / 14.98325; }
      if (c <= 0.15277891) { return 0.9 * (c - 0.12512219) / 1.9754798; }
      return 0.9 * (ten((c - 0.12240537) / 0.36726845) - 1.0) / 14.98325;
    }
    case 4: { return select((c - 0.125) / 5.6, ten((c - 0.598206) / 0.241514) - 0.00873, c >= 0.181); }
    case 5: { return select((c - 0.092864) / 8.735631, ten((c - 0.790453) / 0.344676) / 0.555556 - 0.009468 / 0.555556, c >= 0.100537775223865); }
    case 6: { return select((c - 0.092864) / 8.799461, ten((c - 0.384316) / 0.245281) / 5.555556 - 0.064829 / 5.555556, c >= 0.100686685370811); }
    case 7: { return select((c - 0.0929) / 6.025, (ten(3.89616 * c - 2.27752) - 0.0108) / 0.9892, c > 0.14); }
    case 8: { return select((v - 0.092809) / 5.367655, (ten((v - 0.385537) / 0.24719) - 0.052272) / 5.555556, v > 5.367655 * 0.010591 + 0.092809); }
    case 9: {
      let a = (262144.0 - 16.0) / 117.45; let b = (1023.0 - 95.0) / 1023.0; let d = 95.0 / 1023.0;
      let s = 7.0 * log(2.0) * exp2(7.0 - 14.0 * d / b) / (a * b); let q = (exp2(14.0 * (-d / b) + 6.0) - 64.0) / a;
      return select(v * s + q, (exp2(14.0 * (v - d) / b + 6.0) - 64.0) / a, v >= 0.0);
    }
    default: {
      let r0 = -0.05641088; let pt = 47.28711236 * (0.01 - r0) * (0.01 - r0);
      if (v >= pt) { return exp2((v - 0.69336945) / 0.08550479) - 0.00964052; }
      return sqrt(max(v, 0.0) / 47.28711236) + r0;
    }
  }
}`;
/** Функции, нужные одному эффекту. */
export const EXTRA: Partial<Record<EffectType, string>> = {
  // Корень вместо точной кривой sRGB: здесь нужна только похожесть цветов, а точек 225.
  ...Object.fromEntries(['fill', 'gradient', 'grid', 'fractal', 'particles', 'timer', 'timecode'].map((k) => [k, `
/** Цвет поверх картинки. Там, где клипа нет, становится видно сам цвет. */
fn over(t: vec4f, c: vec3f, a: f32) -> vec4f { return vec4f(t.rgb * (1.0 - a) + lin3(c) * a, t.a * (1.0 - a) + a); }
${k === 'timer' || k === 'timecode' ? BOARD : ''}`])),
  deflicker: `/** Средняя яркость строки или всего кадра. Полосы от ламп идут поперёк, поэтому среднее берём вдоль строки. */
fn row(t: texture_2d<f32>, uv: vec2f) -> f32 {
  var s = 0.0;
  for (var i = 0; i < 48; i++) { let k = (f32(i) + 0.5) / 48.0; let y = select(fract(k * 7.0 + 0.5 / 48.0), clamp(uv.y + (fract(f32(i) * 0.618034) - 0.5) * 0.03, 0.0, 1.0), p_bars() > 0.5); s += lum(textureSampleLevel(t, smp, vec2f(k, y), 0.0).rgb); }
  return s / 48.0;
}`,
  bilateral: 'fn soft(c: vec4f) -> vec3f { return sqrt(max(c.rgb, vec3f(0.0)) / max(c.a, 0.00001)); }',
  log: LOG,
  wheels: 'fn turn(p: vec2f) -> vec3f { let v = vec2f(p.x - 0.5, 0.5 - p.y) * 2.0; return vec3f(v.x, dot(v, vec2f(-0.5, 0.8660254)), dot(v, vec2f(-0.5, -0.8660254))); }',
  secondary: 'fn band(x: f32, lo: f32, hi: f32, s: f32) -> f32 { return smoothstep(lo - s - 0.0001, lo, x) * (1.0 - smoothstep(hi, hi + s + 0.0001, x)); }',
  lut: 'fn cell(p: vec3f, n: f32) -> vec3f { return textureLoad(aux, vec2u(u32(p.r + p.b * n), u32(p.g)), 0).rgb; }',
  neon: 'fn SO(uv: vec2f) -> vec4f { return show(O(uv)); }',
};
