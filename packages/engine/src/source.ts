import { ALL_FORMATS, BlobSource, Input, type InputVideoTrack, UrlSource, VideoSample, VideoSampleSink } from 'mediabunny';
import { SOURCE_EPSILON } from '@editor/schema';

/** Счётчик живых кадров: у каждого есть владелец, в конце должен быть ноль (ТЗ, 19.1, п. 5). */
export const frameLedger = { open: 0, peak: 0 };

function own(sample: VideoSample): VideoSample {
  frameLedger.open++;
  frameLedger.peak = Math.max(frameLedger.peak, frameLedger.open);
  return sample;
}

export function release(sample: VideoSample | null | undefined): void {
  if (!sample) return;
  sample.close();
  frameLedger.open--;
}

/** Файл с диска или ссылка на хранилище. */
export type MediaLocation = Blob | string;

/** Подписанные ссылки живут час, а экспорт бывает длиннее. Ключ: адрес без подписи. */
const fresh = new Map<string, string>();
const bare = (url: string) => url.split('?')[0]!;
export function refreshUrls(urls: Iterable<string>): void {
  for (const u of urls) fresh.set(bare(u), u);
}
const fetchFresh: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  return fetch(fresh.get(bare(url)) ?? url, init);
};

export const inputFrom = (at: MediaLocation): Input =>
  new Input({ source: typeof at === 'string' ? new UrlSource(at, { fetchFn: fetchFresh }) : new BlobSource(at), formats: ALL_FORMATS });

/**
 * Метка, с которой начинается файл, как её понимает ffmpeg на сервере. Меньше нуля бывает только
 * разгон кодека перед началом звука (AAC, Opus): его не играют, и сдвигать по нему картинку нельзя.
 */
export const originOf = async (input: Input): Promise<number> => Math.max(0, await input.getFirstTimestamp());

export interface FrameFeed {
  readonly ready: Promise<void>;
  readonly error: unknown;
  take(seconds: number): { sample: VideoSample | null; starved: boolean };
  /** Копия кадра, который уже ждёт своей очереди. Нужна для смешивания. */
  peek(seconds: number): VideoSample | null;
  stop(): Promise<void>;
}

export interface FrameSource {
  /** Сколько секунд длится один кадр. 0: картинка не меняется. */
  readonly step: number;
  /** Какая доля кадра уже прошла к этому моменту. */
  phase(sample: VideoSample, seconds: number): number;
  frameAt(seconds: number): Promise<VideoSample | null>;
  framesAt(times: Iterable<number>): AsyncGenerator<VideoSample | null>;
  reader(seconds: number): FrameFeed;
  dispose(): void;
}

export const openSource = (at: MediaLocation, image: boolean): Promise<FrameSource> =>
  image ? ImageSource.open(at) : VideoSource.open(at);

/** Картинка ведёт себя как видео из одного бесконечного кадра. */
class ImageSource implements FrameSource {
  readonly step = 0;
  phase = () => 0;
  private constructor(private readonly image: VideoSample) {}

  static async open(at: MediaLocation): Promise<ImageSource> {
    let blob = at;
    if (typeof blob === 'string') {
      const res = await fetch(blob);
      if (!res.ok) throw new Error(`Картинка не загрузилась: ${res.status}`);
      blob = await res.blob();
    }
    const bitmap = await createImageBitmap(blob);
    try {
      return new ImageSource(new VideoSample(bitmap, { timestamp: 0 }));
    } finally {
      bitmap.close();
    }
  }
  async frameAt(): Promise<VideoSample> {
    return own(this.image.clone());
  }
  async *framesAt(times: Iterable<number>): AsyncGenerator<VideoSample> {
    for (const _ of times) yield own(this.image.clone());
  }
  reader(): FrameFeed {
    let given = false;
    return {
      ready: Promise.resolve(),
      error: null,
      take: () => {
        const sample = given ? null : own(this.image.clone());
        given = true;
        return { sample, starved: false };
      },
      peek: () => null,
      stop: async () => {},
    };
  }
  dispose(): void {
    this.image.close();
  }
}

/** Средняя длина кадра по первым кадрам файла. */
async function frameStep(track: InputVideoTrack): Promise<number> {
  const { averagePacketRate } = await track.computePacketStats(60);
  return averagePacketRate > 0 ? 1 / averagePacketRate : 1 / 30;
}

