import { effectDef, transitionDef, valueAt, type Animatable, type Effect, type EffectType, type Lut, type Mask, type Tick } from '@editor/schema';
import { EXTRA, SHADERS } from './catalog';
import { HEAD, packParams, paramFunctions, type Pass } from './common';
import { TexturePool, Uniforms, type Tex } from './gpu';
import { TRANSITION_HEAD, TRANSITION_SHADERS } from './transitions';
import { MASK_FLOATS, maskShader, packMasks } from './masks';

/** Прошлый кадр клипа или null, если его ещё нет. */
export type History = (back: number) => GPUTextureView | null;
export type EffectContext = {
  encoder: GPUCommandEncoder;
  /** Время внутри клипа. */
  t: Tick;
  seconds: number;
  frame: number;
  history: History;
  masks: readonly Mask[];
  /** Из координат рисунка в координаты клипа. */
  inverse: readonly number[];
  clipAspect: number;
};

const FLOATS = 52;
const IDENTITY = [1, 0, 0, 0, 1, 0];

/** Значение параметра эффекта в этот момент. */
export const paramAt = (e: Effect, name: string, t: Tick): unknown => {
  const a = e.params[name];
  return a ? valueAt(a, t) : effectDef(e.type)?.params[name]?.value;
};
export const amountAt = (e: Effect, t: Tick): number => (e.amount ? Math.min(1, Math.max(0, valueAt(e.amount, t))) : 1);

/** Выполняет эффекты: проход за проходом, из текстуры в текстуру. */
export class EffectRunner {
  readonly layout: GPUBindGroupLayout;
  private readonly pipelineLayout: GPUPipelineLayout;
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly curves = new Map<string, GPUTextureView>();
  private readonly luts = new Map<string, { view: GPUTextureView; texture: GPUTexture; lut: Lut; width: number }>();
  private readonly blank: GPUTextureView;

