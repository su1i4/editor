import { BufferTarget, CanvasSource, canEncodeVideo, Mp4OutputFormat, Output, Quality, WebMOutputFormat, type VideoSample } from 'mediabunny';
import type * as Ort from 'onnxruntime-web';
import { chain, through, type Plane, type Spot } from '@editor/schema';
import type { SourceSpec } from '../protocol';
import { openSource, release, type FrameSource } from '../source';
import { decodeFaces, FACE_SIZE, FaceLinker } from './faces';
import { sharpen, unflicker } from './matte';
import type { Shot, VisionError, VisionEvent, VisionRequest } from './protocol';
import { UNIT } from './steady';
import { CameraTracker, PlaneTracker, pyramid, toGray, type Pyramid } from './track';

const post = (e: VisionEvent) => (self as unknown as Worker).postMessage(e);
class Failure extends Error { constructor(readonly code: VisionError, message = code as string) { super(message); } }

let last = 0;
const progress = (done: number, total: number) => { const now = performance.now(); if (now - last < 80 && done < total) return; last = now; post({ type: 'progress', done, total }); };

/** Прокси меньше и читается быстрее. Точности на долях точки ему хватает. */
async function open(spec: SourceSpec): Promise<FrameSource> {
  for (const at of [spec.proxy, spec.original]) {
    if (!at) continue;
    const s = await openSource(at, !!spec.image).catch(() => null);
    if (s) return s;
  }
  throw new Failure('NO_MEDIA');
}

/** Кадры в том порядке, в котором просили. Назад декодер не умеет: берём пачками. */
async function* framesOf(source: FrameSource, shots: readonly Shot[]): AsyncGenerator<VideoSample | null> {
  const back = shots.length > 1 && shots.at(-1)!.seconds < shots[0]!.seconds;
  if (!back) { yield* source.framesAt(shots.map((s) => s.seconds)); return; }
  for (let i = 0; i < shots.length; i += 12) {
    const batch: (VideoSample | null)[] = [];
    try {
      for await (const f of source.framesAt(shots.slice(i, i + 12).map((s) => s.seconds).reverse())) batch.push(f);
      while (batch.length) yield batch.pop()!;
    } finally { batch.forEach(release); }
  }
}

/** Канвас, который переводит кадр в точки нужного размера. */
class Reader {
  private g: OffscreenCanvasRenderingContext2D;
  constructor(readonly width: number, readonly height: number) { this.g = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!; this.g.imageSmoothingQuality = 'high'; }
  read(f: VideoSample, w = this.width, h = this.height): Uint8ClampedArray {
    this.g.fillStyle = '#000';
    this.g.fillRect(0, 0, this.width, this.height);
    f.draw(this.g, 0, 0, w, h);
    return this.g.getImageData(0, 0, this.width, this.height).data;
  }
}
const sized = (f: VideoSample, long: number): [number, number] => { const k = Math.min(1, long / Math.max(f.displayWidth, f.displayHeight)); return [Math.round(f.displayWidth * k), Math.round(f.displayHeight * k)]; };

/** Идёт по кадрам и отдаёт яркость. step вернул false: дальше не надо. */
async function walk(spec: SourceSpec, shots: readonly Shot[], step: (p: Pyramid, i: number, size: [number, number]) => boolean): Promise<void> {
  const source = await open(spec);
  let reader: Reader | null = null;
  let i = 0;
  try {
    for await (const f of framesOf(source, shots)) {
      if (!f) { if (!i) throw new Failure('NO_MEDIA'); break; }
      const size: [number, number] = reader ? [reader.width, reader.height] : sized(f, 960);
      reader ??= new Reader(...size);
      const px = reader.read(f);
      release(f);
      if (!step(pyramid(toGray(px, ...size)), i, size)) return;
      progress(++i, shots.length);
    }
  } finally { source.dispose(); }
}

function polygon(points: readonly Spot[]) {
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
  const inside = (x: number, y: number) => {
    if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) return false;
    let odd = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [a, b] = [points[i]!, points[j]!];
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
    }
    return odd;
  };
  return { box, inside, center: { x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 } };
}

/** Из точек уменьшенной картинки в доли клипа. */
const toShare = (m: Plane, w: number, h: number): Plane => chain(chain([1 / w, 0, 0, 0, 1 / h, 0, 0, 0, 1], m), [w, 0, 0, 0, h, 0, 0, 0, 1]);

