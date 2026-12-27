import { effectDef, frameDuration, invert, tickToFrame, ticksToSeconds, valueAt, type Effect, type Lut, type Mask, type Rational, type Tick } from '@editor/schema';
import { VideoSample } from 'mediabunny';
import { blendIndex, blendShader, KNOCKOUT } from './effects/blend';
import { FlowMaker } from './effects/flow';
import { Full, TexturePool, Uniforms, type Tex } from './effects/gpu';
import { amountAt, EffectRunner, type Needs, paramAt, type EffectContext } from './effects/runner';
import { crossingAt, isAdjustment, matteId, shownFrom, sourceTickAt, sourceOfSpan, type Crossing, type Layer, type Look } from './scene';
import { Scopes, type ScopeKind } from './scopes';
import { artSize } from './text';
import type { FontBook } from './text/fonts';
import { ArtPainter, type Matrix } from './text/painter';
import { steadyAt, steadyPlane } from './vision/steady';
import { isPlain, LAYER_FLOATS, layerShader, outputShader, type ViewMode, type SourceKind } from './shaders';

export type AdapterSummary = { vendor: string; architecture: string; description: string };
export type FrameScene = { width: number; height: number; fps: Rational };

/** Прошлые кадры храним небольшими: они всегда размыты или полупрозрачны. */
const HISTORY_WIDTH = 960;
/** Шумоподавлению нужны все детали. */
const FINE_WIDTH = 1920;
const HISTORY_LIMIT = 30;
type Past = { key: string; frames: Map<Tick, { texture: GPUTexture; view: GPUTextureView }> };

/** Второй кадр клипа и его доля (CL-06). flow: не смешивать, а дорисовать движение. */
export type Mix = { sample: VideoSample; weight: number; flow?: boolean };
export type Mixes = ReadonlyMap<string, Mix>;
const NONE: Mixes = new Map();
const setFix = (data: Float32Array, fix: number[] | undefined) => { if (fix) { data.set(fix, 20); data[32] = 1; } };

/** Где клип стоит в кадре, в точках секвенции. */
type Placement = { ax: number; ay: number; bx: number; by: number; x: number; y: number };

/** Единственный путь к картинке: превью и экспорт вызывают один и тот же renderFrame. */
export class Renderer {
  path: 'external' | 'texture';
  readonly adapter: AdapterSummary;
  /** Куда рисуем, если канвас не отдаёт картинку кодировщику. */
  private readback: { texture: GPUTexture; buffer: GPUBuffer; stride: number } | null = null;
  /** Кадры, отправленные на GPU и ещё не посчитанные. */
  pending = 0;
  lastGpuMs = 0;
  onError?: (message: string) => void;
  /** Кадр испортился при передаче в видеокарту. Путь уже сменён, прошлые кадры выброшены: нарисуйте ещё раз. */
  onBroken?: () => void;

  private readonly uniforms: Uniforms;
  private readonly pool: TexturePool;
  private readonly effects: EffectRunner;
  private readonly art: ArtPainter;
  private readonly flow: FlowMaker;
  private readonly sampler: GPUSampler;
  private readonly layerPipelines = new Map<string, GPURenderPipeline>();
  private outputPipeline: GPURenderPipeline;
  private width: number;
  private height: number;
  private copies = new Map<string, GPUTexture>();
  private scratch: OffscreenCanvasRenderingContext2D | null = null;
  private readonly past = new Map<string, Past>();
  private scopes: Scopes | null = null;
  private readonly maps = new Map<string, { texture: GPUTexture; view: GPUTextureView }>();
  private fixes: Record<string, number[] | undefined> = {};

