/// <reference path="./files.d.ts" />
/// <reference path="./gifenc.d.ts" />
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import { registerFlacEncoder } from '@mediabunny/flac-encoder';
import { registerMp3Encoder } from '@mediabunny/mp3-encoder';
import { EXPORT_FORMATS, frameDuration, SOURCE_EPSILON, ticksToSeconds, videoBitrate, type ResolvedExport, type Tick } from '@editor/schema';
import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import {
  ALL_FORMATS, AudioSample, AudioSampleSource, BlobSource, BufferTarget, canEncodeAudio, canEncodeVideo, FlacOutputFormat, Input, Mp3OutputFormat,
  Mp4OutputFormat, Output, Quality, StreamTarget, VideoSampleSink, VideoSampleSource, WavOutputFormat, WebMOutputFormat, type StreamTargetChunk, type VideoEncodingConfig, type VideoSample,
} from 'mediabunny';
import type { ExportEvent, ExportMessage, ExportRequest } from './export';
import { downmix } from './dsp/mix';
import { ExportFailure, FramePipeline } from './frames';
import { frameLedger, refreshUrls } from './source';
import { WebpAnimation } from './webp';

const RATE = 48_000;
/** Сколько секунд звука просим за раз. Целое число секунд попадает ровно на границу сэмпла. */
const SOUND_SECONDS = 20;

const post = (e: ExportEvent) => (self as unknown as Worker).postMessage(e);

let lastProgress = 0;
function progress(value: number) {
  const now = performance.now();
  if (now - lastProgress < 100) return;
  lastProgress = now;
  post({ type: 'progress', value: Math.min(1, value) });
}

// ---------- звук приходит с главного потока: в воркере нет OfflineAudioContext ----------

let answer: ((channels: Float32Array<ArrayBuffer>[] | null) => void) | null = null;
const askSound = (from: Tick, to: Tick) =>
  new Promise<Float32Array<ArrayBuffer>[] | null>((resolve) => {
    answer = resolve;
    post({ type: 'sound', from, to });
  });

/** Отдаёт звук кодировщику немного впереди картинки, весь ролик в памяти не держит. */
class SoundFeed {
  private at: Tick;
  constructor(private readonly source: AudioSampleSource, private readonly from: Tick, private readonly to: Tick, private readonly count: number) {
    this.at = from;
  }
  async upTo(tick: Tick): Promise<void> {
    while (this.at < this.to && this.at < tick) {
      const end = Math.min(this.to, this.at + SOUND_SECONDS * 240_000);
      const length = Math.ceil(ticksToSeconds(end - this.at) * RATE);
      const channels = await askSound(this.at, end);
      const data = new Float32Array(length * this.count);
      (channels && this.count === 2 ? downmix(channels) : channels)?.forEach((c, i) => data.set(c.subarray(0, length), i * length));
      const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: this.count, sampleRate: RATE, timestamp: Math.round(ticksToSeconds(this.at - this.from) * RATE) / RATE });
      await this.source.add(sample);
      sample.close();
      this.at = end;
    }
  }
}

/** MP3 шесть каналов не умеет, остальные форматы умеют. */
const soundChannels = (r: ExportRequest): number => (r.scene.mix?.wide && EXPORT_FORMATS[r.settings.format].audio !== 'mp3' ? 6 : 2);
async function soundSource(settings: ResolvedExport, numberOfChannels: number): Promise<AudioSampleSource> {
  const codec = EXPORT_FORMATS[settings.format].audio!;
  // Firefox и часть сборок Chrome на Linux не кодируют AAC, а MP3 и FLAC не умеет ни один браузер.
  if (codec === 'aac' && !(await canEncodeAudio('aac', { numberOfChannels, sampleRate: RATE }))) registerAacEncoder();
  if (codec === 'mp3' && !(await canEncodeAudio('mp3'))) registerMp3Encoder();
  if (codec === 'flac' && !(await canEncodeAudio('flac'))) registerFlacEncoder();
  const lossless = codec === 'pcm-s24' || codec === 'flac';
  return new AudioSampleSource({ codec, ...(lossless ? {} : { quality: new Quality({ bitrate: settings.audioKbps * 1000 * (numberOfChannels > 2 ? 2 : 1) }) }) });
}