async function track(r: Extract<VisionRequest, { type: 'track' }>): Promise<void> {
  let tracker: PlaneTracker | null = null;
  const planes: { t: number; plane: readonly number[] }[] = [];
  let lostAt: number | null = null;
  await walk(r.source, r.shots, (image, i, [w, h]) => {
    const { t } = r.shots[i]!;
    if (!tracker) {
      tracker = new PlaneTracker(image, polygon(r.outline.map((p) => ({ x: p.x * w, y: p.y * h }))), r.mode);
      if (!tracker.ready) throw new Failure('NO_DETAIL');
      planes.push({ t, plane: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
      return true;
    }
    const found = tracker.next(image);
    if (!found) { lostAt = t; return false; }
    const plane = toShare(found.plane, w, h);
    planes.push({ t, plane });
    post({ type: 'step', t, plane });
    return true;
  });
  post({ type: 'tracked', planes, lostAt });
}

async function points(r: Extract<VisionRequest, { type: 'points' }>): Promise<void> {
  let trackers: PlaneTracker[] = [];
  const out: { t: number; v: number[] }[] = [];
  let lostAt: number | null = null;
  await walk(r.source, r.shots, (image, i, [w, h]) => {
    const { t } = r.shots[i]!;
    if (!trackers.length) {
      const reach = Math.max(18, w * 0.03);
      trackers = r.spots.map((p) => {
        const [x, y] = [p.x * w, p.y * h];
        const box = [x - reach, y - reach, x + reach, y + reach] as const;
        return new PlaneTracker(image, { box, center: { x, y }, inside: (a, b) => Math.abs(a - x) <= reach && Math.abs(b - y) <= reach }, 'position', 50);
      });
      if (trackers.some((x) => !x.ready)) throw new Failure('NO_DETAIL');
      out.push({ t, v: r.spots.flatMap((p) => [p.x, p.y]) });
      return true;
    }
    const v: number[] = [];
    for (const [k, x] of trackers.entries()) {
      const found = x.next(image);
      if (!found) { lostAt = t; return false; }
      const p = through(found.plane, r.spots[k]!.x * w, r.spots[k]!.y * h);
      v.push(p.x / w, p.y / h);
    }
    out.push({ t, v });
    post({ type: 'step', t, spots: v });
    return true;
  });
  post({ type: 'pointed', points: out, lostAt });
}

/** CL-07: как камера двигалась на каждом кадре файла. */
async function camera(r: Extract<VisionRequest, { type: 'camera' }>): Promise<void> {
  const probe = await open(r.source);
  const { step } = probe;
  probe.dispose();
  if (!step) throw new Failure('NO_DETAIL');
  const first = Math.max(0, Math.floor(r.from / step));
  const count = Math.max(2, Math.ceil(r.to / step) - first);
  const tracker = new CameraTracker();
  const data: number[] = [];
  let [lost, aspect] = [0, 1];
  await walk(r.source, Array.from({ length: count }, (_, i) => ({ t: i, seconds: (first + i + 0.5) * step })), (image, _i, [w, h]) => {
    aspect = w / h;
    const m = tracker.next(image);
    if (!m) return true;
    if (m.lost) lost++;
    // Из точек в высоты кадра, и начало в середину.
    const [c, s] = [m.plane[0]!, m.plane[3]!];
    const x = (m.plane[0]! * (w / 2) + m.plane[1]! * (h / 2) + m.plane[2]! - w / 2) / h;
    const y = (m.plane[3]! * (w / 2) + m.plane[4]! * (h / 2) + m.plane[5]! - h / 2) / h;
    data.push(...[x, y, Math.atan2(s, c), Math.log(Math.hypot(c, s))].map((v) => Math.round(v * UNIT)));
    return true;
  });
  if (lost > count * 0.5) throw new Failure('NO_DETAIL');
  post({ type: 'camera', from: first * step, step, aspect, data, lost });
}

// ---------- модели ----------

/** Видеокарта считает в десятки раз быстрее. Программная ей не замена: тогда честнее процессор. */
async function model(assets: string, name: string, gpu: boolean): Promise<{ ort: typeof Ort; session: Ort.InferenceSession; device: 'gpu' | 'cpu' }> {
  const adapter = gpu ? await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null) : null;
  const tries: ('webgpu' | 'wasm')[] = adapter && !(adapter.info as { isFallbackAdapter?: boolean }).isFallbackAdapter ? ['webgpu', 'wasm'] : ['wasm'];
  let failure: unknown;
  for (const ep of tries) {
    try {
      const ort = (ep === 'webgpu' ? await import('onnxruntime-web/webgpu') : await import('onnxruntime-web/wasm')) as typeof Ort;
      ort.env.wasm.wasmPaths = assets;
      ort.env.wasm.numThreads = crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
      ort.env.logLevel = 'error';
      return { ort, session: await ort.InferenceSession.create(`${assets}${name}`, { executionProviders: [ep], graphOptimizationLevel: 'all' }), device: ep === 'webgpu' ? 'gpu' : 'cpu' };
    } catch (e) { failure = e; }
  }
  throw new Failure('NO_MODEL', failure instanceof Error ? failure.message : String(failure));
}

async function faces(r: Extract<VisionRequest, { type: 'faces' }>): Promise<void> {
  // Модель крошечная: процессору она даётся легче, чем дорога до видеокарты и обратно.
  const { ort, session } = await model(r.assets, 'faces.onnx', false);
  const source = await open(r.source);
  const linker = new FaceLinker(Math.max(6, Math.round(r.shots.length > 1 ? 0.6 / Math.max(0.01, Math.abs(r.shots[1]!.t - r.shots[0]!.t) / 240_000) : 6)));
  const reader = new Reader(FACE_SIZE, FACE_SIZE);
  const input = new Float32Array(3 * FACE_SIZE * FACE_SIZE);
  const N = FACE_SIZE * FACE_SIZE;
  /** Картинки лиц: на каждый кадр их не напасёшься, берём, когда нашли покрупнее. */
  const thumbs = new Map<number, { frame: number; bitmap: OffscreenCanvas }>();
  let [w, h, i] = [0, 0, 0];
  try {
    for await (const f of framesOf(source, r.shots)) {
      if (!f) break;
      if (!w) { const k = FACE_SIZE / Math.max(f.displayWidth, f.displayHeight); [w, h] = [f.displayWidth * k, f.displayHeight * k]; }
      const px = reader.read(f, w, h);
      for (let k = 0, o = 0; k < N; k++, o += 4) { input[k] = px[o + 2]!; input[k + N] = px[o + 1]!; input[k + 2 * N] = px[o]!; }
      const out = await session.run({ [session.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, FACE_SIZE, FACE_SIZE]) });
      const found = decodeFaces(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.data as Float32Array])), 0.35);
      linker.add(i, found);
      if (found.length && i % 5 === 0) { const c = new OffscreenCanvas(FACE_SIZE, Math.ceil(h)); f.draw(c.getContext('2d')!, 0, 0, w, h); thumbs.set(i, { frame: i, bitmap: c }); if (thumbs.size > 60) for (const k of [...thumbs.keys()].filter((_, n) => n % 2)) thumbs.delete(k); }
      release(f);
      progress(++i, r.shots.length);
    }
  } finally { source.dispose(); }
  if (!i) throw new Failure('NO_MEDIA');
  const people = linker.finish(i, 4);
  const faces = [];
  for (const p of people) {
    const near = [...thumbs.values()].filter((t) => t.frame >= p.from && t.frame < p.from + p.boxes.length).sort((a, b) => Math.abs(a.frame - p.best) - Math.abs(b.frame - p.best))[0];
    let thumb = '';
    if (near) {
      const b = p.boxes[near.frame - p.from]!;
      const side = Math.max(b.w, b.h) * 1.5;
      const c = new OffscreenCanvas(72, 72);
      c.getContext('2d')!.drawImage(near.bitmap, b.x + b.w / 2 - side / 2, b.y + b.h / 2 - side / 2, side, side, 0, 0, 72, 72);
      const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer());
      thumb = `data:image/jpeg;base64,${btoa(String.fromCharCode(...bytes))}`;
    }
    faces.push({ thumb, score: p.score, boxes: p.boxes.map((b, k) => ({ t: r.shots[p.from + k]!.t, box: { x: b.x / w, y: b.y / h, w: b.w / w, h: b.h / h } })) });
  }
  post({ type: 'faces', faces });
}

