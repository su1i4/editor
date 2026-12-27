import { AudioMixer } from './audio';
import { wallNow, type PreviewEvent, type PreviewRequest, type PreviewStats, type SourceSpec } from './protocol';
import type { AdapterSummary } from './renderer';
import type { Scene } from './scene';
import type { Lut, Tick } from '@editor/schema';
import type { ScopeKind } from './scopes';
import type { ViewMode } from './shaders';

type Reply = Extract<PreviewEvent, { type: 'reply' }>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Awaitable = DistributiveOmit<Extract<PreviewRequest, { reqId: number }>, 'reqId'>;

export type MediaFile = { id: string; original: File; proxy: File | null };

/** Связывает воркер картинки и звук. React сюда не заходит на каждом кадре. */
export class Player {
  readonly mixer = new AudioMixer();
  onStats?: (s: PreviewStats) => void;
  onPlaying?: (v: boolean) => void;
  onFatal?: (message: string) => void;
  /** Доиграл до конца или до limit сам, без нажатия паузы. */
  onEnded?: () => void;

  playing = false;
  tick: Tick = 0;
  info: { adapter: AdapterSummary; path: 'external' | 'texture' } | null = null;
  lastStats: PreviewStats | null = null;
  readonly initialized: Promise<void>;

  private worker = new Worker(new URL('./preview.worker.ts', import.meta.url), { type: 'module' });
  private replies = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private clockTimer: ReturnType<typeof setInterval> | undefined;
  private firstFrame: ((at: number) => void) | null = null;
  private playToken = 0;
  private scene: Scene | null = null;
  private rate = 1;
  /** Не играть дальше этой точки: конец отрезка или секвенции. */
  private limit: Tick = 0;

  constructor(canvas: HTMLCanvasElement, readonly forceCopy: boolean) {
    let ready!: () => void;
    this.initialized = new Promise((r) => (ready = r));
    this.worker.onerror = (e) => this.fail(e.message || 'Воркер превью не запустился');
    this.worker.onmessage = ({ data }: MessageEvent<PreviewEvent>) => {
      switch (data.type) {
        case 'initialized':
          this.info = { adapter: data.adapter, path: data.path };
          ready();
          break;
        case 'reply': {
          const p = this.replies.get(data.reqId);
          this.replies.delete(data.reqId);
          if (data.error) p?.reject(new Error(data.error));
          else p?.resolve(data);
          break;
        }
        case 'firstFrame':
          this.firstFrame?.(data.at);
          this.firstFrame = null;
          break;
        case 'stats':
          this.lastStats = data.stats;
          this.onStats?.(data.stats);
          break;
        case 'ended':
          void this.pause().then(() => this.onEnded?.());
          break;
        case 'fatal':
          this.fail(data.message);
          break;
      }
    };
    const offscreen = canvas.transferControlToOffscreen();
    this.send({ type: 'init', canvas: offscreen, forceCopy }, [offscreen]);
  }

  async load(files: MediaFile[], scene: Scene): Promise<void> {
    await this.pause();
    this.setSources(Object.fromEntries(files.map((f) => [f.id, { original: f.original, proxy: f.proxy }])));
    await this.ask({ type: 'openAll' });
    this.setScene(scene);
  }

