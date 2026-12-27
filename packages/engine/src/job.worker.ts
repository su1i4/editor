import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  canEncodeAudio,
  Conversion,
  getFirstEncodableVideoCodec,
  Input,
  Mp4OutputFormat,
  Output,
  type VideoSample,
} from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import type { JobEvent, JobRequest, JobResult } from './protocol';
import { Renderer } from './renderer';
import { hasSource, LayerIndex, smoothAt, sourceOfSpan, sourceTickAt } from './scene';
import { bookFor } from './text';
import { frameLedger, openSource, release, type FrameSource } from './source';
import { frameDuration, ticksToSeconds } from '@editor/schema';

const post = (e: JobEvent, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(e, transfer);

let lastProgress = 0;
function progress(value: number) {
  const now = performance.now();
  if (now - lastProgress < 100) return;
  lastProgress = now;
  post({ type: 'progress', value: Math.min(1, value) });
}

/** Firefox и часть сборок Chrome на Linux не кодируют AAC, тогда берём WASM. */
async function ensureAac() {
  if (!(await canEncodeAudio('aac'))) registerAacEncoder();
}

async function pickVideoCodec(width: number, height: number, bitrate: number) {
  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'av1', 'vp9'], { width, height, bitrate });
  if (!codec) throw new Error(`Браузер не может закодировать видео ${width}×${height}`);
  return codec;
}

const newOutput = () =>
  new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });

function result(output: ReturnType<typeof newOutput>, videoCodec: string, audioCodec: string | null, capture: JobResult['capture'] = null): JobResult {
  const buffer = output.target.buffer;
  if (!buffer) throw new Error('Файл не собрался');
  return { buffer, mime: 'video/mp4', videoCodec, audioCodec, capture, openFrames: frameLedger.open };
}

// ---------- прокси: 1280×720, H.264, ключевой кадр каждые 0.5 с ----------

async function makeProxy(file: File): Promise<JobResult> {
  await ensureAac();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('В файле нет видеодорожки');
    const w = await track.getDisplayWidth();
    const h = await track.getDisplayHeight();
    const k = Math.min(1, 1280 / Math.max(w, h));
    const even = (n: number) => Math.max(2, Math.round((n * k) / 2) * 2);
    const width = even(w);
    const height = even(h);
    const bitrate = 5_000_000;
    const codec = await pickVideoCodec(width, height, bitrate);

    const output = newOutput();
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: {
        width,
        height,
        fit: 'fill',
        codec,
        bitrate,
        keyFrameInterval: 0.5,
        forceTranscode: true,
        allowRotationMetadata: false,
      },
      audio: { codec: 'aac', bitrate: 160_000 },
      showWarnings: false,
    });
    if (!conversion.utilizedTracks.some((t) => t.isVideoTrack())) {
      throw new Error('Браузер не смог перекодировать видео в прокси');
    }
    conversion.onProgress = progress;
    await conversion.execute();
    return result(output, codec, 'aac');
  } finally {
    input.dispose();
  }
}

// ---------- один кадр в PNG, полное разрешение, из оригинала (MN-13) ----------