// ---------- куда пишем ----------

type Sink = { target: StreamTarget | BufferTarget; done: (mime: string) => Promise<Blob>; drop: () => Promise<void> };

/** Файл сразу ложится на диск, поэтому длинный ролик не упирается в память. */
async function openSink(name: string): Promise<Sink> {
  let handle: FileSystemSyncAccessHandle;
  let file: FileSystemFileHandle;
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('exports', { create: true });
    file = await dir.getFileHandle(name, { create: true });
    handle = await file.createSyncAccessHandle();
  } catch {
    // Приватное окно: диска нет, остаётся память.
    const target = new BufferTarget();
    return { target, done: async (mime) => new Blob([target.buffer!], { type: mime }), drop: async () => {} };
  }
  let closed = false;
  const close = () => {
    if (!closed) handle.close();
    closed = true;
  };
  const target = new StreamTarget(
    new WritableStream<StreamTargetChunk>({
      write({ data, position }) {
        try {
          if (handle.write(data, { at: position }) !== data.byteLength) throw new Error('записано не всё');
        } catch (e) {
          throw new ExportFailure('NO_SPACE', String(e));
        }
      },
    }),
    { chunked: true, chunkSize: 4 * 1024 * 1024 },
  );
  return {
    target,
    async done(mime) {
      handle.flush();
      close();
      const f = await file.getFile();
      return f.slice(0, f.size, mime);
    },
    async drop() {
      close();
      await dir.removeEntry(name).catch(() => {});
    },
  };
}

// ---------- проверка готового файла ----------

const TW = 32;
const TH = 18;
type Thumb = { at: number; pixels: Uint8ClampedArray };
const thumbCanvas = new OffscreenCanvas(TW, TH);
const thumbContext = thumbCanvas.getContext('2d', { willReadFrequently: true })!;
function thumb(sample: VideoSample): Uint8ClampedArray {
  thumbContext.fillStyle = '#000';
  thumbContext.fillRect(0, 0, TW, TH);
  sample.draw(thumbContext, 0, 0, TW, TH);
  return thumbContext.getImageData(0, 0, TW, TH).data;
}
const difference = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.reduce((n, x, i) => n + Math.abs(x - b[i]!), 0) / a.length;

/** Открываем то, что получилось, и сверяем число кадров, длину и сами кадры с нарисованными. */
async function verify(file: Blob, count: number | null, seconds: number, sound: boolean, thumbs: Thumb[]): Promise<void> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const bad = (what: string) => new ExportFailure('VERIFY_FAILED', what);
  try {
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    if (sound && !audio) throw bad('в файле нет звука');
    if (sound && Math.abs((await audio!.computeDuration()) - seconds) > 0.2) throw bad(`звук ${await audio!.computeDuration()} с вместо ${seconds}`);
    if (count === null) return;
    if (!video) throw bad('в файле нет видео');
    const { packetCount } = await video.computePacketStats();
    if (packetCount !== count) throw bad(`кадров ${packetCount} вместо ${count}`);
    if (!(await video.canDecode())) return;
    const sink = new VideoSampleSink(video);
    for (const t of thumbs) {
      const sample = await sink.getSample(t.at + SOURCE_EPSILON);
      if (!sample) throw bad(`нет кадра на ${t.at.toFixed(2)} с`);
      const d = difference(thumb(sample), t.pixels);
      sample.close();
      if (d > 14) throw bad(`кадр на ${t.at.toFixed(2)} с отличается на ${d.toFixed(1)}`);
    }
  } finally {
    input.dispose();
  }
}

