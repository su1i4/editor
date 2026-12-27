import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { guessTag, secondsToTicks, type AssetKind, type AssetMeta, type DerivativeKind, type SpriteInfo } from '@editor/schema';
import type { Storage } from '@editor/storage';
import { ffmpeg, input, run, ToolError } from './ffmpeg.js';
import { isHeic, probe, rawProbe, type Media } from './probe.js';
import { Rejected } from './reject.js';
import { buildWaveform, WAVE_RATE } from './waveform.js';

export type Sink = {
  described(kind: AssetKind, meta: AssetMeta, sha256: string): Promise<void>;
  derivative(kind: DerivativeKind, key: string, size: number, meta: object | null): Promise<void>;
  progress(value: number): void;
};

const HOUR = 3600_000;
const PROXY_SIDE = 1280;
const POSTER_SIDE = 640;
const SPRITE_SIDE = 160;
const SPRITE_MAX = 100;
const SPRITE_COLUMNS = 10;
/** Звук начинается в нуле вместе с картинкой, дыры в записи заполняются тишиной. */
const AUDIO_SYNC = 'aresample=async=1000:first_pts=0';
const BT709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
/** То же самое прямо в кадрах: FFmpeg 8 берёт метку оттуда, а параметры выхода пропускает. */
const TAG709 = 'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709';

export async function processAsset(o: {
  storage: Storage;
  prefix: string;
  size: number;
  dir: string;
  signal: AbortSignal;
  sink: Sink;
}): Promise<void> {
  const { storage, prefix, dir, signal, sink } = o;
  const file = (name: string) => path.join(dir, name);
  let source = file('original');

  const sha256 = await download(storage, `${prefix}original`, source, o.size, signal, (p) => sink.progress(p * 0.1));

  const heic = await isHeic(source);
  let heicSize: number | null = null;
  if (heic) {
    source = await convertHeic(source, file('converted'), signal);
    heicSize = (await stat(source)).size;
  }
  const media = await probe(source, signal);
  if (heic) media.meta.container = 'heic';
  await sink.described(media.kind, media.meta, sha256);

  const timeoutMs = Math.min(6 * HOUR, Math.max(HOUR / 6, (media.seconds ?? 0) * 3000));
  const tool = { signal, timeoutMs };
  const save = async (kind: DerivativeKind, name: string, type: string, meta: object | null = null) => {
    const size = await storage.uploadFile(prefix + name, file(name), type);
    await sink.derivative(kind, prefix + name, size, meta);
  };

  if (media.kind === 'image') {
    await decoding(ffmpeg([...stillInput(source), '-frames:v', '1', '-vf', fit(media, PROXY_SIDE), '-c:v', 'libwebp', '-quality', '85', file('proxy.webp')], tool));
    await save('proxy', 'proxy.webp', 'image/webp');
    await ffmpeg([...stillInput(source), '-frames:v', '1', '-vf', fit(media, POSTER_SIDE), '-c:v', 'libwebp', '-quality', '80', file('poster.webp')], tool);
    await save('poster', 'poster.webp', 'image/webp');
    if (heic) {
      await sink.derivative('mezzanine', prefix + 'mezzanine.jpg', heicSize!, null);
      await storage.uploadFile(prefix + 'mezzanine.jpg', source, 'image/jpeg');
    } else if (media.needs.video) {
      await ffmpeg([...stillInput(source), '-frames:v', '1', ...(TURN[media.meta.video!.rotation] ? ['-vf', TURN[media.meta.video!.rotation]!] : []), '-c:v', 'png', file('mezzanine.png')], tool);
      await save('mezzanine', 'mezzanine.png', 'image/png');
    }
    return;
  }

  const mezzanine = media.needs.video || media.needs.audio;
  const proxyShare = mezzanine ? 0.4 : 0.7;
  const at = (base: number, share: number) => (s: number) =>
    media.seconds && sink.progress(base + Math.min(1, s / media.seconds) * share);

  const proxyName = media.kind === 'video' ? 'proxy.mp4' : 'proxy.m4a';
  await decoding(ffmpeg([...input(source), ...proxyArgs(media), file(proxyName)], tool, at(0.1, proxyShare)));
  const proxy = await checkProxy(file(proxyName), media.kind, signal);
  await correctDuration(media, proxy.seconds, () => sink.described(media.kind, media.meta, sha256));
  await save('proxy', proxyName, media.kind === 'video' ? 'video/mp4' : 'audio/mp4');

  if (media.kind === 'video') {
    await poster(file(proxyName), file('poster.jpg'), proxy.seconds, tool);
    await save('poster', 'poster.jpg', 'image/jpeg');
    const info = await sprite(file(proxyName), file('sprite.jpg'), proxy, tool);
    await save('sprite', 'sprite.jpg', 'image/jpeg', info);
  }
  if (media.audioIndex !== null) {
    let ok = false;
    await run('ffmpeg', [
      '-hide_banner', '-nostdin', '-v', 'error', ...input(source),
      '-map', `0:${media.audioIndex}`, '-af', AUDIO_SYNC, '-ac', '1', '-ar', String(WAVE_RATE), '-f', 's16le', 'pipe:1',
    ], { ...tool, consume: async (out) => { ok = await buildWaveform(out, file('wave.bin')); } });
    if (ok) await save('waveform', 'wave.bin', 'application/octet-stream');
  }
  if (mezzanine) {
    const name = media.kind === 'video' ? 'mezzanine.mp4' : 'mezzanine.m4a';
    await ffmpeg([...input(source), ...mezzanineArgs(media), file(name)], tool, at(0.55, 0.4));
    await save('mezzanine', name, media.kind === 'video' ? 'video/mp4' : 'audio/mp4');
  }
}