  private constructor(
    private device: GPUDevice,
    private context: GPUCanvasContext,
    private format: GPUTextureFormat,
    adapter: GPUAdapter,
    width: number,
    height: number,
    forceCopy: boolean,
    private readonly alpha: boolean,
  ) {
    this.path = !forceCopy && 'importExternalTexture' in device ? 'external' : 'texture';
    const { vendor, architecture, description } = adapter.info;
    this.adapter = { vendor, architecture, description };
    this.width = width;
    this.height = height;

    device.lost.then((info) => {
      if (info.reason !== 'destroyed') this.onError?.(`Видеокарта отключилась: ${info.message}`);
    });
    device.onuncapturederror = (e) => this.onError?.(e.error.message);

    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.uniforms = new Uniforms(device);
    this.pool = new TexturePool(device);
    this.effects = new EffectRunner(device, this.uniforms, this.pool, this.sampler);

    this.art = new ArtPainter(device, this.sampler);
    this.flow = new FlowMaker(device, this.effects);

    this.outputPipeline = this.makeOutput({ p3: false, warn: false });
  }
  private makeOutput(view: ViewMode): GPURenderPipeline {
    const module = this.device.createShaderModule({ code: outputShader(this.alpha, view) });
    return this.device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: this.format }] } });
  }
  /** Только для экрана: в экспорт это не попадает. */
  setView(view: ViewMode): void {
    this.outputPipeline = this.makeOutput(view);
    this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque', colorSpace: view.p3 ? 'display-p3' : 'srgb' });
  }

  private readonly checks = new Set<Promise<void>>();
  private broken = false;
  /** В этой отправке есть кадр, который Chrome сначала копирует из памяти. */
  private fragile = false;
  /**
   * Отправка кадра с проверкой. Когда видео декодирует процессор, Chrome делает из кадра временную текстуру
   * и изредка удаляет её раньше срока. Тогда дальше берём кадры копией: она наша, её никто не удалит.
   */
  private submit(encoder: GPUCommandEncoder): void {
    const { device, path } = this;
    // Кадр аппаратного декодера уже лежит в видеокарте, копии у него нет. Проверка стоит пары миллисекунд, зря её не делаем.
    if (!this.fragile) return device.queue.submit([encoder.finish()]);
    this.fragile = false;
    device.pushErrorScope('validation');
    device.queue.submit([encoder.finish()]);
    const check = device.popErrorScope().then((e) => {
      if (!e) return;
      if (path !== 'external') return this.onError?.(e.message);
      console.warn(`Кадр не дошёл до видеокарты, дальше через копию: ${e.message}`);
      this.path = 'texture';
      this.broken = true;
      for (const id of [...this.past.keys()]) this.forget(id);
      for (const m of this.maps.values()) m.texture.destroy();
      this.maps.clear();
      this.flow.forget();
      this.onBroken?.();
    }, () => {}).finally(() => this.checks.delete(check));
    this.checks.add(check);
  }
  /** Дошло ли до видеокарты всё, что отправили. false: этот кадр надо нарисовать заново. */
  async settled(): Promise<boolean> {
    await Promise.all(this.checks);
    const ok = !this.broken;
    this.broken = false;
    return ok;
  }

  private readonly warmed = new WeakSet<Layer>();
  /** Готовит в фоне всё, чем рисуются эти слои. Первыми те, что впереди плейхеда. */
  warm(layers: readonly Layer[], from: Tick): void {
    for (const kind of [this.path, 'linear'] as const) for (const plain of [true, false]) {
      const key = kind + plain;
      if (this.layerPipelines.has(key) || this.warming.has(key)) continue;
      this.warming.set(key, this.device.createRenderPipelineAsync(this.describeLayer(kind, plain)).then((p) => { if (!this.layerPipelines.has(key)) this.layerPipelines.set(key, p); }, () => {}));
    }
    // Сцена приходит на каждое движение ползунка, а новых слоёв в ней обычно один.
    const fresh = layers.filter((l) => !this.warmed.has(l));
    const ahead = (l: Layer) => (l.start + l.duration < from ? Infinity : l.start);
    for (const l of fresh.map((l) => [ahead(l), l] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, l]) => l)) {
      this.warmed.add(l);
      if (l.art) this.art.warm();
      for (const n of needsOf(l)) this.effects.warm(n);
    }
  }
  private readonly warming = new Map<string, Promise<void>>();
  /** Собрано ли всё, чем рисуются эти слои. Зовут перед игрой: иначе ролик начнётся с рывка. */
  async ready(layers: readonly Layer[]): Promise<void> {
    await Promise.all([...this.warming.values(), this.effects.ready(layers.flatMap(needsOf)), layers.some((l) => l.art) && this.art.warm()]);
  }

  private describeLayer(kind: SourceKind, plain: boolean): GPURenderPipelineDescriptor {
    const module = this.device.createShaderModule({ code: layerShader(kind, plain) });
    const over: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
    return {
      layout: 'auto', vertex: { module },
      fragment: { module, targets: [{ format: 'rgba16float', blend: { color: over, alpha: over } }] },
      primitive: { topology: 'triangle-strip' },
    };
  }
  private layerPipeline(kind: SourceKind, plain: boolean): GPURenderPipeline {
    let p = this.layerPipelines.get(kind + plain);
    if (!p) this.layerPipelines.set(kind + plain, (p = this.device.createRenderPipeline(this.describeLayer(kind, plain))));
    return p;
  }

  /** Меняет разрешение картинки: другая секвенция или другое качество превью. */
  resize(width: number, height: number): void {
    if (this.width === width && this.height === height) return;
    this.context.canvas.width = this.width = width;
    this.context.canvas.height = this.height = height;
  }

  /** Поправки цветовых меток по файлам. */
  setColors(sources: Record<string, { color?: number[] | undefined }>): void {
    this.fixes = Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, s.color]));
  }
  /** Каких карт для шторок не хватает этим слоям. */
  missingMaps(layers: readonly Layer[], tick: Tick): string[] {
    return [...new Set(layers.flatMap((l) => { const m = crossingAt(l, tick)?.c.map; return m && !this.maps.has(m) ? [m] : []; }))];
  }
  setMap(id: string, sample: VideoSample): void {
    this.maps.get(id)?.texture.destroy();
    this.maps.set(id, this.small(`map/${id}`, sample, this.fixes[id]));
  }
  /** Шрифты для титров. Пока книги нет, титры не рисуются. */
  setFonts(book: FontBook): void {
    this.art.book = book;
  }
  setLut(id: string, lut: Lut): void {
    this.effects.setLut(id, lut);
  }
  /** Приборы (раздел 9.3). null: выключить. */
  setScopes(canvas: OffscreenCanvas | null, kind: ScopeKind = 'waveform'): void {
    if (canvas) this.scopes ??= new Scopes(this.device, canvas, this.format);
    if (this.scopes) this.scopes.kind = canvas ? kind : null;
  }
  setScopeKind(kind: ScopeKind | null): void {
    if (this.scopes) this.scopes.kind = kind;
  }

  static async create(canvas: OffscreenCanvas, forceCopy = false, alpha = false): Promise<Renderer> {
    if (!navigator.gpu) throw new Error('В этом браузере нет WebGPU');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('WebGPU есть, но видеокарта не найдена');
    const device = await adapter.requestDevice();
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) throw new Error('Не удалось создать контекст WebGPU в воркере');
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    return new Renderer(device, context, format, adapter, canvas.width, canvas.height, forceCopy, alpha);
  }

  /**
   * Готовит рендер к экспорту. Часть браузеров возвращает из WebGPU-канваса пустой VideoFrame
   * без всякой ошибки, и ролик выходит чёрным. Поэтому сначала проверяем на красном кадре.
   */
  async prepareCapture(readback = this.alpha): Promise<'canvas' | 'readback'> {
    const { device } = this;
    if (!readback && (await this.canvasWorks())) return 'canvas';
    const { width, height } = this;
    const stride = Math.ceil((width * 4) / 256) * 256;
    this.readback = {
      stride,
      texture: device.createTexture({
        size: [width, height],
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      }),
      buffer: device.createBuffer({
        size: stride * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
    };
    return 'readback';
  }

  private async canvasWorks(): Promise<boolean> {
    const { device, context } = this;
    const encoder = device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 1, g: 0, b: 0, a: 1 },
          },
        ],
      })
      .end();
    device.queue.submit([encoder.finish()]);
    try {
      const frame = new VideoFrame(context.canvas as OffscreenCanvas, { timestamp: 0 });
      const g = new OffscreenCanvas(8, 8).getContext('2d')!;
      g.drawImage(frame, 0, 0, 8, 8);
      frame.close();
      const [r, green, , a] = g.getImageData(4, 4, 1, 1).data;
      return r > 200 && green < 60 && a > 200;
    } catch {
      return false;
    }
  }

  /** Последний нарисованный кадр для кодировщика. Вызывать сразу после renderFrame. */
  async capture(timestamp: number, duration: number): Promise<VideoSample> {
    if (!this.readback) {
      return new VideoSample(this.context.canvas as OffscreenCanvas, { timestamp, duration });
    }
    const { width, height } = this.readback.texture;
    return new VideoSample(await this.pixels(), {
      format: this.format === 'bgra8unorm' ? (this.alpha ? 'BGRA' : 'BGRX') : this.alpha ? 'RGBA' : 'RGBX',
      codedWidth: width,
      codedHeight: height,
      layout: [{ offset: 0, stride: this.readback.stride }],
      timestamp,
      duration,
    });
  }

  /** Порядок каналов и длина строки в байтах для тех, кто читает pixels(). */
  get pixelLayout(): { bgra: boolean; stride: number } {
    return { bgra: this.format === 'bgra8unorm', stride: this.readback!.stride };
  }

  /** Сырые пиксели последнего кадра. Работает после prepareCapture(true). */
  async pixels(): Promise<Uint8Array<ArrayBuffer>> {
    const { texture, buffer, stride } = this.readback!;
    const encoder = this.device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: stride }, [texture.width, texture.height]);
    this.device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const out = new Uint8Array(buffer.getMappedRange().slice(0));
    buffer.unmap();
    return out;
  }

  // ---------- прошлые кадры для эха, шлейфа и размытия в движении ----------

  /** Каких прошлых кадров клипа не хватает для этого момента. */
  missing(layer: Layer, tick: Tick, fps: Rational): Tick[] {
    const back = historyOf(layer, tick);
    if (!back.length) return [];
    const have = this.past.get(layer.id);
    const key = spanKey(layer);
    return back.map((b) => tick - b * frameDuration(fps)).filter((t) => t >= shownFrom(layer) && !(have?.key === key && have.frames.has(t)));
  }
  /** Уменьшенная копия кадра в линейном свете. Живёт, пока её не удалят. */
  private small(id: string, sample: VideoSample, fix?: number[], width = HISTORY_WIDTH): { texture: GPUTexture; view: GPUTextureView } {
    const w = Math.min(width, sample.displayWidth);
    const h = Math.max(1, Math.round((w * sample.displayHeight) / sample.displayWidth));
    const texture = this.device.createTexture({ size: [w, h], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const view = texture.createView();
    const frame = sample.toVideoFrame();
    try {
      const encoder = this.device.createCommandEncoder();
      const data = new Float32Array(LAYER_FLOATS);
      setFix(data, fix);
      data.set([2, 0, 0, -2, -1, 1, sample.rotation / 90, 1, 0, 1, 1, 0, 0, 0, 0, 0, 0, w / h, 1 / frame.displayWidth, 1 / frame.displayHeight]);
      const buffer = this.device.createBuffer({ size: LAYER_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(buffer, 0, data);
      const [kind, image] = this.importFrame(id, frame);
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
      this.drawQuad(pass, kind, image, { buffer }, isPlain(data, w, h));
      pass.end();
      this.submit(encoder);
    } finally {
      frame.close();
    }
    return { texture, view };
  }
  keep(layer: Layer, tick: Tick, sample: VideoSample): void {
    const key = spanKey(layer);
    let p = this.past.get(layer.id);
    if (p?.key !== key) {
      this.forget(layer.id);
      this.past.set(layer.id, (p = { key, frames: new Map() }));
    }
    if (p.frames.has(tick)) return;
    p.frames.set(tick, this.small(`${layer.id}/past`, sample, this.fixes[sourceOfSpan(layer)], isFine(layer) ? FINE_WIDTH : HISTORY_WIDTH));
    if (p.frames.size > HISTORY_LIMIT) {
      // Выбрасываем самый далёкий от текущего: перемотать могли и назад.
      const far = [...p.frames.keys()].reduce((a, b) => (Math.abs(a - tick) >= Math.abs(b - tick) ? a : b));
      p.frames.get(far)!.texture.destroy();
      p.frames.delete(far);
    }
  }
  private forget(id: string): void {
    for (const f of this.past.get(id)?.frames.values() ?? []) f.texture.destroy();
    this.past.delete(id);
  }

  // ---------- кадр ----------

  /**
   * layers: только видимые в этот момент слои, снизу вверх.
   * Если пропорции файла и секвенции разные, fit оставляет поля, fill обрезает лишнее.
   */
  renderFrame(scene: FrameScene, layers: readonly Layer[], samples: ReadonlyMap<string, VideoSample>, tick: Tick, mode: 'fit' | 'fill' = 'fit', mixes: Mixes = NONE): void {
    for (const id of [...this.past.keys()]) if (!layers.some((l) => l.id === id)) this.forget(id);
    this.flow.forget(new Set(mixes.keys()));
    for (const l of layers) {
      const s = samples.get(l.id);
      if (s && historyOf(l, tick).length) this.keep(l, tick, s);
    }
    for (;;) {
      const frames: VideoFrame[] = [];
      this.uniforms.begin();
      try {
        const encoder = this.device.createCommandEncoder();
        this.compose(encoder, frames, scene, layers, samples, tick, mode, mixes);
        this.uniforms.flush();
        this.submit(encoder);
        break;
      } catch (e) {
        this.flow.forget();
        if (e instanceof Full) this.uniforms.grow();
        else if (this.path === 'external') this.path = 'texture'; // драйвер не отдаёт кадр без копии
        else throw e;
      } finally {
        for (const f of frames) f.close();
        this.pool.end();
        this.art.end();
      }
    }
    const t0 = performance.now();
    this.pending++;
    const done = () => {
      this.pending--;
      this.lastGpuMs = performance.now() - t0;
    };
    this.device.queue.onSubmittedWorkDone().then(done, done);
  }

  private compose(encoder: GPUCommandEncoder, frames: VideoFrame[], scene: FrameScene, layers: readonly Layer[], samples: ReadonlyMap<string, VideoSample>, tick: Tick, mode: 'fit' | 'fill', mixes: Mixes): void {
    const [W, H] = [this.width, this.height];
    const zoom = Math[mode === 'fit' ? 'min' : 'max'](W / scene.width, H / scene.height);
    // Доля кадра, которую занимает секвенция.
    const [kx, ky] = [(scene.width * zoom) / W, (scene.height * zoom) / H];
    const [w, h] = [Math.min(W, Math.round(W * kx)), Math.min(H, Math.round(H * ky))];
    /** Рисунок клипа в кадре. Клип крупнее кадра не должен вылезать на поля. */
    const place = (target: Tex, kind: SourceKind, image: GPUTextureView | GPUExternalTexture, p: Placement, o: LayerNumbers, load: boolean) => {
      const u = this.uniforms.take(LAYER_FLOATS);
      const [sx, sy] = [(2 / scene.width) * kx, (2 / scene.height) * ky];
      u.data.set([
        p.ax * sx, -p.ay * sy, p.bx * sx, -p.by * sy,
        (p.x - scene.width / 2) * sx, -(p.y - scene.height / 2) * sy, o.rotation, o.opacity, ...o.color, ...o.crop, o.feather, o.aspect, 1 / o.sourceWidth, 1 / o.sourceHeight,
      ]);
      setFix(u.data, o.fix);
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.view, loadOp: load ? 'load' : 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      pass.setScissorRect((W - w) >> 1, (H - h) >> 1, w, h);
      this.drawQuad(pass, kind, image, { buffer: this.uniforms.buffer, offset: u.offset, size: LAYER_FLOATS * 4 }, isPlain(u.data, target.width, target.height));
      pass.end();
    };

    const sheet = (a: number): Tex => {
      const made = this.pool.take(W, H);
      encoder.beginRenderPass({ colorAttachments: [{ view: made.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a } }] }).end();
      return made;
    };
    /** Кадр силуэта в обычную текстуру: из видео напрямую шейдер эффекта читать не умеет. */
    const silhouette = (layer: Layer): GPUTextureView | undefined => {
      const sample = samples.get(matteId(layer.id));
      if (!sample) return undefined;
      const frame = sample.toVideoFrame();
      frames.push(frame);
      const [mw, mh] = [sample.displayWidth, sample.displayHeight];
      const pic = this.pool.take(mw, mh);
      const u = this.uniforms.take(LAYER_FLOATS);
      u.data.set([2, 0, 0, -2, -1, 1, sample.rotation / 90, 1, 0, 1, 1, 0, 0, 0, 0, 0, 0, mw / mh, 1 / frame.displayWidth, 1 / frame.displayHeight]);
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: pic.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      this.drawQuad(pass, ...this.importFrame(matteId(layer.id), frame), { buffer: this.uniforms.buffer, offset: u.offset, size: LAYER_FLOATS * 4 }, isPlain(u.data, mw, mh));
      pass.end();
      return pic.view;
    };
    // Дорожки, которые сейчас служат формой другим, сами в кадр не попадают.
    const pictures = layers.filter((l) => !l.helper);
    const shapes = new Set(pictures.flatMap((l) => l.look?.matte?.lane ?? []));
    const forms = new Map<number, Tex>();
    /** Собирает слои поверх from. depth: форма может сама иметь форму, но по кругу не ходим. */
    const stack = (layers: readonly Layer[], from: Tex, depth = 0): Tex => {
      let comp = from;
      const shaped = (pic: Tex, by: NonNullable<Look['matte']>): Tex => {
        let form = forms.get(by.lane);
        if (!form) {
          form = depth > 3 ? sheet(0) : stack(pictures.filter((l) => l.lane === by.lane), sheet(0), depth + 1);
          forms.set(by.lane, form);
        }
        return this.swap(pic, this.effects.matted(pic, form, by.by, by.inverted, encoder));
      };

      // Переход собирает обе свои картинки и только потом ложится в кадр. Кого не видно, того считаем прозрачным.
      const joints = new Map<string, { c: Crossing; left: number; in: Tex | null; out: Tex | null }>();
      for (const l of layers) {
        const x = isAdjustment(l) ? null : crossingAt(l, tick);
        if (!x) continue;
        const j = joints.get(x.c.id);
        if (j) j.left++;
        else joints.set(x.c.id, { c: x.c, left: 1, in: null, out: null });
      }
      const join = (x: { c: Crossing; role: 'in' | 'out' }, pic: Tex | null) => {
        const j = joints.get(x.c.id)!;
        j[x.role] = pic;
        if (--j.left) return;
        const p = Math.min(1, Math.max(0, (tick - x.c.start + frameDuration(scene.fps) / 2) / x.c.duration));
        const out = this.effects.transition(encoder, x.c, { p, seconds: ticksToSeconds(tick - x.c.start), width: W, height: H, map: (x.c.map && this.maps.get(x.c.map)?.view) || null }, j.out, j.in);
        for (const used of [j.in, j.out]) if (used) this.pool.give(used);
        comp = this.blend(encoder, comp, out, 'normal', 1);
      };

      /** Сколько места уже заняли субтитры у каждого края: вторая дорожка встаёт рядом, а не поверх. */
      const docked = { top: 0, center: 0, bottom: 0 };
      for (const layer of layers) {
        const t = tick - layer.start;
        const crossed = crossingAt(layer, tick);
        const cross = crossed && !isAdjustment(layer) ? crossed : null;
        const look = layer.look;
        let opacity = look ? valueAt(look.opacity, t) : layer.opacity;
        if (opacity <= 0) { if (cross) join(cross, null); continue; }
        // У слоя коррекции своей картинки нет: переход плавно включает и выключает его действие.
        if (crossed && !cross) { const p = (tick - crossed.c.start + frameDuration(scene.fps) / 2) / crossed.c.duration; opacity *= crossed.role === 'in' ? p : 1 - p; }
        const live = look?.effects.filter((e) => effectDef(e.type) && amountAt(e, t) > 0) ?? [];
        const owned = new Set(look?.effects.flatMap((e) => e.maskIds));
        const cut = look?.masks.filter((m) => !owned.has(m.id)) ?? [];
        const matte = look?.matte;
        if (matte && !isAdjustment(layer)) {
          // Клип рисуем отдельно, режем по форме и только потом кладём в кадр.
          const { matte: _by, ...own } = look!;
          const { cross: _joint, ...alone } = layer;
          const pic = shaped(stack([{ ...alone, look: { ...own, blend: 'normal', opacity: { value: cross ? opacity : 1 } } }], sheet(0), depth), matte);
          if (cross) join(cross, pic);
          else comp = this.blend(encoder, comp, pic, look!.blend, opacity);
          continue;
        }
        const base = { encoder, t, seconds: ticksToSeconds(t), frame: tickToFrame(t, scene.fps), masks: look?.masks ?? [], tick, fps: scene.fps, source: ticksToSeconds(sourceTickAt(layer, tick) ?? 0), lines: 0 };

        if (isAdjustment(layer)) {
          if (!live.length) continue;
          // Слой коррекции: копия того, что ниже, проходит эффекты и ложится сверху.
          const c: EffectContext = { ...base, history: () => null, inverse: this.boxInverse(W, H, w, h), clipAspect: w / h };
          let pic = this.pool.take(W, H);
          encoder.copyTextureToTexture({ texture: comp.texture }, { texture: pic.texture }, [W, H]);
          for (const e of live) pic = this.effects.apply(e, pic, c);
          if (cut.length) pic = this.swap(pic, this.effects.masked(pic, pic, cut, 1, true, c));
          if (matte) pic = shaped(pic, matte);
          comp = this.blend(encoder, comp, pic, look!.blend, opacity);
          continue;
        }

        if (layer.art) {
          this.drawArt(encoder, layer, { t, tick, opacity, scene, zoom, W, H, w, h, live, cut, base, docked, comp, cross: !!cross }, (next) => { comp = next; }, (pic) => { if (cross) join(cross, pic); });
          continue;
        }

        const sample = samples.get(layer.id);
        if (!sample) { if (cross) join(cross, null); continue; }
        const frame = sample.toVideoFrame();
        frames.push(frame);
        const [kind, image] = this.importFrame(layer.id, frame);
        const [sw, sh] = [sample.displayWidth, sample.displayHeight];
        const g = geometry(layer, t, scene, sw, sh);
        const source: LayerNumbers = {
          rotation: sample.rotation / 90, opacity: 1, color: [layer.color.exposure, layer.color.contrast, layer.color.saturation, layer.color.temperature],
          crop: g.crop, feather: g.feather, aspect: g.width / g.height, sourceWidth: frame.displayWidth, sourceHeight: frame.displayHeight, fix: this.fixes[sourceOfSpan(layer)],
        };
        const mix = mixes.get(layer.id);
        const blend = look?.blend ?? 'normal';

        // Простой клип рисуется сразу в кадр, без лишних текстур.
        if (!live.length && !cut.length && blend === 'normal' && !cross && !mix && !layer.steady) {
          place(comp, kind, image, g.place, { ...source, opacity }, true);
          continue;
        }

        // Клип в своих координатах: кадр, эффекты, маски.
        const px = zoom * 2 ** Math.min(2, Math.max(-1, Math.ceil(Math.log2(Math.max(g.scale, 0.001)) - 0.01)));
        // Строки файла должны лечь точка в точку, иначе чересстрочный кадр уже не разобрать.
      const k = live.some((e) => e.type === 'deinterlace') ? sw / g.width : Math.min(px, Math.max(zoom, sw / g.width), 4096 / g.width, 4096 / g.height);
        const [cw, ch] = [Math.max(1, Math.round(g.width * k)), Math.max(1, Math.round(g.height * k))];
        let pic = this.pool.take(cw, ch);
        const shot = (to: Tex, from: [SourceKind, GPUTextureView | GPUExternalTexture], share: number, load: boolean) => {
          const u = this.uniforms.take(LAYER_FLOATS);
          setFix(u.data, source.fix);
          u.data.set([2, 0, 0, -2, -1, 1, source.rotation, share, ...source.color, ...source.crop, source.feather, source.aspect, 1 / source.sourceWidth, 1 / source.sourceHeight]);
          const pass = encoder.beginRenderPass({ colorAttachments: [{ view: to.view, loadOp: load ? 'load' : 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
          this.drawQuad(pass, ...from, { buffer: this.uniforms.buffer, offset: u.offset, size: LAYER_FLOATS * 4 }, isPlain(u.data, cw, ch));
          pass.end();
        };
        shot(pic, [kind, image], 1, false);
        if (mix && mix.weight > 0.004) {
          const next = mix.sample.toVideoFrame();
          frames.push(next);
          const other = this.importFrame(`${layer.id}/next`, next);
          if (mix.flow) {
            const b = this.pool.take(cw, ch);
            shot(b, other, 1, false);
            pic = this.swap(pic, this.flow.between(encoder, layer.id, [sample.timestamp, mix.sample.timestamp, cw, ch].join(), pic, b, mix.weight));
            this.pool.give(b);
          } else shot(pic, other, mix.weight, true);
        }
        const past = this.past.get(layer.id);
        const clip: EffectContext = { ...base, history: (b) => past?.frames.get(tick - b * frameDuration(scene.fps))?.view ?? null, inverse: EffectRunner.identity, clipAspect: g.width / g.height, lines: source.rotation % 2 ? frame.displayWidth : frame.displayHeight, matte: live.some((e) => e.type === 'removeBackground') ? silhouette(layer) : undefined };
        const inFrame = (e: Effect) => effectDef(e.type)!.space === 'frame';
        for (const e of live) if (!inFrame(e)) pic = this.effects.apply(e, pic, clip);
        if (cut.length) pic = this.swap(pic, this.effects.masked(pic, pic, cut, 1, true, clip));

        if (layer.steady) {
          // После масок: они нарисованы на исходном кадре и должны поехать вместе с ним.
          const seconds = ticksToSeconds(sourceTickAt(layer, tick) ?? 0);
          const { vx, vy } = steadyAt(layer.steady, seconds, !!mix?.flow);
          const { rolling, aspect } = layer.steady;
          pic = this.swap(pic, this.effects.steady(pic, invert(steadyPlane(layer.steady, seconds, !!mix?.flow)), [(vx / aspect) * rolling, vy * rolling], encoder));
        }
        const after = live.filter(inFrame);
        const wrap = Math.max(0, ...live.filter((e) => e.type === 'chromaKey').map((e) => (paramAt(e, 'wrap', t) as number) * 0.01 * amountAt(e, t)));
        const done: LayerNumbers = { ...source, rotation: 0, color: [0, 1, 1, 0], crop: [0, 0, 0, 0], sourceWidth: cw, sourceHeight: ch, opacity: 1 };
        if (!after.length && !wrap && blend === 'normal' && !cross) {
          place(comp, 'linear', pic.view, g.place, { ...done, opacity }, true);
          continue;
        }
        let full = this.pool.take(W, H);
        place(full, 'linear', pic.view, g.place, done, false);
        this.pool.give(pic);
        const c: EffectContext = { ...clip, inverse: inverseOf(g.place, scene, W, H, zoom) };
        for (const e of after) full = this.effects.apply(e, full, c);
        if (wrap) full = this.swap(full, this.effects.wrap(full, comp, wrap, encoder));
        if (cross) {
          if (opacity < 1) { const thin = this.pool.take(W, H); encoder.beginRenderPass({ colorAttachments: [{ view: thin.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] }).end(); full = this.blend(encoder, thin, full, 'normal', opacity); }
          join(cross, full);
          continue;
        }
        comp = this.blend(encoder, comp, full, blend, opacity);
      }
      return comp;
    };
    const comp = stack(pictures.filter((l) => !l.veiled && !shapes.has(l.lane ?? -1)), sheet(this.alpha ? 0 : 1));

    const output = encoder.beginRenderPass({
      colorAttachments: [{ view: (this.readback?.texture ?? this.context.getCurrentTexture()).createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    output.setPipeline(this.outputPipeline);
    output.setBindGroup(0, this.device.createBindGroup({ layout: this.outputPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: comp.view }] }));
    output.draw(3);
    output.end();
    this.scopes?.draw(encoder, comp, this.sampler);
  }

  /** Титр или фигура. Сами себе источник, дальше всё как у обычного клипа: эффекты, маски, наложение. */
  private drawArt(
    encoder: GPUCommandEncoder, layer: Layer,
    o: { t: Tick; tick: Tick; opacity: number; scene: FrameScene; zoom: number; W: number; H: number; w: number; h: number; live: Effect[]; cut: Mask[]; base: Omit<EffectContext, 'history' | 'inverse' | 'clipAspect'>; docked: Record<'top' | 'center' | 'bottom', number>; comp: Tex; cross: boolean },
    setComp: (next: Tex) => void, joined: (pic: Tex | null) => void,
  ): void {
    const { t, scene, zoom, W, H, live, cut } = o;
    const unit = scene.height / 100;
    const look = layer.look!;
    const { graphic, dock } = layer.art!;
    const planned = this.art.plan(layer, unit)?.plan;
    if (!planned) return joined(null);
    const lift = { x: 0, y: 0 };
    if (dock) {
      const pad = graphic.plate ? graphic.plate.padY * unit : 0;
      const half = planned.box.height / 2 + pad;
      const taken = o.docked[dock.side];
      if (dock.side !== 'center') lift.y = (dock.side === 'bottom' ? 1 : -1) * (scene.height / 2 - dock.margin * unit - half - taken);
      else lift.y = taken;
      o.docked[dock.side] += 2 * half + unit;
    }
    const { width: cw, height: ch } = artSize(planned.box, scene);
    const g = geometry({ ...layer, look: { ...look, motion: { ...look.motion, fit: 'stretch' } } }, t, scene, cw, ch, { width: cw, height: ch });
    const step = 2 ** Math.min(3, Math.max(-1, Math.ceil(Math.log2(Math.max(g.scale, 0.001)) - 0.01)));
    /** Из точек кадра от середины блока в clip space кадра. */
    const [sx, sy] = [(2 * zoom) / W, (2 * zoom) / H];
    const p = g.place;
    const [ux, uy, vx, vy] = [p.ax / cw, p.ay / cw, p.bx / ch, p.by / ch];
    const center = [p.x + p.ax / 2 + p.bx / 2 + ux * lift.x + vx * lift.y - scene.width / 2, p.y + p.ay / 2 + p.by / 2 + uy * lift.x + vy * lift.y - scene.height / 2] as const;
    const direct: Matrix = [ux * sx, -uy * sy, vx * sx, -vy * sy, center[0] * sx, -center[1] * sy];
    const cropped = g.crop.some((v) => v > 0);
    const clear = { r: 0, g: 0, b: 0, a: 0 };

    if (!live.length && !cut.length && look.blend === 'normal' && !o.cross && !graphic.knockout && !cropped && (o.opacity >= 1 || planned.parts.length < 2 && !graphic.plate && !graphic.decor.length)) {
      // Обычный титр: буквы ложатся прямо в кадр, в полной чёткости.
      const frac = (v: number) => v - Math.floor(v);
      const m = look.motion;
      // Титр едет: место на долях точки меняется каждый кадр, и лист каждый раз не перерисовываем.
      const still = !m.x.keys?.length && !m.y.keys?.length && Math.abs(uy) < 1e-9 && Math.abs(vx) < 1e-9 && Math.abs(ux * zoom - zoom * step) < 1e-6;
      const phase = still ? { x: frac(center[0] * zoom + W / 2), y: frac(center[1] * zoom + H / 2) } : { x: 0, y: 0 };
      const k = this.art.prepare(layer, unit, zoom * step, { x: Math.round(phase.x * 8) / 8, y: Math.round(phase.y * 8) / 8 });
      if (!k) return;
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: o.comp.view, loadOp: 'load', storeOp: 'store' }] });
      pass.setScissorRect((W - o.w) >> 1, (H - o.h) >> 1, o.w, o.h);
      this.art.draw(pass, k, layer, t, direct, o.opacity);
      pass.end();
      return;
    }

    const k = Math.min(zoom * step, 4096 / cw, 4096 / ch);
    const [pw, ph] = [Math.max(1, Math.round(cw * k)), Math.max(1, Math.round(ch * k))];
    const inside: Matrix = [2 / cw, 0, 0, -2 / ch, (2 * lift.x) / cw, (-2 * lift.y) / ch];
    const paint = (at: Tick): Tex | null => {
      const kept = this.art.prepare(layer, unit, k, { x: 0, y: 0 });
      if (!kept) return null;
      const pic = this.pool.take(pw, ph);
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: pic.view, loadOp: 'clear', storeOp: 'store', clearValue: clear }] });
      this.art.draw(pass, kept, layer, at, inside, 1);
      pass.end();
      return pic;
    };
    let pic = paint(t);
    if (!pic) return joined(null);
    const clip: EffectContext = {
      ...o.base, inverse: EffectRunner.identity, clipAspect: cw / ch,
      // Эху и шлейфу прошлые кадры титра рисуем тут же.
      history: (b) => { const at = t - b * frameDuration(scene.fps); return at < 0 ? null : (paint(at)?.view ?? null); },
    };
    const inFrame = (e: Effect) => effectDef(e.type)!.space === 'frame';
    for (const e of live) if (!inFrame(e)) pic = this.effects.apply(e, pic, clip);
    if (cut.length) pic = this.swap(pic, this.effects.masked(pic, pic, cut, 1, true, clip));

    let full = this.pool.take(W, H);
    {
      const u = this.uniforms.take(LAYER_FLOATS);
      u.data.set([p.ax * sx, -p.ay * sy, p.bx * sx, -p.by * sy, (p.x - scene.width / 2) * sx, -(p.y - scene.height / 2) * sy, 0, 1, 0, 1, 1, 0, ...g.crop, g.feather, cw / ch, 1 / pw, 1 / ph]);
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: full.view, loadOp: 'clear', storeOp: 'store', clearValue: clear }] });
      pass.setScissorRect((W - o.w) >> 1, (H - o.h) >> 1, o.w, o.h);
      this.drawQuad(pass, 'linear', pic.view, { buffer: this.uniforms.buffer, offset: u.offset, size: LAYER_FLOATS * 4 }, isPlain(u.data, W, H));
      pass.end();
      this.pool.give(pic);
    }
    const c: EffectContext = { ...clip, inverse: inverseOf(p, scene, W, H, zoom) };
    for (const e of live) if (inFrame(e)) full = this.effects.apply(e, full, c);
    if (o.cross) {
      if (o.opacity < 1) { const thin = this.pool.take(W, H); encoder.beginRenderPass({ colorAttachments: [{ view: thin.view, loadOp: 'clear', storeOp: 'store', clearValue: clear }] }).end(); full = this.blend(encoder, thin, full, 'normal', o.opacity); }
      return joined(full);
    }
    setComp(this.blend(encoder, o.comp, full, graphic.knockout ? KNOCKOUT : look.blend, o.opacity));
  }

  private swap(old: Tex, next: Tex): Tex {
    this.pool.give(old);
    return next;
  }
  private blend(encoder: GPUCommandEncoder, comp: Tex, pic: Tex, mode: Parameters<typeof blendIndex>[0] | typeof KNOCKOUT, opacity: number): Tex {
    const u = this.uniforms.take(4);
    u.data.set([mode === KNOCKOUT ? KNOCKOUT : blendIndex(mode as Parameters<typeof blendIndex>[0]), opacity, 1, 0]);
    const out = this.pool.take(comp.width, comp.height);
    this.effects.draw(encoder, this.effects.pipeline('blend', () => blendShader), out, u, pic.view, comp.view);
    this.pool.give(pic);
    return this.swap(comp, out);
  }
  /** Координаты секвенции внутри кадра с полями. */
  private boxInverse(W: number, H: number, w: number, h: number): number[] {
    return [W / w, 0, (1 - W / w) / 2, 0, H / h, (1 - H / h) / 2];
  }

  private drawQuad(pass: GPURenderPassEncoder, kind: SourceKind, image: GPUTextureView | GPUExternalTexture, uniform: GPUBufferBinding, plain: boolean): void {
    const pipeline = this.layerPipeline(kind, plain);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: uniform }, { binding: 1, resource: this.sampler }, { binding: 2, resource: image }],
    }));
    pass.draw(4);
  }
  private importFrame(id: string, frame: VideoFrame): [SourceKind, GPUTextureView | GPUExternalTexture] {
    if (this.path === 'external' && frame.format && !/^(NV12|P010)/.test(frame.format)) this.fragile = true;
    return this.path === 'external' ? ['external', this.device.importExternalTexture({ source: frame })] : ['texture', this.copyFrame(id, frame)];
  }

  finish(): Promise<unknown> {
    return this.device.queue.onSubmittedWorkDone();
  }

  destroy(): void {
    for (const t of this.copies.values()) t.destroy();
    this.copies.clear();
    for (const id of [...this.past.keys()]) this.forget(id);
    for (const m of this.maps.values()) m.texture.destroy();
    this.readback?.texture.destroy();
    this.readback?.buffer.destroy();
    this.flow.destroy();
    this.effects.destroy();
    this.art.destroy();
    this.pool.destroy();
    this.uniforms.destroy();
    this.device.destroy();
  }

  private copyFrame(id: string, frame: VideoFrame): GPUTextureView {
    const width = frame.displayWidth;
    const height = frame.displayHeight;
    let tex = this.copies.get(id);
    if (!tex || tex.width !== width || tex.height !== height) {
      tex?.destroy();
      tex = this.device.createTexture({
        size: [width, height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.copies.set(id, tex);
    }
    try {
      this.device.queue.copyExternalImageToTexture({ source: frame }, { texture: tex, premultipliedAlpha: true }, [width, height]);
    } catch {
      // Последний путь, медленный, зато работает без видеокарты: через обычный канвас.
      if (this.scratch?.canvas.width !== width || this.scratch.canvas.height !== height) {
        this.scratch = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
      }
      this.scratch.clearRect(0, 0, width, height);
      this.scratch.drawImage(frame, 0, 0, width, height);
      const { data } = this.scratch.getImageData(0, 0, width, height);
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3]!;
        if (a < 255) for (let k = 0; k < 3; k++) data[i + k] = (data[i + k]! * a) / 255;
      }
      this.device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: width * 4 }, [width, height]);
    }
    return tex.createView();
  }
}