// ---------- экспорт ----------

/** Уровень H.264 по числу макроблоков в секунду. */
function avcString(profile: 'baseline' | 'main' | 'high', w: number, h: number, fps: number): string {
  const blocks = Math.ceil(w / 16) * Math.ceil(h / 16);
  const levels: [number, number, number][] = [[0x1f, 3600, 108_000], [0x28, 8192, 245_760], [0x2a, 8704, 522_240], [0x32, 22_080, 589_824], [0x33, 36_864, 983_040], [0x34, 36_864, 2_073_600]];
  const [level] = levels.find(([, frame, rate]) => blocks <= frame && blocks * fps <= rate) ?? [0x3e];
  return `avc1.${{ baseline: '42e0', main: '4d40', high: '6400' }[profile]}${level.toString(16)}`;
}

const pipelineOf = (r: ExportRequest, count: number) =>
  FramePipeline.create({
    scene: r.scene, sources: r.sources, from: r.from, count, width: r.settings.width, height: r.settings.height, fps: r.settings.fps,
    fit: r.settings.fit, alpha: r.settings.alpha, forceCopy: r.forceCopy, allowProxy: r.allowProxy, luts: r.luts, fonts: r.fonts,
  });

const frameCount = (r: ExportRequest) => Math.max(1, Math.ceil((r.to - r.from) / frameDuration(r.settings.fps) - 1e-6));

async function exportMedia(r: ExportRequest): Promise<Extract<ExportEvent, { type: 'done' }>> {
  const timings: Record<string, number> = {};
  let mark = performance.now();
  /** Время с прошлой отметки записывается этому этапу. */
  const lap = (name: string) => { const now = performance.now(); timings[name] = (timings[name] ?? 0) + now - mark; mark = now; };
  const { settings: s } = r;
  const f = EXPORT_FORMATS[s.format];
  const seconds = ticksToSeconds(r.to - r.from);
  const sink = await openSink(r.fileName);
  const count = f.video ? frameCount(r) : null;
  const sound = !f.video || s.sound;
  const format = {
    mp4: () => new Mp4OutputFormat({ fastStart: sink.target instanceof BufferTarget ? 'in-memory' : 'reserve' }),
    m4a: () => new Mp4OutputFormat({ fastStart: sink.target instanceof BufferTarget ? 'in-memory' : 'reserve' }),
    webm: () => new WebMOutputFormat(), mp3: () => new Mp3OutputFormat(), wav: () => new WavOutputFormat({ large: seconds > 3 * 3600 }), flac: () => new FlacOutputFormat(),
    gif: () => { throw new Error('gif'); }, webp: () => { throw new Error('webp'); },
  }[f.ext]();
  const output = new Output({ format, target: sink.target });
  let pipeline: FramePipeline | null = null;
  try {
    let video: VideoSampleSource | null = null;
    const fps = s.fps.num / s.fps.den;
    if (f.video) {
      const quality = new Quality({ bitrate: videoBitrate(s), bitrateMode: s.rate === 'cbr' ? 'constant' : 'variable' });
      const profile = s.format === 'h264' && s.profile !== 'auto' ? { fullCodecString: avcString(s.profile, s.width, s.height, fps) } : {};
      const config: VideoEncodingConfig = { codec: f.video, quality, keyFrameInterval: s.gop, latencyMode: 'quality', ...(s.alpha ? { alpha: 'keep' } : {}), ...profile };
      if (!(await canEncodeVideo(f.video, { width: s.width, height: s.height, quality, ...profile }))) {
        throw new ExportFailure('ENCODER_MISSING', `${f.video} ${s.width}×${s.height}`);
      }
      video = new VideoSampleSource(config);
      output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: count! + 2 });
      pipeline = await pipelineOf(r, count!);
    }
    let feed: SoundFeed | null = null;
    if (sound) {
      const audio = await soundSource(s, soundChannels(r));
      output.addAudioTrack(audio, { maximumPacketCount: Math.ceil((seconds * RATE) / 480) + 100 });
      feed = new SoundFeed(audio, r.from, r.to, soundChannels(r));
    }
    await output.start();
    lap('open');

    const thumbs: Thumb[] = [];
    if (pipeline && video) {
      const total = count!;
      const checks = new Set([0.02, 0.27, 0.5, 0.73, 0.98].map((k) => Math.floor(k * total)));
      const step = s.fps.den / s.fps.num;
      for (let i = 0; i < total; i++) {
        // Звук чуть впереди: так пакеты в файле лежат рядом и плееру не надо прыгать.
        if (i % 30 === 0) await feed?.upTo(pipeline.tickOf(i) + 240_000);
        lap('sound');
        await pipeline.render(i);
        lap(i ? 'frames' : 'firstFrame');
        const frame = await pipeline.renderer.capture(i * step, step);
        lap('capture');
        if (checks.has(i)) thumbs.push({ at: i * step, pixels: thumb(frame) });
        await video.add(frame);
        frame.close();
        lap('encode');
        progress((i + 1) / total);
      }
      pipeline.check();
      await feed?.upTo(Infinity);
    } else {
      for (let t = r.from; t < r.to; t += SOUND_SECONDS * 240_000) {
        await feed!.upTo(t + 1);
        progress((t - r.from) / (r.to - r.from));
      }
    }
    await output.finalize();
    const blob = await sink.done(f.mime);
    lap('finalize');
    await verify(blob, count, seconds, sound, thumbs);
    lap('verify');
    await pipeline?.dispose();
    return { type: 'done', file: blob, capture: pipeline?.capture ?? null, frames: count ?? 0, openFrames: frameLedger.open, timings };
  } catch (e) {
    await output.cancel().catch(() => {});
    await pipeline?.dispose().catch(() => {});
    await sink.drop();
    throw e;
  }
}