  constructor(private readonly device: GPUDevice, readonly uniforms: Uniforms, readonly pool: TexturePool, readonly sampler: GPUSampler) {
    const tex = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: {} });
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} }, tex(2), tex(3), tex(4),
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    this.blank = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING }).createView();
  }

  setLut(id: string, lut: Lut): void {
    this.luts.get(id)?.texture.destroy();
    // Куб лежит на плоскости слоями в ряд, длинная одномерная таблица строками.
    const [width, height] = lut.kind === '3d' ? [lut.size * lut.size, lut.size] : [Math.min(lut.size, 4096), Math.ceil(lut.size / 4096)];
    const px = new Float32Array(width * height * 4);
    const n = lut.data.length / 3;
    for (let i = 0; i < n; i++) {
      const at = lut.kind === '3d' ? (Math.floor(i / (lut.size * lut.size)) * lut.size + (i % lut.size) + (Math.floor(i / lut.size) % lut.size) * width) * 4 : i * 4;
      px.set(lut.data.subarray(i * 3, i * 3 + 3), at);
      px[at + 3] = 1;
    }
    const texture = this.upload(px, width, height);
    this.luts.set(id, { texture, view: texture.createView(), lut, width });
  }
  hasLut(id: string): boolean {
    return this.luts.has(id);
  }

  private upload(px: Float32Array, width: number, height: number): GPUTexture {
    const texture = this.device.createTexture({ size: [width, height], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.device.queue.writeTexture({ texture }, toHalf(px), { bytesPerRow: width * 8 }, [width, height]);
    return texture;
  }

  private curveView(e: Effect, t: Tick): GPUTextureView {
    const all = ['all', 'red', 'green', 'blue'].map((k) => paramAt(e, k, t) as { x: number; y: number }[]);
    const key = JSON.stringify(all);
    let view = this.curves.get(key);
    if (!view) {
      const [m, r, g, b] = all.map(curveTable);
      const px = new Float32Array(256 * 4);
      for (let i = 0; i < 256; i++) px.set([r!, g!, b!].map((c) => sample(m!, c[i]!)), i * 4);
      view = this.upload(px, 256, 1).createView();
      if (this.curves.size > 200) this.curves.clear();
      this.curves.set(key, view);
    }
    return view;
  }

  pipeline(key: string, code: () => string): GPURenderPipeline {
    let p = this.pipelines.get(key);
    if (!p) {
      const module = this.device.createShaderModule({ code: code(), label: key });
      p = this.device.createRenderPipeline({ label: key, layout: this.pipelineLayout, vertex: { module }, fragment: { module, targets: [{ format: 'rgba16float' }] } });
      this.pipelines.set(key, p);
    }
    return p;
  }
  effectPipeline(type: EffectType, index: number, pass: Pass): GPURenderPipeline {
    return this.pipeline(`${type}/${index}`, () => `${HEAD}\n${paramFunctions(effectDef(type)!)}\n${EXTRA[type] ?? ''}\nfn fx(uv: vec2f) -> vec4f { ${pass.code} }\n@fragment fn fs(v: VOut) -> @location(0) vec4f { return fx(v.uv); }`);
  }

  /** Один полноэкранный проход. */
  draw(encoder: GPUCommandEncoder, pipeline: GPURenderPipeline, target: Tex, u: { offset: number; size: number }, src: GPUTextureView, orig: GPUTextureView = this.blank, aux: GPUTextureView = this.blank): void {
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniforms.buffer, offset: u.offset, size: u.size } }, { binding: 1, resource: this.sampler },
        { binding: 2, resource: src }, { binding: 3, resource: orig }, { binding: 4, resource: aux },
      ],
    }));
    pass.draw(3);
    pass.end();
  }

  /** Применяет эффект и возвращает новую картинку. Старая освобождается. */
  apply(e: Effect, input: Tex, c: EffectContext): Tex {
    const type = e.type as EffectType;
    const def = effectDef(e.type);
    const amount = amountAt(e, c.t);
    if (!def || amount <= 0) return input;
    const number = (name: string) => paramAt(e, name, c.t) as number;
    let passes = SHADERS[type];
    if (def.history) passes = def.history(number).map((back, i) => ({ ...passes[0]!, aux: { back }, x: i + 1 }));

    let current = input;
    passes.forEach((pass, i) => {
      let aux: GPUTextureView | undefined;
      let extra = [0, 1, 0, 0];
      let [x, y] = [pass.x ?? 0, 0];
      if (pass.aux === 'curve') aux = this.curveView(e, c.t);
      else if (pass.aux === 'lut') {
        const l = this.luts.get(number('lut') as unknown as string);
        if (l) {
          aux = l.view;
          [x, y] = [l.lut.size, l.lut.kind === '1d' ? 1 : 0];
          extra = [l.lut.min[0], l.lut.max[0], l.width, 0];
        }
      } else if (pass.aux) {
        const past = c.history(pass.aux.back);
        if (!past) return;
        aux = past;
      }
      const u = this.uniforms.take(FLOATS);
      u.data.set([input.width, input.height, c.seconds, c.frame, e.seed % 1000, def.history ? 0 : i, x, y, ...extra]);
      packParams(def, (n) => paramAt(e, n, c.t), u.data, 12);
      const out = this.pool.take(input.width, input.height);
      this.draw(c.encoder, this.effectPipeline(type, def.history ? 0 : i, pass), out, u, current.view, input.view, aux);
      if (current !== input) this.pool.give(current);
      current = out;
    });
    if (current === input) return input;

    const masks = c.masks.filter((m) => e.maskIds.includes(m.id));
    if (amount < 1 || masks.length) {
      const mixed = this.masked(current, input, masks, amount, false, c);
      this.pool.give(current);
      current = mixed;
    }
    this.pool.give(input);
    return current;
  }

  /** Переход: из двух картинок кадра одну. null вместо картинки: там пусто. */
  transition(encoder: GPUCommandEncoder, tr: { type: string; seed: number; params: Record<string, Animatable> }, o: { p: number; seconds: number; width: number; height: number; map: GPUTextureView | null }, from: Tex | null, to: Tex | null): Tex {
    // Переход из новой версии редактора рисуем обычным растворением.
    const type = (Object.hasOwn(TRANSITION_SHADERS, tr.type) ? tr.type : 'cross') as keyof typeof TRANSITION_SHADERS;
    const def = transitionDef(type)!;
    let last: Tex | null = null;
    TRANSITION_SHADERS[type].forEach((code, i) => {
      const u = this.uniforms.take(FLOATS);
      u.data.set([o.width, o.height, o.seconds, 0, tr.seed % 1000, i, o.p, o.map ? 1 : 0, 0, 1, 0, 0]);
      packParams(def, (n) => tr.params[n]?.value, u.data, 12);
      const out = this.pool.take(o.width, o.height);
      const pipeline = this.pipeline(`transition/${type}/${i}`, () => `${HEAD}\n${TRANSITION_HEAD}\n${paramFunctions(def)}\nfn fx(uv: vec2f) -> vec4f { ${code} }\n@fragment fn fs(v: VOut) -> @location(0) vec4f { return fx(v.uv); }`);
      this.draw(encoder, pipeline, out, u, from?.view ?? this.blank, to?.view ?? this.blank, last?.view ?? o.map ?? this.blank);
      if (last) this.pool.give(last);
      last = out;
    });
    return last!;
  }

  /** cut: вырезает картинку по маскам. Иначе смешивает src с orig. */
  masked(src: Tex, orig: Tex, masks: readonly Mask[], amount: number, cut: boolean, c: EffectContext): Tex {
    const u = this.uniforms.take(MASK_FLOATS);
    packMasks(u.data, { width: src.width, height: src.height, amount, masks, t: c.t, inverse: c.inverse, clipAspect: c.clipAspect, cut });
    const out = this.pool.take(src.width, src.height);
    this.draw(c.encoder, this.pipeline('mask', () => maskShader), out, u, src.view, orig.view);
    return out;
  }
  /** Перенос света: края вырезанного человека подхватывают свет фона. */
  wrap(fg: Tex, back: Tex, strength: number, encoder: GPUCommandEncoder): Tex {
    const pass = (key: string, body: string, src: Tex, orig: Tex, x = 0) => {
      const u = this.uniforms.take(FLOATS);
      u.data.set([fg.width, fg.height, 0, 0, 0, 0, x, strength]);
      const out = this.pool.take(fg.width, fg.height);
      this.draw(encoder, this.pipeline(`wrap/${key}`, () => `${HEAD}\n@fragment fn fs(v: VOut) -> @location(0) vec4f { let uv = v.uv; ${body} }`), out, u, src.view, orig.view);
      return out;
    };
    // rgb: размытый фон, a: размытая пустота вокруг человека.
    const a = pass('mix', 'return vec4f(T(uv).rgb, 1.0 - O(uv).a);', back, fg);
    const b = pass('x', 'return blur(uv, vec2f(1.0, 0.0), 0.04);', a, a);
    const d = pass('y', 'return blur(uv, vec2f(0.0, 1.0), 0.04);', b, b);
    const out = pass('add', 'let c = O(uv); let w = T(uv); let k = clamp(w.a * 1.6 * u.y, 0.0, 1.0) * c.a; return vec4f(c.rgb * (1.0 - k * 0.5) + w.rgb * k, c.a);', d, fg);
    for (const t of [a, b, d]) this.pool.give(t);
    return out;
  }
  static identity = IDENTITY;

  destroy(): void {
    for (const l of this.luts.values()) l.texture.destroy();
  }
}