/** Скачиваем один раз и по пути считаем хеш: браузеру на слово не верим. */
async function download(storage: Storage, key: string, to: string, size: number, signal: AbortSignal, onProgress: (p: number) => void): Promise<string> {
  const hash = createHash('sha256');
  let got = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _, done) {
      hash.update(chunk);
      got += chunk.length;
      onProgress(got / size);
      done(got > size ? new Rejected('SIZE_MISMATCH') : null, chunk);
    },
  });
  await pipeline(await storage.read(key, signal), meter, createWriteStream(to), { signal });
  if (got !== size) throw new Error(`Скачалось ${got} из ${size} байт`);
  return hash.digest('hex');
}

/** Ошибка первого же декодирования говорит о файле, а не о нас. */
async function decoding<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    // Код null: процесс убили снаружи, например из-за нехватки памяти. Это повод повторить.
    if (e.exitCode === null) throw e;
    const unsupported = /decoder .*not found|no decoder|could not find codec|unknown decoder|not supported/i.test(e.stderr);
    throw new Rejected(unsupported ? 'UNSUPPORTED_CODEC' : 'CORRUPT', e.stderr.slice(-300));
  }
}

async function convertHeic(from: string, to: string, signal: AbortSignal): Promise<string> {
  if ((await stat(from)).size > 200 * 1024 * 1024) throw new Rejected('TOO_LARGE_FRAME');
  const script = fileURLToPath(new URL('./heic.js', import.meta.url));
  const tool = { signal, timeoutMs: 120_000 };
  let size: { width: number; height: number };
  try {
    size = JSON.parse(await run(process.execPath, ['--max-old-space-size=1024', script, from, `${to}.rgba`], tool));
  } catch (e) {
    if (e instanceof ToolError) throw new Rejected('CORRUPT', e.stderr.slice(-300));
    throw e;
  }
  await ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${size.width}x${size.height}`, '-i', `file:${to}.rgba`, '-q:v', '2', '-pix_fmt', 'yuvj444p', '-f', 'image2', '-update', '1', to], tool);
  return to;
}

// ---------- команды ----------

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Вписать длинную сторону. Поворот FFmpeg применяет сам, пропорции пикселя выравниваем здесь. */
function box(m: Media, side: number): [number, number] {
  const { width, height } = m.meta.video!;
  const k = Math.min(1, side / Math.max(width, height));
  return [even(width * k), even(height * k)];
}
/** У фото поворот записан в EXIF, и разные версии FFmpeg применяют его по-разному. Поэтому поворачиваем сами. */
const stillInput = (path: string) => ['-noautorotate', ...input(path)];
const TURN: Record<number, string> = { 90: 'transpose=clock', 180: 'hflip,vflip', 270: 'transpose=cclock' };
const fit = (m: Media, side: number) => `${TURN[m.meta.video!.rotation] ? `${TURN[m.meta.video!.rotation]},` : ''}scale=${box(m, side).join(':')}:flags=lanczos,setsar=1`;

/** HDR без преобразования тонов выглядит блёклым, а с iPhone почти всё видео в HLG. */
const TONEMAP =
  'zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv';

function proxyArgs(m: Media): string[] {
  const audio = m.audioIndex === null ? [] : ['-map', `0:${m.audioIndex}`, '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000', '-af', AUDIO_SYNC];
  if (m.kind === 'audio') return ['-vn', ...audio, '-movflags', '+faststart'];
  const v = m.meta.video!;
  const [w, h] = box(m, PROXY_SIDE);
  const filters = [
    ...(v.interlaced ? ['yadif=deint=interlaced'] : []),
    `scale=${w}:${h}:flags=bicubic${v.hdr ? '' : `${v.matrix ? '' : `:in_color_matrix=${guessTag(v)}`}:out_color_matrix=bt709:out_range=tv`}`,
    ...(v.hdr ? [TONEMAP] : []),
    'setsar=1', 'format=yuv420p', TAG709,
  ];
  return [
    '-map', `0:${m.videoIndex}`, '-vf', filters.join(','),
    '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-crf', '23', '-maxrate', '6M', '-bufsize', '12M',
    // Ключевой кадр каждые полсекунды и без B-кадров: перемотка попадает в кадр быстро.
    '-bf', '0', '-g', '9999', '-sc_threshold', '0', '-force_key_frames', 'expr:gte(t,n_forced*0.5)',
    // Шкала равна тикам проекта, поэтому время кадров не округляется.
    '-video_track_timescale', '240000', '-fps_mode', 'vfr', ...BT709,
    ...audio, '-max_muxing_queue_size', '4096', '-movflags', '+faststart',
  ];
}

function mezzanineArgs(m: Media): string[] {
  const audio =
    m.audioIndex === null ? []
      : m.kind === 'video' && !m.needs.audio ? ['-map', `0:${m.audioIndex}`, '-c:a', 'copy']
        : ['-map', `0:${m.audioIndex}`, '-c:a', 'aac', '-b:a', '320k'];
  if (m.kind === 'audio') return ['-vn', ...audio, '-movflags', '+faststart'];
  const v = m.meta.video!;
  const common = ['-map', `0:${m.videoIndex}`, '-movflags', '+faststart', '-max_muxing_queue_size', '4096', ...audio];
  if (!m.needs.video) return ['-c:v', 'copy', ...common];
  const deep = v.bitDepth > 8;
  const filters = [
    ...(v.interlaced ? ['yadif=deint=interlaced'] : []),
    `scale=${even(v.width)}:${even(v.height)}:flags=lanczos`, 'setsar=1', `format=${deep ? 'yuv420p10le' : 'yuv420p'}`,
  ];
  return [
    '-vf', filters.join(','),
    ...(deep
      ? ['-c:v', 'libx265', '-preset', 'fast', '-crf', '14', '-tag:v', 'hvc1', '-x265-params', 'log-level=error']
      : ['-c:v', 'libx264', '-preset', 'fast', '-profile:v', 'high', '-crf', '14']),
    '-g', '9999', '-force_key_frames', 'expr:gte(t,n_forced)', '-video_track_timescale', '240000', '-fps_mode', 'vfr',
    ...common,
  ];
}

type ProxyInfo = { seconds: number; width: number; height: number };

async function checkProxy(file: string, kind: AssetKind, signal: AbortSignal): Promise<ProxyInfo> {
  const p = await rawProbe(file, signal);
  const stream = p.streams?.find((s) => s.codec_type === (kind === 'video' ? 'video' : 'audio'));
  const seconds = Number(stream?.duration ?? p.format?.duration);
  // FFmpeg может завершиться успешно и не раскодировать ни одного кадра.
  if (!stream || !(seconds > 0)) throw new Rejected('CORRUPT', 'ни одного кадра');
  return { seconds, width: stream.width ?? 0, height: stream.height ?? 0 };
}

/** У записей из браузера длины в файле нет, а обрезанный файл обещает больше, чем в нём есть. */
async function correctDuration(m: Media, real: number, report: () => Promise<void>): Promise<void> {
  if (m.seconds !== null && real > m.seconds - 0.5) return;
  m.seconds = real;
  m.meta.duration = secondsToTicks(real);
  await report();
}

type Tool = { signal: AbortSignal; timeoutMs: number };

function poster(proxy: string, to: string, seconds: number, tool: Tool): Promise<string> {
  const scale = `scale=${POSTER_SIDE}:${POSTER_SIDE}:force_original_aspect_ratio=decrease:force_divisible_by=2`;
  // В коротком ролике после перемотки может не остаться ни одного кадра.
  const at = seconds < 2 ? 0 : Math.min(1, seconds / 10);
  return ffmpeg(['-ss', String(at), ...input(proxy), '-frames:v', '1', '-vf', scale, '-q:v', '4', '-f', 'image2', '-update', '1', to], tool);
}

async function sprite(proxy: string, to: string, p: ProxyInfo, tool: Tool): Promise<SpriteInfo> {
  const count = Math.min(SPRITE_MAX, Math.max(1, Math.ceil(p.seconds)));
  const k = SPRITE_SIDE / Math.max(p.width, p.height);
  const [width, height] = [even(p.width * k), even(p.height * k)];
  const columns = Math.min(SPRITE_COLUMNS, count);
  const rows = Math.ceil(count / columns);
  // Каждая ячейка показывает первый кадр своего отрезка, поэтому кадров всегда ровно столько, сколько ячеек.
  const step = p.seconds / count;
  const pick = `select='isnan(prev_selected_t)+gte(t,selected_n*${step.toFixed(6)})'`;
  await ffmpeg([...input(proxy), '-an', '-vf', `${pick},scale=${width}:${height},tile=${columns}x${rows}`, '-frames:v', '1', '-fps_mode', 'vfr', '-q:v', '5', '-f', 'image2', '-update', '1', to], tool);
  return { columns, rows, count, width, height };
}