/** GIF и WebP: целые кадры, без звука. */
async function exportAnimation(r: ExportRequest): Promise<Extract<ExportEvent, { type: 'done' }>> {
  const { settings: s } = r;
  const count = frameCount(r);
  const pipeline = await pipelineOf(r, count);
  try {
    const canvas = new OffscreenCanvas(s.width, s.height);
    const g = canvas.getContext('2d', { willReadFrequently: s.format === 'gif' })!;
    const step = s.fps.den / s.fps.num;
    const gif = GIFEncoder();
    const webp = new WebpAnimation(s.width, s.height, s.loop, s.alpha);
    for (let i = 0; i < count; i++) {
      await pipeline.render(i);
      const frame = await pipeline.renderer.capture(i * step, step);
      g.clearRect(0, 0, s.width, s.height);
      frame.draw(g, 0, 0, s.width, s.height);
      frame.close();
      // Задержки целые, поэтому считаем их от начала: так ошибка не копится.
      const delay = (unit: number) => Math.round((i + 1) * step * unit) - Math.round(i * step * unit);
      if (s.format === 'gif') {
        const { data } = g.getImageData(0, 0, s.width, s.height);
        const type = s.alpha ? 'rgba4444' : 'rgb565';
        const palette = quantize(data, s.colors, { format: type, oneBitAlpha: s.alpha });
        const transparentIndex = s.alpha ? palette.findIndex((c) => c[3] === 0) : -1;
        gif.writeFrame(applyPalette(data, palette, type), s.width, s.height, {
          palette, delay: delay(100) * 10, repeat: s.loop ? 0 : -1,
          ...(transparentIndex >= 0 ? { transparent: true, transparentIndex, dispose: 2 } : {}),
        });
      } else {
        const q = { low: 0.5, medium: 0.7, high: 0.85, max: 0.97 }[s.quality];
        webp.add(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality: q })).arrayBuffer()), delay(1000));
      }
      progress((i + 1) / count);
    }
    pipeline.check();
    if (s.format === 'gif') gif.finish();
    const file = s.format === 'gif' ? new Blob([gif.bytes()], { type: 'image/gif' }) : webp.finish();
    // Свой читатель анимаций писать незачем: браузер сам скажет, открывается ли файл.
    if (typeof ImageDecoder !== 'undefined') {
      const d = new ImageDecoder({ data: file.stream(), type: file.type });
      await d.completed;
      await d.tracks.ready;
      const n = d.tracks.selectedTrack?.frameCount;
      d.close();
      if (n !== count) throw new ExportFailure('VERIFY_FAILED', `кадров ${n} вместо ${count}`);
    }
    return { type: 'done', file, capture: pipeline.capture, frames: count, openFrames: frameLedger.open };
  } finally {
    await pipeline.dispose();
  }
}

