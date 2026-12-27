import type { VideoSample } from 'mediabunny';
import { frameDuration, ticksToSeconds, type Rational, type Tick, frameToTick } from '@editor/schema';
import type { Luts, SourceSpec } from './protocol';
import { Renderer, type Mix } from './renderer';
import { hasSource, LayerIndex, shownTo, smoothAt, sourceOfSpan, sourceTickAt, type Layer, type Scene } from './scene';
import { bookFor, missingFonts, type FontBytes } from './text';
import { frameLedger, openSource, release, type FrameSource } from './source';

/** Причина, у которой в интерфейсе есть свой текст. */
export class ExportFailure extends Error {
  constructor(readonly code: 'MEDIA_MISSING' | 'MEDIA_UNREADABLE' | 'ENCODER_MISSING' | 'NO_GPU' | 'NO_SPACE' | 'VERIFY_FAILED' | 'FONT_MISSING', detail = '') {
    super(detail || code);
    this.name = 'ExportFailure';
  }
}

export type FramePlan = {
  scene: Scene;
  sources: Record<string, SourceSpec>;
  from: Tick;
  /** Сколько кадров в ролике. */
  count: number;
  width: number;
  height: number;
  fps: Rational;
  fit: 'fit' | 'fill';
  alpha: boolean;
  forceCopy: boolean;
  /** Разрешить прокси там, где оригинал не читается. */
  allowProxy: boolean;
  /** Всегда читать пиксели из памяти GPU. */
  readback?: boolean;
  luts?: Luts;
  fonts?: FontBytes;
};

type Frames = AsyncGenerator<VideoSample | null>;

/**
 * Кадры ролика по порядку. Один и тот же код в экспорте браузера и сервера.
 * Файлы открываются, когда до них доходит очередь, и закрываются, когда больше не нужны.
 */
export class FramePipeline {
  capture: 'canvas' | 'readback' = 'readback';
  private failure: string | null = null;
  private readonly index: LayerIndex;
  private readonly open = new Map<string, Promise<FrameSource>>();
  private readonly running = new Map<string, Frames>();
  private readonly lastUse = new Map<string, Tick>();

  private constructor(private readonly plan: FramePlan, readonly renderer: Renderer) {
    renderer.onError = (m) => (this.failure ??= m);
    this.index = new LayerIndex(plan.scene);
    for (const l of plan.scene.layers.filter(hasSource)) {
      const id = sourceOfSpan(l);
      this.lastUse.set(id, Math.max(this.lastUse.get(id) ?? 0, shownTo(l)));
    }
  }

  static async create(plan: FramePlan): Promise<FramePipeline> {
    const canvas = new OffscreenCanvas(plan.width, plan.height);
    const renderer = await Renderer.create(canvas, plan.forceCopy, plan.alpha).catch((e: unknown) => {
      throw new ExportFailure('NO_GPU', e instanceof Error ? e.message : String(e));
    });
    for (const [id, lut] of Object.entries(plan.luts ?? {})) renderer.setLut(id, lut);
    renderer.setColors(plan.sources);
    // Свой шрифт могли удалить, и на экране уже стоит запасной. А витрина обязана быть вся.
    const lost = missingFonts(plan.scene, plan.fonts).filter((k) => k.startsWith('g:'));
    if (lost.length) { renderer.destroy(); throw new ExportFailure('FONT_MISSING', lost.join(', ')); }
    const book = await bookFor(plan.scene, plan.fonts);
    if (book) renderer.setFonts(book);
    const p = new FramePipeline(plan, renderer);
    p.capture = await renderer.prepareCapture(plan.alpha || !!plan.readback);
    return p;
  }

  tickOf(i: number): Tick {
    return this.plan.from + frameToTick(i, this.plan.fps);
  }

  /** Что было на экране в кадре i. Идёт в журнал, если на нём всё упало. */
  report(i: number) {
    const tick = this.tickOf(i);
    return {
      frame: i, seconds: Math.round((tick / 240_000) * 1000) / 1000, adapter: this.renderer.adapter, path: this.renderer.path, capture: this.capture, openFiles: this.open.size, openFrames: frameLedger.open,
      layers: this.index.at(tick).map((l) => ({ name: l.name, lane: l.lane, ...(l.art ? { title: true } : {}), ...(l.smooth ? { smooth: true } : {}), ...(l.steady ? { steady: true } : {}), ...(l.cross ? { transition: [l.cross.in?.type, l.cross.out?.type].filter(Boolean) } : {}), effects: l.look?.effects.map((e) => e.type) ?? [], masks: l.look?.masks.length ?? 0 })),
    };
  }

