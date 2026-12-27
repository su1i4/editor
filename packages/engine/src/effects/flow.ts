import { HEAD } from './common';
import type { Tex } from './gpu';
import type { EffectRunner } from './runner';

/**
 * Оптический поток (CL-06): куда за один кадр уехала каждая точка. По нему рисуем кадр между двумя настоящими.
 * Считаем на уменьшенной картинке, от грубой к точной, в обе стороны. Поток хранится в долях картинки.
 */
const LONG = 512;
const FLOATS = 52;
const wrap = (code: string) => `${HEAD}\nfn fx(uv: vec2f) -> vec4f { ${code} }\n@fragment fn fs(v: VOut) -> @location(0) vec4f { return fx(v.uv); }`;

const SHADERS = {
  // Яркость, как её видит глаз, и сразу вдвое меньше предыдущей ступени. u.x: первая ступень берётся с цветной картинки.
  gray: `let p = 1.0 / vec2f(textureDimensions(src)); var s = 0.0;
    if (u.x > 0.5) { let k = 1.0 / u.size / 4.0; for (var j = 0; j < 4; j++) { for (var i = 0; i < 4; i++) { s += lum(enc3(T(uv + (vec2f(f32(i), f32(j)) - 1.5) * k).rgb)); } } return vec4f(s / 16.0, 0.0, 0.0, 1.0); }
    for (var j = 0; j < 4; j++) { for (var i = 0; i < 4; i++) { let o = vec2f(f32(i), f32(j)) - 1.5; let k = select(1.0, 0.33, abs(o.x) > 1.0) * select(1.0, 0.33, abs(o.y) > 1.0); s += T(uv + o * p).r * k; } }
    return vec4f(s / (2.66 * 2.66), 0.0, 0.0, 1.0);`,
  slope: `let p = 1.0 / u.size; let c = T(uv).r;
    return vec4f(c, (T(uv + vec2f(p.x, 0.0)).r - T(uv - vec2f(p.x, 0.0)).r) * 0.5, (T(uv + vec2f(0.0, p.y)).r - T(uv - vec2f(0.0, p.y)).r) * 0.5, 1.0);`,
  // Один шаг Лукаса-Канаде. T: поток, O: свой кадр с наклонами, A: чужой кадр.
  step: `let p = 1.0 / u.size; let f = select(T(uv), vec4f(0.0), u.x > 0.5).xy;
    var h = vec3f(0.0); var b = vec2f(0.0); var mean = 0.0; var w = 0.0;
    for (var j = -3; j <= 3; j++) { for (var i = -3; i <= 3; i++) { let o = vec2f(f32(i), f32(j)); let k = exp(-dot(o, o) / 9.0); mean += k * (A(uv + o * p + f).r - O(uv + o * p).r); w += k; } }
    // Общую разницу яркости не считаем движением.
    mean = clamp(mean / w, -0.08, 0.08);
    for (var j = -3; j <= 3; j++) { for (var i = -3; i <= 3; i++) {
      let o = vec2f(f32(i), f32(j)); let s = O(uv + o * p); let q = uv + o * p + f; let d = s.r - A(q).r + mean; let k = exp(-dot(o, o) / 9.0) * inside(q) / (1.0 + abs(d) * 12.0);
      h += k * vec3f(s.g * s.g, s.g * s.b, s.b * s.b); b += k * d * s.gb;
    } }
    let l = 0.0006; let det = (h.x + l) * (h.z + l) - h.y * h.y; var m = vec2f((h.z + l) * b.x - h.y * b.y, (h.x + l) * b.y - h.y * b.x) / det;
    m *= min(1.0, 1.5 / max(length(m), 0.0001));
    let sure = 0.5 * (h.x + h.z - sqrt((h.x - h.z) * (h.x - h.z) + 4.0 * h.y * h.y));
    return vec4f(f + m * p, sure / (sure + 0.004), 1.0);`,
  // Там, где зацепиться не за что, поток берётся у соседей того же цвета.
  calm: `let p = 1.0 / u.size; let c = O(uv).r; var s = vec3f(0.0); var w = 0.0;
    for (var j = -3; j <= 3; j++) { for (var i = -3; i <= 3; i++) { let o = vec2f(f32(i), f32(j)) * u.x; let q = T(uv + o * p); let k = (q.z + 0.02) * exp(-dot(o, o) / (12.0 * u.x * u.x) - abs(O(uv + o * p).r - c) * 14.0); s += q.xyz * k; w += k; } }
    return vec4f(s / w, 1.0);`,
  both: 'return vec4f(T(uv).xy, O(uv).xy);',
  // T и O: два настоящих кадра, A: поток туда и обратно. u.x: момент между ними.
  warp: `let t = u.x; var a = uv; var b = uv;
    for (var i = 0; i < 3; i++) { a = uv - A(a).xy * t; b = uv - A(b).zw * (1.0 - t); }
    let fa = A(a).xy; let fb = A(b).zw; let px = vec2f(1.0) * u.size;
    // Поток туда и обратно должен вернуть точку на место. Не вернул: там что-то открылось или закрылось. А уехавшее за край проверить нечем.
    let ea = length((fa + A(a + fa).zw) * px) * inside(a + fa); let eb = length((fb + A(b + fb).xy) * px) * inside(b + fb); let k = u.size.y / 360.0;
    let wa = (1.0 - t) * inside(a) * (exp(-ea * ea / (2.0 * k * k)) + 0.001 / (1.0 + ea * ea)) + 1e-6; let wb = t * inside(b) * (exp(-eb * eb / (2.0 * k * k)) + 0.001 / (1.0 + eb * eb)) + 1e-6;
    let ca = T(clamp(a, vec2f(0.0), vec2f(1.0))); let cb = O(clamp(b, vec2f(0.0), vec2f(1.0)));
    let made = (ca * wa + cb * wb) / (wa + wb);
    // Совсем непохоже: честнее показать обычное смешивание, чем кашу.
    let plain = mix(T(uv), O(uv), t); let e = min(ea + (1.0 - inside(a)) * 1e3, eb + (1.0 - inside(b)) * 1e3) / k; let trust = exp(-e * e / 200.0);
    return mix(plain, made, trust);`,
} as const;