/** Доля пересвеченных точек на нескольких кадрах ролика (EX-03). */
/** Пять снимков в секунду подряд, маленькие: видно пересвет, чёрный и замерший кадр. Берём прокси, для этого его хватает. */
async function measure(r: Extract<ExportMessage, { type: 'measure' }>): Promise<ExportEvent> {
  const [w, h] = [192, 108];
  const step = 48_000;
  const count = Math.max(1, Math.floor((r.to - r.from) / step));
  const sources = Object.fromEntries(Object.entries(r.sources).map(([id, s]) => [id, s.proxy ? { ...s, original: s.proxy } : s]));
  const p = await FramePipeline.create({ scene: r.scene, sources, from: r.from, count, width: w, height: h, fps: { num: 5, den: 1 }, fit: 'fit', alpha: false, forceCopy: r.forceCopy, allowProxy: true, readback: true, luts: r.luts, fonts: r.fonts });
  const out: Extract<ExportEvent, { type: 'measured' }> = { type: 'measured', worst: 0, worstAt: r.from, hot: [], dark: [], frozen: [] };
  const mark = (list: { from: number; to: number }[], k: number) => { const from = r.from + k * step; const last = list.at(-1); if (last?.to === from) last.to = from + step; else list.push({ from, to: from + step }); };
  let before: Uint8Array | null = null;
  try {
    for (let k = 0; k < count; k++) {
      await p.render(k);
      const px = await p.renderer.pixels();
      const { stride } = p.renderer.pixelLayout;
      let [hot, bright, moved] = [0, 0, 0];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = y * stride + x * 4;
        const [a, b, c] = [px[o]!, px[o + 1]!, px[o + 2]!];
        if (a >= 254 && b >= 254 && c >= 254) hot++;
        if (a > 20 || b > 20 || c > 20) bright++;
        if (before) moved += Math.abs(a - before[o]!) + Math.abs(b - before[o + 1]!) + Math.abs(c - before[o + 2]!);
      }
      const share = hot / (w * h);
      if (share > out.worst) { out.worst = share; out.worstAt = r.from + k * step; }
      if (share > 0.05) mark(out.hot, k);
      if (bright < w * h * 0.002) mark(out.dark, k);
      else if (before && moved / (w * h * 3) < 0.05) mark(out.frozen, k);
      before = px;
      progress((k + 1) / count);
    }
  } finally {
    await p.dispose();
  }
  return out;
}

self.onmessage = async ({ data }: MessageEvent<ExportMessage>) => {
  if (data.type === 'sound') {
    answer?.(data.channels);
    answer = null;
    return;
  }
  if (data.type === 'urls') return refreshUrls(data.urls);
  try {
    if (data.type === 'measure') return post(await measure(data));
    post(EXPORT_FORMATS[data.settings.format].kind === 'animation' ? await exportAnimation(data) : await exportMedia(data));
  } catch (e) {
    console.error(e);
    post({ type: 'error', code: e instanceof ExportFailure ? e.code : 'RENDER_FAILED', message: e instanceof Error ? e.message : String(e) });
  }
};