/** Силуэт человека отдельным чёрно-белым роликом. */
async function person(r: Extract<VisionRequest, { type: 'person' }>): Promise<void> {
  const { ort, session, device } = await model(r.assets, 'person.onnx', true);
  const source = await open(r.source);
  try {
    const step = source.step || 1;
    const count = source.step ? Math.max(1, Math.round((r.to - r.from) / step)) : 1;
    const shots = Array.from({ length: count }, (_, i) => ({ t: i, seconds: r.from + (i + 0.5) * step }));
    let small: Reader | null = null;
    let big: Reader | null = null;
    let canvas: OffscreenCanvas | null = null;
    let paint: OffscreenCanvasRenderingContext2D | null = null;
    let output: Output<Mp4OutputFormat | WebMOutputFormat, BufferTarget> | null = null;
    let video: CanvasSource | null = null;
    type Held = { gray: Float32Array; matte: Float32Array; big: Float32Array };
    const held: Held[] = [];
    let n = 0;
    const write = async (h: Held, matte: Float32Array) => {
      const px = sharpen({ gray: h.gray, matte, w: small!.width, h: small!.height }, h.big, big!.width, big!.height);
      const image = paint!.createImageData(big!.width, big!.height);
      for (let i = 0, o = 0; i < px.length; i++, o += 4) { image.data[o] = image.data[o + 1] = image.data[o + 2] = px[i]!; image.data[o + 3] = 255; }
      paint!.putImageData(image, 0, 0);
      await video!.add(n * step, step);
      progress(++n, count);
    };
    for await (const f of framesOf(source, shots)) {
      if (!f) break;
      if (!small) {
        // Короткая сторона 512: на ней модель училась. Без видеокарты берём меньше, иначе ждать полчаса.
        const short = device === 'gpu' ? 512 : 320;
        const k = short / Math.min(f.displayWidth, f.displayHeight);
        const by = (v: number) => Math.max(32, Math.round((v * k) / 32) * 32);
        small = new Reader(by(f.displayWidth), by(f.displayHeight));
        const [w, h] = sized(f, 1280).map((v) => Math.max(2, Math.round(v / 2) * 2)) as [number, number];
        big = new Reader(w, h);
        canvas = new OffscreenCanvas(w, h);
        paint = canvas.getContext('2d', { willReadFrequently: true })!;
        const avc = await canEncodeVideo('avc', { width: w, height: h });
        output = new Output<Mp4OutputFormat | WebMOutputFormat, BufferTarget>({ format: avc ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(), target: new BufferTarget() });
        video = new CanvasSource(canvas, { codec: avc ? 'avc' : 'vp9', quality: new Quality({ bitrate: Math.round(w * h * 6) }), keyFrameInterval: 0.5 });
        output.addVideoTrack(video, { frameRate: 1 / step });
        await output.start();
      }
      const lum = (px: Uint8ClampedArray) => toGray(px, 1, px.length / 4).data.map((v) => v / 255);
      const px = small.read(f);
      const N = small.width * small.height;
      const input = new Float32Array(3 * N);
      for (let k = 0, o = 0; k < N; k++, o += 4) for (let c = 0; c < 3; c++) input[k + c * N] = px[o + c]! / 127.5 - 1;
      const gray = lum(px);
      const wide = lum(big!.read(f));
      release(f);
      const out = await session.run({ [session.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, small.height, small.width]) });
      const result = out[session.outputNames[0]!]!;
      held.push({ gray, big: wide, matte: Float32Array.from((await result.getData()) as Float32Array) });
      result.dispose();
      // Кадр уходит в файл, когда виден следующий: так ловится мигание.
      if (held.length === 2) await write(held[0]!, held[0]!.matte);
      if (held.length === 3) { const [a, b, c] = held as [Held, Held, Held]; b.matte = unflicker(a.matte, b.matte, c.matte); await write(b, b.matte); held.shift(); }
    }
    if (!output || !held.length) throw new Failure('NO_MEDIA');
    await write(held.at(-1)!, held.at(-1)!.matte);
    await output.finalize();
    const { buffer } = output.target;
    post({ type: 'person', file: new Blob([buffer!], { type: output.format instanceof Mp4OutputFormat ? 'video/mp4' : 'video/webm' }), from: r.from, device });
  } finally { source.dispose(); }
}

self.onmessage = async ({ data }: MessageEvent<VisionRequest>) => {
  try {
    if (data.type === 'track') await track(data);
    else if (data.type === 'points') await points(data);
    else if (data.type === 'camera') await camera(data);
    else if (data.type === 'faces') await faces(data);
    else await person(data);
  } catch (e) {
    console.error(e);
    post({ type: 'error', code: e instanceof Failure ? e.code : 'FAILED', message: e instanceof Error ? e.message : String(e) });
  }
};