async function still(req: Extract<JobRequest, { type: 'still' }>): Promise<JobResult> {
  const { scene, tick } = req;
  const canvas = new OffscreenCanvas(scene.width, scene.height);
  const renderer = await Renderer.create(canvas, req.forceCopy);
  let failure: string | null = null;
  renderer.onError = (m) => (failure = m);
  const opened: FrameSource[] = [];
  const samples = new Map<string, NonNullable<Awaited<ReturnType<FrameSource['frameAt']>>>>();
  try {
    await renderer.prepareCapture();
    for (const [id, lut] of Object.entries(req.luts ?? {})) renderer.setLut(id, lut);
    renderer.setColors(req.sources);
    const book = await bookFor(scene, req.fonts);
    if (book) renderer.setFonts(book);
    const active = new LayerIndex(scene).at(tick);
    const mixes = new Map<string, { sample: VideoSample; weight: number }>();
    const open = async (id: string): Promise<FrameSource | null> => {
      const spec = req.sources[id];
      const at = spec?.original ?? spec?.proxy;
      if (!spec || !at) return null;
      // Оригинал бывает в формате, который браузер не читает. Тогда берём прокси.
      const source = await openSource(at, !!spec.image).catch((e: unknown) => {
        if (!spec.proxy || spec.proxy === at) throw e;
        return openSource(spec.proxy, !!spec.image);
      });
      opened.push(source);
      return source;
    };
    for (const id of renderer.missingMaps(active, tick)) {
      const s = await (await open(id))?.frameAt(0);
      if (s) renderer.setMap(id, s);
      release(s);
    }
    for (const layer of active) {
      if (!hasSource(layer)) continue;
      const source = await open(sourceOfSpan(layer));
      if (!source) continue;
      for (const t of renderer.missing(layer, tick, scene.fps)) {
        const past = await source.frameAt(ticksToSeconds(sourceTickAt(layer, t)!));
        if (past) renderer.keep(layer, t, past);
        release(past);
      }
      const frame = await source.frameAt(ticksToSeconds(sourceTickAt(layer, tick)!));
      if (frame) samples.set(layer.id, frame);
      const how = frame && smoothAt(layer, tick, frameDuration(scene.fps), source.step);
      const next = how && (await source.frameAt(how.seconds));
      if (next) mixes.set(layer.id, { sample: next, weight: how.weight ?? source.phase(frame, ticksToSeconds(sourceTickAt(layer, tick)!)) });
    }
    renderer.renderFrame(scene, active, samples, tick, 'fit', mixes);
    for (const m of mixes.values()) release(m.sample);
    const frame = await renderer.capture(0, 0);
    if (failure) throw new Error(failure);
    const out = new OffscreenCanvas(scene.width, scene.height);
    frame.draw(out.getContext('2d')!, 0, 0, scene.width, scene.height);
    frame.close();
    const blob = await out.convertToBlob({ type: 'image/png' });
    return { buffer: await blob.arrayBuffer(), mime: 'image/png', videoCodec: 'png', audioCodec: null, capture: null, openFrames: 0 };
  } finally {
    for (const s of samples.values()) release(s);
    for (const s of opened) s.dispose();
    renderer.destroy();
  }
}

// ---------- тестовый ролик ----------

/** Номер кадра крупно, движение, и раз в секунду вспышка вместе со щелчком для проверки синхрона. */
async function makeTestClip(width: number, height: number, seconds: number): Promise<JobResult> {
  await ensureAac();
  const fps = 30;
  const bitrate = Math.round(width * height * fps * 0.12);
  const codec = await pickVideoCodec(width, height, bitrate);
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext('2d', { alpha: false })!;
  const output = newOutput();
  const video = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2 });
  const audio = new AudioSampleSource({ codec: 'aac', bitrate: 160_000 });
  output.addVideoTrack(video, { frameRate: fps });
  output.addAudioTrack(audio);
  await output.start();

  const u = height / 1080;
  const total = Math.round(seconds * fps);
  for (let i = 0; i < total; i++) {
    const t = i / fps;
    const bg = g.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, `hsl(${(200 + t * 12) % 360} 45% 32%)`);
    bg.addColorStop(1, `hsl(${(30 + t * 12) % 360} 55% 42%)`);
    g.fillStyle = bg;
    g.fillRect(0, 0, width, height);

    for (let k = 0; k < 24; k++) {
      const a = t * (0.4 + k * 0.05) + k;
      g.fillStyle = `hsl(${k * 15} 70% 60% / .75)`;
      g.beginPath();
      g.arc(width * (0.5 + 0.42 * Math.cos(a)), height * (0.5 + 0.38 * Math.sin(a * 1.3)), 46 * u, 0, 7);
      g.fill();
    }

    g.fillStyle = '#000a';
    g.fillRect(width / 2 - 420 * u, height / 2 - 150 * u, 840 * u, 300 * u);
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `700 ${200 * u}px ui-monospace, monospace`;
    g.fillText(String(i).padStart(4, '0'), width / 2, height / 2 + 8 * u);

    if (i % fps < 2) {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, width, 90 * u);
    }
    await video.add(t, 1 / fps);

    if (i % fps === 0) {
      const rate = 48_000;
      const data = new Float32Array(rate * 2);
      for (let s = 0; s < rate; s++) {
        const x = s / rate;
        const click = x < 0.05 ? Math.sin(2 * Math.PI * 1000 * x) * 0.6 * (1 - x / 0.05) : 0;
        data[s] = data[s + rate] = click + Math.sin(2 * Math.PI * 220 * (t + x)) * 0.05;
      }
      const sample = new AudioSample({
        data,
        format: 'f32-planar',
        numberOfChannels: 2,
        sampleRate: rate,
        timestamp: t,
      });
      await audio.add(sample);
      sample.close();
    }
    progress((i + 1) / total);
  }
  await output.finalize();
  return result(output, codec, 'aac');
}

self.onmessage = async ({ data }: MessageEvent<JobRequest>) => {
  try {
    const r =
      data.type === 'proxy'
        ? await makeProxy(data.file)
        : data.type === 'still'
          ? await still(data)
          : await makeTestClip(data.width, data.height, data.seconds);
    post({ type: 'done', ...r }, [r.buffer]);
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