export class VideoSource implements FrameSource {
  private constructor(
    private input: Input,
    private sink: VideoSampleSink,
    private firstTimestamp: number,
    /** Метка, с которой начинается сам файл. Сервер при создании прокси сдвигает её в ноль, здесь делаем то же. */
    private origin: number,
    readonly step: number,
  ) {}

  phase(sample: VideoSample, seconds: number): number {
    return Math.min(1, Math.max(0, (seconds + this.origin - sample.timestamp) / (sample.duration || this.step)));
  }

  static async open(at: MediaLocation): Promise<VideoSource> {
    const input = inputFrom(at);
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track) throw new Error('В файле нет видеодорожки');
      if (!(await track.canDecode())) {
        throw new Error(`Браузер не умеет декодировать кодек ${(await track.getCodec()) ?? 'неизвестный'}`);
      }
      return new VideoSource(input, new VideoSampleSink(track), await track.getFirstTimestamp(), await originOf(input), await frameStep(track));
    } catch (e) {
      input.dispose();
      throw e;
    }
  }

  private clampTime(seconds: number): number {
    return Math.max(seconds + this.origin + SOURCE_EPSILON, this.firstTimestamp);
  }

  async frameAt(seconds: number): Promise<VideoSample | null> {
    const sample = await this.sink.getSample(this.clampTime(seconds));
    return sample && own(sample);
  }

  /** Кадры для экспорта: ровно один на каждый запрошенный момент. */
  async *framesAt(times: Iterable<number>): AsyncGenerator<VideoSample | null> {
    const shifted = Array.from(times, (t) => this.clampTime(t));
    for await (const sample of this.sink.samplesAtTimestamps(shifted)) yield sample && own(sample);
  }

  reader(seconds: number): FrameReader {
    return new FrameReader(this.sink.samples(this.clampTime(seconds)), this.origin);
  }

  dispose(): void {
    this.input.dispose();
  }
}

/**
 * Очередь упреждающего чтения. Она короткая намеренно: аппаратный декодер
 * останавливается, если держать у себя много его кадров.
 */
export class FrameReader implements FrameFeed {
  private static readonly AHEAD = 3;
  private queue: VideoSample[] = [];
  private done = false;
  private stopped = false;
  private wake: (() => void) | null = null;
  private pumping: Promise<void>;
  readonly ready: Promise<void>;
  error: unknown = null;

  constructor(private iterator: AsyncGenerator<VideoSample, void, unknown>, private origin = 0) {
    let markReady!: () => void;
    this.ready = new Promise((r) => (markReady = r));
    this.pumping = this.pump(markReady);
  }

  /** Возвращает новый кадр, если пора его показать. starved: нужный кадр ещё не декодирован. */
  take(seconds: number): { sample: VideoSample | null; starved: boolean } {
    const target = seconds + this.origin + SOURCE_EPSILON;
    let sample: VideoSample | null = null;
    while (this.queue.length && this.queue[0].timestamp <= target) {
      release(sample);
      sample = this.queue.shift()!;
    }
    this.wake?.();
    const starved =
      !this.done && this.queue.length === 0 && (!sample || sample.timestamp + sample.duration <= target);
    return { sample, starved };
  }

  peek(seconds: number): VideoSample | null {
    const target = seconds + this.origin + SOURCE_EPSILON;
    const at = this.queue.findLastIndex((s) => s.timestamp <= target);
    const next = this.queue[Math.max(0, at)];
    return next ? own(next.clone()) : null;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    await this.pumping;
    for (const s of this.queue.splice(0)) release(s);
  }

  private async pump(markReady: () => void): Promise<void> {
    try {
      while (!this.stopped) {
        if (this.queue.length >= FrameReader.AHEAD) {
          await new Promise<void>((r) => (this.wake = r));
          this.wake = null;
          continue;
        }
        const next = await this.iterator.next();
        if (next.done) break;
        this.queue.push(own(next.value));
        markReady();
      }
    } catch (e) {
      this.error = e;
    } finally {
      this.done = true;
      markReady();
      if (this.stopped) await this.iterator.return().catch(() => {});
    }
  }
}
