import { effectDef, formatTimecode, secondsToTicks, transitionDef, valueAt, type Animatable, type Effect, type EffectType, type Lut, type Mask, type Rational, type Tick } from '@editor/schema';
import { EXTRA, SHADERS } from './catalog';
import { HEAD, packParams, paramFunctions, type Pass } from './common';
import { TexturePool, Uniforms, type Tex } from './gpu';
import { TRANSITION_HEAD, TRANSITION_SHADERS } from './transitions';
import { flowShaders } from './flow';
import { blendShader } from './blend';
import { flatten, MASK_FLOATS, maskShader, packMasks, PATH_POINTS, pathRows } from './masks';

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
  /** Силуэт человека для удаления фона. Нет: ещё не посчитан или не загрузился. */
  matte?: GPUTextureView | undefined;
  /** Тик секвенции, частота кадров и секунда исходника: для часов на картинке. */
  tick: Tick;
  fps: Rational;
  source: number;
  /** Сколько строк в самом файле. Нужно деинтерлейсу. */
  lines: number;
};

const FLOATS = 52;
const IDENTITY = [1, 0, 0, 0, 1, 0];

/** Значение параметра эффекта в этот момент. */
export const paramAt = (e: Effect, name: string, t: Tick): unknown => {
  const a = e.params[name];
  return a ? valueAt(a, t) : effectDef(e.type)?.params[name]?.value;
};
export const amountAt = (e: Effect, t: Tick): number => (e.amount ? Math.min(1, Math.max(0, valueAt(e.amount, t))) : 1);

/** Часы, минуты, секунды и кадры или сотые. */
function clockOf(e: Effect, c: EffectContext): number[] {
  if (e.type === 'timecode') {
    const from = paramAt(e, 'clock', c.t);
    return formatTimecode(from === 'clip' ? c.t : from === 'source' ? secondsToTicks(c.source) : c.tick, c.fps).split(':').map(Number);
  }
  const start = paramAt(e, 'begin', c.t) as number;
  const s = Math.max(0, paramAt(e, 'mode', c.t) === 'countdown' ? start - c.seconds : start + c.seconds) + 1e-6;
  // Обратный отсчёт показывает ноль только в самом конце.
  const shown = paramAt(e, 'mode', c.t) === 'countdown' && paramAt(e, 'format', c.t) !== 'tenths' ? Math.ceil(s - 1e-3) : s;
  return [Math.floor(shown / 3600), Math.floor(shown / 60) % 60, Math.floor(shown) % 60, Math.floor(shown * 100) % 100];
}

type TransitionKey = keyof typeof TRANSITION_SHADERS;
/** Переход из новой версии редактора рисуем обычным растворением. */
const known = (type: string): TransitionKey => (Object.hasOwn(TRANSITION_SHADERS, type) ? type : 'cross') as TransitionKey;
const transitionShader = (type: TransitionKey, i: number): [string, () => string] =>
  [`transition/${type}/${i}`, () => `${HEAD}\n${TRANSITION_HEAD}\n${paramFunctions(transitionDef(type)!)}\nfn fx(uv: vec2f) -> vec4f { ${TRANSITION_SHADERS[type][i]} }\n@fragment fn fs(v: VOut) -> @location(0) vec4f { return fx(v.uv); }`];
/** Перенос света от фона на вырезанного человека. */
const WRAP = {
  mix: 'return vec4f(T(uv).rgb, 1.0 - O(uv).a);',
  x: 'return blur(uv, vec2f(1.0, 0.0), 0.04);',
  y: 'return blur(uv, vec2f(0.0, 1.0), 0.04);',
  add: 'let c = O(uv); let w = T(uv); let k = clamp(w.a * 1.6 * u.y, 0.0, 1.0) * c.a; return vec4f(c.rgb * (1.0 - k * 0.5) + w.rgb * k, c.a);',
} as const;
const wrapShader = (key: keyof typeof WRAP): [string, () => string] => [`wrap/${key}`, () => `${HEAD}\n@fragment fn fs(v: VOut) -> @location(0) vec4f { let uv = v.uv; ${WRAP[key]} }`];

/** Выполняет эффекты: проход за проходом, из текстуры в текстуру. */
export type Needs = { effects?: readonly string[]; transition?: string; blend?: boolean; flow?: boolean };
export class EffectRunner {
  readonly layout: GPUBindGroupLayout;
  private readonly pipelineLayout: GPUPipelineLayout;
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  /** Ждут сборки заранее: ключ и текст шейдера. */
  private wanted = new Map<string, () => string>();
  private readonly building = new Map<string, Promise<void>>();
  private readonly failed = new Set<string>();
  private gone = false;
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