  /** Рисует кадр i. Номера идут подряд. */
  async render(i: number): Promise<void> {
    if (this.failure !== null) throw new Error(this.failure);
    const { plan } = this;
    const tick = this.tickOf(i);
    const active = this.index.at(tick);
    const seen = new Set(active.flatMap((l) => [l.id, `${l.id}~`]));
    for (const [id, frames] of this.running) {
      if (seen.has(id)) continue;
      this.running.delete(id);
      await frames.return(undefined).catch(() => {});
    }
    for (const [id, source] of this.open) {
      if ((this.lastUse.get(id) ?? 0) > tick) continue;
      this.open.delete(id);
      (await source).dispose();
    }

    const samples = new Map<string, VideoSample>();
    const mixes = new Map<string, Mix>();
    try {
      await this.background(active, tick);
      await Promise.all(active.filter(hasSource).map(async (l) => {
        let frames = this.running.get(l.id);
        if (!frames) this.running.set(l.id, (frames = await this.start(l, i, false)));
        const r = await frames.next();
        if (!r.done && r.value) samples.set(l.id, r.value);
        if (!l.smooth) return;
        let nexts = this.running.get(`${l.id}~`);
        if (!nexts) this.running.set(`${l.id}~`, (nexts = await this.start(l, i, true)));
        const next = (await nexts.next()).value;
        if (!next) return;
        const source = await this.sourceOf(sourceOfSpan(l), l.name);
        const how = smoothAt(l, tick, frameDuration(plan.scene.fps), source.step);
        const first = samples.get(l.id);
        if (how && first) mixes.set(l.id, { sample: next, flow: how.flow, weight: how.weight ?? source.phase(first, ticksToSeconds(sourceTickAt(l, tick)!)) });
        else release(next);
      }));
      this.renderer.renderFrame(plan.scene, active, samples, tick, plan.fit, mixes);
      if (!(await this.renderer.settled())) {
        await this.background(active, tick);
        this.renderer.renderFrame(plan.scene, active, samples, tick, plan.fit, mixes);
      }
    } finally {
      for (const m of mixes.values()) release(m.sample);
      for (const s of samples.values()) release(s);
    }
    if (i % 30 === 0) await this.renderer.finish();
  }

  /** Карты шторок и прошлые кадры для эха. Обычно всё уже нарисовано, нет их только в начале клипа или куска. */
  private async background(active: readonly Layer[], tick: Tick): Promise<void> {
    const { scene } = this.plan;
    for (const id of this.renderer.missingMaps(active, tick)) {
      const s = await (await this.sourceOf(id)).frameAt(0);
      if (s) this.renderer.setMap(id, s);
      release(s);
    }
    await Promise.all(active.filter(hasSource).map(async (l) => {
      const past = this.renderer.missing(l, tick, scene.fps);
      if (!past.length) return;
      const source = await this.sourceOf(sourceOfSpan(l), l.name);
      for (const t of past) {
        const s = await source.frameAt(ticksToSeconds(sourceTickAt(l, t)!));
        if (s) this.renderer.keep(l, t, s);
        release(s);
      }
    }));
  }

  /** second: поток вторых кадров для смешивания. */
  private async start(l: Layer, first: number, second: boolean): Promise<Frames> {
    const source = await this.sourceOf(sourceOfSpan(l), l.name);
    const times: number[] = [];
    for (let i = first; i < this.plan.count; i++) {
      const t = sourceTickAt(l, this.tickOf(i));
      if (t === null) break;
      times.push(Math.max(0, (second && smoothAt(l, this.tickOf(i), frameDuration(this.plan.scene.fps), source.step)?.seconds) || ticksToSeconds(t)));
    }
    return l.reverse ? backwards(source, times) : source.framesAt(times);
  }

  private sourceOf(id: string, name = ''): Promise<FrameSource> {
    let s = this.open.get(id);
    if (!s) this.open.set(id, (s = this.openFile(id, name)));
    return s;
  }

  private async openFile(id: string, name: string): Promise<FrameSource> {
    const spec = this.plan.sources[id];
    if (!spec || !(spec.original ?? (this.plan.allowProxy ? spec.proxy : null))) throw new ExportFailure('MEDIA_MISSING', name || id);
    const tries = [spec.original, this.plan.allowProxy ? spec.proxy : null].filter((x) => x !== null);
    let last: unknown;
    for (const at of tries) {
      try {
        return await openSource(at, !!spec.image);
      } catch (e) {
        last = e;
      }
    }
    throw new ExportFailure('MEDIA_UNREADABLE', `${name || id}: ${last instanceof Error ? last.message : String(last)}`);
  }

  check(): void {
    if (this.failure !== null) throw new Error(this.failure);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.running.values()].map((it) => it.return(undefined).catch(() => {})));
    for (const s of this.open.values()) await s.then((x) => x.dispose(), () => {});
    this.running.clear();
    this.open.clear();
    this.renderer.destroy();
  }
}

/** Декодер умеет только вперёд. Читаем короткими пачками по порядку и отдаём их задом наперёд. */
async function* backwards(source: FrameSource, times: number[]): Frames {
  const BATCH = 8;
  for (let at = 0; at < times.length; at += BATCH) {
    const batch: (VideoSample | null)[] = [];
    try {
      for await (const s of source.framesAt(times.slice(at, at + BATCH).reverse())) batch.push(s);
      while (batch.length) yield batch.pop()!;
    } finally {
      batch.forEach(release);
    }
  }
}