type LayerNumbers = { rotation: number; opacity: number; color: number[]; crop: number[]; feather: number; aspect: number; sourceWidth: number; sourceHeight: number; fix?: number[] | undefined };

const needsOf = (l: Layer): Needs[] => [
  { effects: l.look?.effects.map((e) => e.type) ?? [], blend: true, flow: l.smooth === 'flow' },
  ...[l.cross?.in, l.cross?.out].flatMap((c) => (c ? [{ transition: c.type }] : [])),
];

/** Сколько кадров назад смотрят эффекты клипа в этот момент. */
export function historyOf(layer: Layer, tick: Tick): number[] {
  const t = tick - layer.start;
  const all = layer.look?.effects.flatMap((e) => (amountAt(e, t) > 0 ? (effectDef(e.type)?.history?.((n) => paramAt(e, n, t) as number) ?? []) : [])) ?? [];
  return all.length ? [...new Set(all)] : all;
}
const isFine = (l: Layer) => l.look?.effects.some((e) => effectDef(e.type)?.fine) ?? false;
const spanKey = (l: Layer) => [isFine(l), sourceOfSpan(l), l.start, l.sourceIn, l.speed, l.curve ? JSON.stringify(l.curve) : '', l.reverse, l.reverse ? l.duration : 0].join();