export function flowShaders(want: (key: string, code: () => string) => void): void {
  for (const k of Object.keys(SHADERS) as (keyof typeof SHADERS)[]) want(`flow/${k}`, () => wrap(SHADERS[k]));
}

type Kept = { key: string; flow: Tex; texture: GPUTexture };

export class FlowMaker {
  private readonly kept = new Map<string, Kept>();
  constructor(private readonly device: GPUDevice, private readonly fx: EffectRunner) {}

  private pass(encoder: GPUCommandEncoder, name: keyof typeof SHADERS, size: { width: number; height: number }, x: number, src: Tex, orig: Tex = src, aux: Tex = src, into?: Tex): Tex {
    const u = this.fx.uniforms.take(FLOATS);
    const out = into ?? this.fx.pool.take(size.width, size.height);
    u.data.set([out.width, out.height, 0, 0, 0, 0, x, 0]);
    this.fx.draw(encoder, this.fx.pipeline(`flow/${name}`, () => wrap(SHADERS[name])), out, u, src.view, orig.view, aux.view);
    return out;
  }

  /** Кадр в момент t между a и b. key: какие это кадры, чтобы не считать поток заново на каждом шаге замедления. */
  between(encoder: GPUCommandEncoder, id: string, key: string, a: Tex, b: Tex, t: number): Tex {
    let k = this.kept.get(id);
    if (k?.key !== key) {
      k?.texture.destroy();
      k = { key, ...this.compute(encoder, a, b) };
      this.kept.set(id, k);
    }
    return this.pass(encoder, 'warp', a, t, a, b, k.flow);
  }
  /** Кадр не дорисован: поток, который в нём считали, недостоверен. */
  forget(ids?: ReadonlySet<string>): void {
    for (const [id, k] of this.kept) if (!ids?.has(id)) { k.texture.destroy(); this.kept.delete(id); }
  }

  private compute(encoder: GPUCommandEncoder, a: Tex, b: Tex): Pick<Kept, 'flow' | 'texture'> {
    const { pool } = this.fx;
    const scale = Math.min(1, LONG / Math.max(a.width, a.height));
    const sizes = [{ width: Math.max(8, Math.round(a.width * scale)), height: Math.max(8, Math.round(a.height * scale)) }];
    while (Math.min(sizes.at(-1)!.width, sizes.at(-1)!.height) > 18 && sizes.length < 6) sizes.push({ width: Math.ceil(sizes.at(-1)!.width / 2), height: Math.ceil(sizes.at(-1)!.height / 2) });
    const steps = [a, b].map((pic) => {
      const grays: Tex[] = [];
      sizes.forEach((s, l) => grays.push(this.pass(encoder, 'gray', s, l ? 0 : 1, l ? grays[l - 1]! : pic)));
      return grays.map((g, l) => this.pass(encoder, 'slope', sizes[l]!, 0, g));
    });
    const flows = [0, 1].map((way) => {
      const [own, other] = [steps[way]!, steps[1 - way]!];
      let flow: Tex | null = null;
      for (let l = sizes.length - 1; l >= 0; l--) {
        for (let i = 0; i < (l ? 4 : 3); i++) {
          const next: Tex = this.pass(encoder, 'step', sizes[l]!, flow ? 0 : 1, flow ?? own[l]!, own[l]!, other[l]!);
          if (flow) pool.give(flow);
          flow = this.pass(encoder, 'calm', sizes[l]!, i === 0 ? 2 : 1, next, own[l]!);
          pool.give(next);
        }
      }
      return flow!;
    });
    const texture = this.device.createTexture({ size: [sizes[0]!.width, sizes[0]!.height], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const flow: Tex = { texture, view: texture.createView(), ...sizes[0]! };
    this.pass(encoder, 'both', sizes[0]!, 0, flows[0]!, flows[1]!, flows[0]!, flow);
    for (const x of [...steps.flat(), ...flows]) pool.give(x);
    return { flow, texture };
  }
  destroy(): void { this.forget(); }
}