/** Монотонная кривая через точки: без выбросов между ними. */
export function curveTable(points: readonly { x: number; y: number }[]): Float32Array {
  const p = [...points].sort((a, b) => a.x - b.x);
  const n = p.length;
  const d = p.slice(1).map((q, i) => (q.y - p[i]!.y) / (q.x - p[i]!.x));
  const m = p.map((_, i) => (i === 0 ? d[0]! : i === n - 1 ? d[n - 2]! : d[i - 1]! * d[i]! <= 0 ? 0 : (2 * d[i - 1]! * d[i]!) / (d[i - 1]! + d[i]!)));
  return Float32Array.from({ length: 256 }, (_, k) => {
    const x = k / 255;
    if (x <= p[0]!.x) return p[0]!.y;
    if (x >= p[n - 1]!.x) return p[n - 1]!.y;
    const i = p.findIndex((q) => q.x > x) - 1;
    const h = p[i + 1]!.x - p[i]!.x;
    const t = (x - p[i]!.x) / h;
    const [t2, t3] = [t * t, t * t * t];
    return Math.min(1, Math.max(0, (2 * t3 - 3 * t2 + 1) * p[i]!.y + (t3 - 2 * t2 + t) * h * m[i]! + (3 * t2 - 2 * t3) * p[i + 1]!.y + (t3 - t2) * h * m[i + 1]!));
  });
}
function sample(table: Float32Array, x: number): number {
  const at = Math.min(255, Math.max(0, x * 255));
  const i = Math.floor(at);
  return table[i]! + ((table[Math.min(255, i + 1)]! - table[i]!) * (at - i));
}

function toHalf(px: Float32Array): Uint16Array<ArrayBuffer> {
  const bits = new Int32Array(1);
  const float = new Float32Array(bits.buffer);
  return Uint16Array.from(px, (v) => {
    float[0] = v;
    const b = bits[0]!;
    const sign = (b >>> 16) & 0x8000;
    const e = ((b >>> 23) & 0xff) - 112;
    if (e >= 31) return sign | 0x7bff;
    const m = b & 0x7fffff;
    if (e <= 0) return e < -10 ? sign : sign | (((m | 0x800000) >> (14 - e)) + (((m | 0x800000) >> (13 - e)) & 1));
    return sign | ((e << 10) + (m >> 13) + ((m >> 12) & 1));
  });
}