  /** Пять кривых HSL строками одной таблицы, в порядке каталога. */
  private hslView(e: Effect, t: Tick): GPUTextureView {
    const def = effectDef('hslCurves')!;
    const all = Object.entries(def.params).map(([k, p]) => [paramAt(e, k, t) as { x: number; y: number }[], p.type === 'curve' && p.axis === 'hue'] as const);
    const key = `hsl${JSON.stringify(all)}`;
    let view = this.curves.get(key);
    if (!view) {
      const px = new Float32Array(256 * 5 * 4);
      all.forEach(([points, loop], row) => curveTable(points, loop).forEach((y, i) => px.set([y, y, y, 1], (row * 256 + i) * 4)));
      view = this.upload(px, 256, 5).createView();
      if (this.curves.size > 200) this.curves.clear();
      this.curves.set(key, view);
    }
    return view;
  }

  private curveView(e: Effect, t: Tick): GPUTextureView {
    const all = ['all', 'red', 'green', 'blue'].map((k) => paramAt(e, k, t) as { x: number; y: number }[]);
    const key = JSON.stringify(all);
    let view = this.curves.get(key);
    if (!view) {
      const [m, r, g, b] = all.map((c) => curveTable(c));
      const px = new Float32Array(256 * 4);
      for (let i = 0; i < 256; i++) px.set([r!, g!, b!].map((c) => sample(m!, c[i]!)), i * 4);
      view = this.upload(px, 256, 1).createView();
      if (this.curves.size > 200) this.curves.clear();
      this.curves.set(key, view);
    }
    return view;
  }

  /** Точки контуров: число режем на грубую и точную часть, иначе на 4K край дрожит. */
  private pathView(masks: readonly Mask[], t: Tick): GPUTextureView | undefined {
    const rows = pathRows(masks, t);
    if (!rows.length) return undefined;
    const key = `path${JSON.stringify(rows)}`;
    let view = this.curves.get(key);
    if (!view) {
      const px = new Float32Array(PATH_POINTS * rows.length * 4);
      const part = (v: number) => { const hi = Math.round(v * 256) / 256; return [hi, v - hi] as const; };
      rows.forEach((nodes, row) => flatten(nodes).forEach((p, i) => { const [x, y] = [part(p.x), part(p.y)]; px.set([x[0], y[0], x[1], y[1]], (row * PATH_POINTS + i) * 4); }));
      view = this.upload(px, PATH_POINTS, rows.length).createView();
      if (this.curves.size > 200) this.curves.clear();
      this.curves.set(key, view);
    }
    return view;
  }

  private describe(key: string, code: () => string): GPURenderPipelineDescriptor {
    const module = this.device.createShaderModule({ code: code(), label: key });
    return { label: key, layout: this.pipelineLayout, vertex: { module }, fragment: { module, targets: [{ format: 'rgba16float' }] } };
  }
  pipeline(key: string, code: () => string): GPURenderPipeline {
    let p = this.pipelines.get(key);
    if (!p) {
      this.wanted.delete(key);
      this.pipelines.set(key, (p = this.device.createRenderPipeline(this.describe(key, code))));
    }
    return p;
  }
  private static effectShader(type: EffectType, index: number, pass: Pass): [string, () => string] {
    return [`${type}/${index}`, () => `${HEAD}\n${paramFunctions(effectDef(type)!)}\n${EXTRA[type] ?? ''}\nfn fx(uv: vec2f) -> vec4f { ${pass.code} }\n@fragment fn fs(v: VOut) -> @location(0) vec4f { return fx(v.uv); }`];
  }
  effectPipeline(type: EffectType, index: number, pass: Pass): GPURenderPipeline {
    return this.pipeline(...EffectRunner.effectShader(type, index, pass));
  }