/** Размер клипа и его место в кадре, всё в точках секвенции (CL-01, CL-02). */
export function geometry(layer: Layer, t: Tick, scene: { width: number; height: number }, sw: number, sh: number, exact?: { width: number; height: number }) {
  const m = layer.look?.motion;
  const [fx, fy] = [scene.width / sw, scene.height / sh];
  const fit = m?.fit ?? 'fit';
  const width = exact ? exact.width : fit === 'stretch' ? scene.width : sw * Math[fit === 'fill' ? 'max' : 'min'](fx, fy);
  const height = exact ? exact.height : fit === 'stretch' ? scene.height : sh * Math[fit === 'fill' ? 'max' : 'min'](fx, fy);
  if (!m) {
    const place = { ax: width * layer.scale, ay: 0, bx: 0, by: height * layer.scale, x: layer.x * scene.width - (width * layer.scale) / 2, y: layer.y * scene.height - (height * layer.scale) / 2 };
    return { width, height, scale: layer.scale, crop: [0, 0, 0, 0], feather: 0, place };
  }
  const v = (a: { value: number }) => valueAt(a, t);
  const [sx, sy, r] = [v(m.scaleX), v(m.scaleY), (v(m.rotation) * Math.PI) / 180];
  const [cos, sin] = [Math.cos(r), Math.sin(r)];
  const place: Placement = { ax: width * sx * cos, ay: width * sx * sin, bx: -height * sy * sin, by: height * sy * cos, x: 0, y: 0 };
  const [px, py] = [v(m.anchorX), v(m.anchorY)];
  place.x = v(m.x) * scene.width - place.ax * px - place.bx * py;
  place.y = v(m.y) * scene.height - place.ay * px - place.by * py;
  return { width, height, scale: Math.max(Math.abs(sx), Math.abs(sy)), crop: [m.crop.left, m.crop.top, m.crop.right, m.crop.bottom].map(v), feather: v(m.crop.feather), place };
}

/** Из координат выходного кадра (0..1) в координаты клипа (0..1). */
function inverseOf(p: Placement, scene: { width: number; height: number }, W: number, H: number, zoom: number): number[] {
  const det = p.ax * p.by - p.bx * p.ay || 1e-9;
  const [a, b, c, d] = [p.by / det, -p.bx / det, -p.ay / det, p.ax / det];
  const [ux, uy] = [W / zoom, H / zoom];
  const [ox, oy] = [(scene.width - ux) / 2 - p.x, (scene.height - uy) / 2 - p.y];
  return [a * ux, b * uy, a * ox + b * oy, c * ux, d * uy, c * ox + d * oy];
}