  setSources(sources: Record<string, SourceSpec>): void {
    this.send({ type: 'sources', sources });
    // Звук прокси уже приведён к 48 кГц и читается любым браузером.
    this.mixer.setSources(Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, s.image ? null : (s.proxy ?? s.original)])));
  }

  setScene(scene: Scene): void {
    this.scene = scene;
    this.send({ type: 'scene', scene });
    if (this.playing) this.mixer.update(scene);
  }

  setQuality(value: number): void {
    this.send({ type: 'quality', value });
  }

  setLut(id: string, lut: Lut): void {
    this.send({ type: 'lut', id, lut });
  }
  setFont(key: string, bytes: ArrayBuffer): void {
    this.send({ type: 'font', key, bytes });
  }
  /** Приборы. Канвас отдаётся воркеру насовсем, поэтому второй раз его не передают. */
  setScopes(kind: ScopeKind | null, canvas?: HTMLCanvasElement): void {
    const c = canvas?.transferControlToOffscreen();
    this.send({ type: 'scopes', kind, ...(c ? { canvas: c } : {}) }, c ? [c] : []);
  }

  setView(view: ViewMode): void {
    this.send({ type: 'view', view });
  }

  setUseProxy(value: boolean): void {
    this.send({ type: 'useProxy', value });
  }

  /** Возвращает миллисекунды от нажатия до первого кадра на экране. */
  async play(from: Tick = this.tick, o: { rate?: number; to?: Tick; /** Играть и за концом ролика: так пишут голос. */ beyond?: boolean } = {}): Promise<number> {
    const scene = this.scene;
    if (!scene || this.playing) return 0;
    const pressedAt = wallNow();
    const token = ++this.playToken;
    const rate = o.rate ?? 1;
    const end = o.beyond ? (o.to ?? 24 * 3600 * 240_000) : Math.min(o.to ?? Infinity, scene.duration);
    const startTick = o.beyond ? from : rate > 0 && from >= end ? 0 : Math.min(from, scene.duration);
    if (rate > 0 ? startTick >= end : startTick <= 0) return 0;
    this.rate = rate;
    this.limit = end;
    this.playing = true;
    this.onPlaying?.(true);
    try {
      await this.mixer.unlock();
      const [startAudio] = await Promise.all([
        this.mixer.prepare(scene, startTick, rate),
        rate > 0 && rate <= 2 ? this.ask({ type: 'prepare', tick: startTick }) : this.ask({ type: 'pause' }),
      ]);
      if (token !== this.playToken) return 0;

      const at = this.mixer.contextTime + 0.01;
      startAudio(at);
      const wallAt = wallNow() + (at - this.mixer.heard) * 1000;
      const shown = new Promise<number>((r) => (this.firstFrame = r));
      this.send({ type: 'start', tick: startTick, at: wallAt, rate, end });
      this.tick = startTick;
      this.clockTimer = setInterval(() => {
        this.send({ type: 'clock', tick: this.mixer.audibleTick, at: wallNow() });
      }, 200);
      return (await shown) - pressedAt;
    } catch (e) {
      if (token === this.playToken) await this.pause();
      throw e;
    }
  }

  async pause(): Promise<void> {
    this.playToken++;
    clearInterval(this.clockTimer);
    if (this.playing) {
      if (this.clockTimer !== undefined) this.tick = this.position();
      this.playing = false;
      this.onPlaying?.(false);
    }
    this.clockTimer = undefined;
    this.firstFrame?.(wallNow());
    this.firstFrame = null;
    this.mixer.stop();
    await this.ask({ type: 'pause' });
  }

  /** Возвращает задержку в мс или null, если эту перемотку уже сменила новая. */
  async seek(tick: Tick, refine = true): Promise<number | null> {
    if (this.playing) await this.pause();
    this.tick = tick;
    const t0 = performance.now();
    const r = await this.ask({ type: 'seek', tick, refine });
    return r.shown ? performance.now() - t0 : null;
  }

  /** Тик под плейхедом. Дёшево, можно звать на каждом кадре. */
  position(): Tick {
    if (!this.playing || this.clockTimer === undefined || !this.scene) return this.tick;
    const now = this.mixer.audibleTick;
    return this.rate > 0 ? Math.min(this.limit, Math.max(this.tick, now)) : Math.max(0, Math.min(this.tick, now));
  }

  /** Отпускает всё и возвращает число неосвобождённых кадров. Должен быть ноль. */
  async flush(): Promise<number> {
    await this.pause();
    return (await this.ask({ type: 'flush' })).openFrames ?? 0;
  }

  dispose(): void {
    clearInterval(this.clockTimer);
    this.mixer.dispose();
    this.worker.terminate();
  }

  private send(m: PreviewRequest, transfer: Transferable[] = []) {
    this.worker.postMessage(m, transfer);
  }

  private ask(m: Awaitable): Promise<Reply> {
    const reqId = this.nextId++;
    return new Promise((resolve, reject) => {
      this.replies.set(reqId, { resolve, reject });
      this.send({ ...m, reqId } as PreviewRequest);
    });
  }

  private fail(message: string) {
    for (const p of this.replies.values()) p.reject(new Error(message));
    this.replies.clear();
    this.onFatal?.(message);
  }
}