  /**
   * Собирает шейдеры заранее, в фоне. Сборка занимает десятки миллисекунд, и если начать её
   * на первом кадре эффекта или перехода, воспроизведение в этом месте запнётся.
   */
  warm(o: Needs): void {
    for (const [key, code] of this.missing(o)) if (!this.building.has(key)) this.wanted.set(key, code);
    this.buildNext();
  }
  /** Ждёт, пока соберётся всё перечисленное. Его очередь идёт первой. */
  async ready(needs: readonly Needs[]): Promise<void> {
    const first = new Map(needs.flatMap((o) => this.missing(o)).filter(([key]) => !this.building.has(key)));
    this.wanted = new Map([...first, ...this.wanted]);
    this.buildNext(4);
    for (;;) {
      if (this.gone || !this.building.size || !needs.some((o) => this.missing(o).length)) return;
      await Promise.race(this.building.values());
    }
  }
  private missing(o: Needs): [string, () => string][] {
    const out: [string, () => string][] = [];
    const want = (key: string, code: () => string) => { if (!this.pipelines.has(key) && !this.failed.has(key)) out.push([key, code]); };
    for (const type of (o.effects ?? []) as EffectType[]) {
      const def = effectDef(type);
      if (!def || !Object.hasOwn(SHADERS, type)) continue;
      SHADERS[type].forEach((pass, i) => want(...EffectRunner.effectShader(type, i, pass)));
      if (type === 'chromaKey') for (const key of Object.keys(WRAP) as (keyof typeof WRAP)[]) want(...wrapShader(key));
    }
    if (o.transition) {
      const type = known(o.transition);
      TRANSITION_SHADERS[type].forEach((_, i) => want(...transitionShader(type, i)));
    }
    if (o.flow) flowShaders(want);
    if (o.blend) { want('blend', () => blendShader); want('mask', () => maskShader); }
    return out;
  }
  /** По две за раз: видеокарта в это время ещё и показывает ролик. */
  private buildNext(atOnce = 2): void {
    while (this.building.size < atOnce && this.wanted.size && !this.gone) {
      const [key, code] = this.wanted.entries().next().value!;
      this.wanted.delete(key);
      // Не собралось: ошибку покажет обычный путь, когда эффект дойдёт до экрана.
      this.building.set(key, this.device.createRenderPipelineAsync(this.describe(key, code))
        .then((p) => { if (!this.pipelines.has(key)) this.pipelines.set(key, p); }, () => { this.failed.add(key); })
        .finally(() => { this.building.delete(key); this.buildNext(atOnce); }));
    }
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
    // Первый проход повторяется на каждый прошлый кадр, остальные идут после них по одному разу.
    const backs = def.history?.(number).length ?? 0;
    if (def.history) passes = [...def.history(number).map((back, i) => ({ ...passes[0]!, aux: { back }, x: i + 1 })), ...passes.slice(1)];

    if (passes.some((p) => p.aux === 'matte') && !c.matte) return input;

    let current = input;
    /** Сколько прошлых кадров нашлось. */
    let used = 0;
    passes.forEach((pass, i) => {
      const n = def.history ? (i < backs ? 0 : i - backs + 1) : i;
      let aux: GPUTextureView | undefined;
      let extra = def.clock ? clockOf(e, c) : [0, 1, c.lines, 0];
      let [x, y] = [pass.x ?? 0, used];
      if (pass.aux === 'curve') aux = this.curveView(e, c.t);
      else if (pass.aux === 'hsl') aux = this.hslView(e, c.t);
      else if (pass.aux === 'matte') aux = c.matte;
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
        used++;
      }
      const u = this.uniforms.take(FLOATS);
      u.data.set([input.width, input.height, c.seconds, c.frame, e.seed % 1000, n, x, y, ...extra]);
      packParams(def, (n) => paramAt(e, n, c.t), u.data, 12);
      const out = this.pool.take(input.width, input.height);
      this.draw(c.encoder, this.effectPipeline(type, n, pass), out, u, current.view, input.view, aux);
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
    const type = known(tr.type);
    const def = transitionDef(type)!;
    let last: Tex | null = null;
    TRANSITION_SHADERS[type].forEach((_, i) => {
      const u = this.uniforms.take(FLOATS);
      u.data.set([o.width, o.height, o.seconds, 0, tr.seed % 1000, i, o.p, o.map ? 1 : 0, 0, 1, 0, 0]);
      packParams(def, (n) => tr.params[n]?.value, u.data, 12);
      const out = this.pool.take(o.width, o.height);
      this.draw(encoder, this.pipeline(...transitionShader(type, i)), out, u, from?.view ?? this.blank, to?.view ?? this.blank, last?.view ?? o.map ?? this.blank);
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
    this.draw(c.encoder, this.pipeline('mask', () => maskShader), out, u, src.view, orig.view, this.pathView(masks, c.t));
    return out;
  }
  /** Стабилизация: m переводит точку экрана в точку исходного кадра, roll: на сколько сдвинуты строки от первой до последней. */
  steady(pic: Tex, m: readonly number[], roll: readonly [number, number], encoder: GPUCommandEncoder): Tex {
    const u = this.uniforms.take(FLOATS);
    u.data.set([pic.width, pic.height]);
    u.data.set([m[0]!, m[1]!, m[2]!, 0, m[3]!, m[4]!, m[5]!, 0, ...roll], 12);
    const out = this.pool.take(pic.width, pic.height);
    // Кубическая выборка: обычная после сдвига на полточки мылит, и мыло мигает от кадра к кадру.
    this.draw(encoder, this.pipeline('steady', () => `${HEAD}\n@fragment fn fs(v: VOut) -> @location(0) vec4f {
      let p = vec3f(v.uv, 1.0); var q = vec2f(dot(u.p[0].xyz, p), dot(u.p[1].xyz, p)); q += u.p[2].xy * (q.y - 0.5);
      let s = q * u.size; let c = floor(s - 0.5) + 0.5; let f = s - c;
      let w0 = f * (-0.5 + f * (1.0 - 0.5 * f)); let w1 = 1.0 + f * f * (-2.5 + 1.5 * f); let w2 = f * (0.5 + f * (2.0 - 1.5 * f)); let w3 = f * f * (-0.5 + 0.5 * f);
      let w12 = w1 + w2; let a = (c - 1.0) / u.size; let b = (c + w2 / w12) / u.size; let d = (c + 2.0) / u.size;
      var o = T(vec2f(b.x, a.y)) * w12.x * w0.y + T(vec2f(a.x, b.y)) * w0.x * w12.y + T(b) * w12.x * w12.y + T(vec2f(d.x, b.y)) * w3.x * w12.y + T(vec2f(b.x, d.y)) * w12.x * w3.y;
      let k = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
      let e = min(q, 1.0 - q) * u.size + 0.5; return max(o / k, vec4f(0.0)) * clamp(min(e.x, e.y), 0.0, 1.0);
    }`), out, u, pic.view);
    return out;
  }
  /** Форму картинке задаёт другая дорожка: её прозрачность или яркость (CL-09). */
  matted(pic: Tex, matte: Tex, by: 'alpha' | 'luma', inverted: boolean, encoder: GPUCommandEncoder): Tex {
    const u = this.uniforms.take(FLOATS);
    u.data.set([pic.width, pic.height, 0, 0, 0, 0, by === 'luma' ? 1 : 0, inverted ? 1 : 0]);
    const out = this.pool.take(pic.width, pic.height);
    this.draw(encoder, this.pipeline('matte', () => `${HEAD}\n@fragment fn fs(v: VOut) -> @location(0) vec4f { let m = O(v.uv); let k = select(m.a, lum(enc3(m.rgb)), u.x > 0.5); return T(v.uv) * clamp(mix(k, 1.0 - k, u.y), 0.0, 1.0); }`), out, u, pic.view, matte.view);
    return out;
  }
  /** Перенос света: края вырезанного человека подхватывают свет фона. */
  wrap(fg: Tex, back: Tex, strength: number, encoder: GPUCommandEncoder): Tex {
    const pass = (key: keyof typeof WRAP, src: Tex, orig: Tex, x = 0) => {
      const u = this.uniforms.take(FLOATS);
      u.data.set([fg.width, fg.height, 0, 0, 0, 0, x, strength]);
      const out = this.pool.take(fg.width, fg.height);
      this.draw(encoder, this.pipeline(...wrapShader(key)), out, u, src.view, orig.view);
      return out;
    };
    // rgb: размытый фон, a: размытая пустота вокруг человека.
    const a = pass('mix', back, fg);
    const b = pass('x', a, a);
    const d = pass('y', b, b);
    const out = pass('add', d, fg);
    for (const t of [a, b, d]) this.pool.give(t);
    return out;
  }
  static identity = IDENTITY;

  destroy(): void {
    this.gone = true;
    for (const l of this.luts.values()) l.texture.destroy();
  }
}

/** Монотонная кривая через точки: без выбросов между ними. */
/** loop: кривая по кругу тона, конец сходится с началом. */
export function curveTable(points: readonly { x: number; y: number }[], loop = false): Float32Array {
  let p = [...points].sort((a, b) => a.x - b.x);
  if (loop) {
    // Точка в нуле и точка в единице это одно и то же место.
    const inner = p.filter((q) => q.x > 0.0001 && q.x < 0.9999);
    const seam = inner.length ? [] : [{ x: 0, y: p[0]!.y }];
    const own = inner.length ? inner : seam;
    p = [-1, 0, 1].flatMap((k) => own.map((q) => ({ x: q.x + k, y: q.y }))).concat(seam.length ? [{ x: 2, y: p[0]!.y }] : []);
  }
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
