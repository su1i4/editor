import { appendFile, statfs, writeFile } from 'node:fs/promises';
import { freemem, loadavg } from 'node:os';
import path from 'node:path';
import { defaultExport, EXPORT_FORMATS, frameDuration, resolveExport, ticksToSeconds, type ExportError, type ProjectDoc, type ResolvedExport } from '@editor/schema';
import { openBridge } from './bridge.js';
import { PageError, RenderPage, type BrowserOptions } from './browser.js';
import type { Chunk } from './contract.js';
import { audioArgs, pixelFormat, TAG709, videoArgs } from './encode.js';
import { run, start, write, type Running } from './process.js';

/** Причина, которую повтор не исправит. */
export class RenderRejected extends Error {
  constructor(readonly code: ExportError, message: string) {
    super(message);
  }
}
const FINAL = new Set<string>(['MEDIA_MISSING', 'MEDIA_UNREADABLE', 'FONT_MISSING']);

const CHUNK_SECONDS = 15;
const TRIES = 3;

export type RenderInput = {
  document: ProjectDoc;
  sequenceId: string;
  from: number;
  to: number;
  settings: ResolvedExport;
  sources: Record<string, { image: boolean; color?: number[] }>;
  sourceUrl: (id: string) => Promise<string | null>;
  luts: string[];
  lut: (id: string) => Promise<string | null>;
  font: (key: string) => Promise<Buffer | null>;
  dir: string;
  browser: BrowserOptions;
  signal: AbortSignal;
  onProgress: (v: number) => void;
  log: (line: string) => void;
};

/** Рисует ролик кусками, склеивает и проверяет. Возвращает путь к готовому файлу. */
export async function render(o: RenderInput): Promise<string> {
  const { settings: s, dir, signal } = o;
  const f = EXPORT_FORMATS[s.format];
  const total = Math.max(1, Math.ceil((o.to - o.from) / frameDuration(s.fps) - 1e-6));
  const size = Math.max(1, Math.round((CHUNK_SECONDS * s.fps.num) / s.fps.den));
  const chunks: Chunk[] = [];
  for (let first = 0; first < total; first += size) chunks.push({ index: chunks.length, first, count: Math.min(size, total - first) });
  // WebM округляет метки до миллисекунды, поэтому куски MP4 держим в MP4 с точной шкалой.
  const ext = f.ext === 'mp4' ? 'mp4' : 'mkv';
  const fps = `${s.fps.num}/${s.fps.den}`;
  const piece = (c: Chunk) => path.join(dir, `${c.index}.${ext}`);
  const soundFile = path.join(dir, 'sound.raw');

  let current: { chunk: number; ffmpeg: Running | null } | null = null;
  let drawn = 0;
  const bridge = await openBridge({
    task: { document: o.document, sequenceId: o.sequenceId, from: o.from, to: o.to, settings: s, sources: o.sources, luts: o.luts },
    lut: o.lut,
    font: o.font,
    sourceUrl: o.sourceUrl,
    async frame(index, data, format, stride) {
      if (current?.chunk !== index) throw new Error('кадр из старого куска');
      current.ffmpeg ??= start('ffmpeg', [
        '-hide_banner', '-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', format, '-video_size', `${stride / 4}x${s.height}`, '-framerate', fps, '-i', 'pipe:0',
        '-vf', `crop=${s.width}:${s.height}:0:0,scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=${pixelFormat(s)},${TAG709}`,
        ...videoArgs(s), ...(ext === 'mp4' ? ['-video_track_timescale', String(s.fps.num)] : []), piece(chunks[index]!),
      ], signal);
      await write(current.ffmpeg.stdin, data, current.ffmpeg);
      o.onProgress((++drawn / total) * 0.95);
    },
    sound: (data) => appendFile(soundFile, data),
  });

  let page: RenderPage | null = null;
  const abort = () => void page?.close();
  signal.addEventListener('abort', abort);
  /** Подробности сбоя одной записью: что рисовали, чем, сколько было памяти и что сказал Chrome. */
  const trouble = async (name: string, n: number, e: unknown, p: RenderPage | null) => `${name}, попытка ${n} из ${TRIES}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}\n${JSON.stringify({
    settings: s, frames: { done: drawn, total }, where: e instanceof PageError ? e.where : undefined, error: e instanceof PageError ? [e.code, e.message] : e instanceof Error ? e.stack : String(e),
    ...(p ? await p.story() : {}), machine: { freeMb: Math.round(freemem() / 2 ** 20), load: loadavg().map((x) => Math.round(x * 100) / 100), nodeMb: Math.round(process.memoryUsage().rss / 2 ** 20), diskFreeMb: await statfs(dir).then((d) => Math.round((d.bavail * d.bsize) / 2 ** 20), () => null) },
  }, null, 1)}`;
  /** Сбой одного куска повторяет только его, с новым браузером. */
  const attempt = async (name: string, f: (p: RenderPage) => Promise<void>) => {
    for (let n = 1; ; n++) {
      signal.throwIfAborted();
      try {
        page ??= await RenderPage.open(bridge.url, o.browser);
        return await f(page);
      } catch (e) {
        signal.throwIfAborted();
        o.log(await trouble(name, n, e, page));
        await page?.close();
        page = null;
        if (e instanceof PageError && FINAL.has(e.code)) throw new RenderRejected(e.code as ExportError, e.message);
        if (n >= TRIES) throw e;
      }
    }
  };

  try {
    if (s.sound) {
      await attempt('звук', async (p) => {
        await writeFile(soundFile, '');
        await p.sound();
      });
    }
    for (const c of chunks) {
      const before = drawn;
      await attempt(`кусок ${c.index + 1} из ${chunks.length}`, async (p) => {
        drawn = before;
        const mine = (current = { chunk: c.index, ffmpeg: null });
        try {
          await p.frames(c);
          const ffmpeg = (mine as { ffmpeg: Running | null }).ffmpeg!;
          ffmpeg.stdin.end();
          await ffmpeg.done;
        } catch (e) {
          (mine as { ffmpeg: Running | null }).ffmpeg?.stdin.destroy();
          throw e;
        } finally {
          current = null;
        }
      });
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await (page as RenderPage | null)?.close();
    bridge.close();
  }

  const list = path.join(dir, 'list.txt');
  await writeFile(list, chunks.map((c) => `file '${c.index}.${ext}'`).join('\n'));
  const out = path.join(dir, `out.${f.ext}`);
  await run('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list,
    ...(s.sound ? ['-f', 'f32le', '-ar', '48000', '-ac', o.document.sequences[o.sequenceId]!.audio.layout === '5.1' ? '6' : '2', '-i', soundFile, '-map', '0:v', '-map', '1:a', ...audioArgs(s)] : []),
    '-c:v', 'copy', ...(s.format === 'hevc' ? ['-tag:v', 'hvc1'] : []), ...(f.ext === 'mp4' ? ['-video_track_timescale', String(s.fps.num), '-movflags', '+faststart'] : []), out,
  ], signal);
  await verify(out, total, ticksToSeconds(o.to - o.from), s, signal);
  return out;
}

export type StillsInput = Pick<RenderInput, 'document' | 'sequenceId' | 'sources' | 'sourceUrl' | 'luts' | 'lut' | 'font' | 'dir' | 'browser' | 'signal'> & { ticks: number[] };
/** Отдельные кадры секвенции, 360 точек по короткой стороне. Рисует их тот же движок, что и экспорт. */
export async function renderStills(o: StillsInput): Promise<string[]> {
  const seq = o.document.sequences[o.sequenceId]!;
  const k = 360 / Math.min(seq.width, seq.height);
  const even = (v: number) => Math.max(2, Math.round((v * k) / 2) * 2);
  const settings = resolveExport(defaultExport({ format: 'h264', width: even(seq.width), height: even(seq.height), sound: false }), seq);
  const step = frameDuration(settings.fps);
  const end = Math.max(step, ...Object.values(seq.items).map((i) => i.start + i.duration));
  const at = o.ticks.map((t) => Math.min(Math.max(0, Math.ceil(end / step) - 1), Math.floor(t / step + 1e-6)));
  const files = at.map((_, n) => path.join(o.dir, `still-${n}.jpg`));
  const bridge = await openBridge({
    task: { document: o.document, sequenceId: o.sequenceId, from: 0, to: end, settings, sources: o.sources, luts: o.luts }, lut: o.lut, font: o.font, sourceUrl: o.sourceUrl,
    async frame(index, data, format, stride) {
      const p = start('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', format, '-video_size', `${stride / 4}x${settings.height}`, '-i', 'pipe:0', '-vf', `crop=${settings.width}:${settings.height}:0:0`, '-frames:v', '1', '-q:v', '4', files[index]!], o.signal);
      await write(p.stdin, data, p);
      p.stdin.end();
      await p.done;
    },
    sound: async () => {},
  });
  let page: RenderPage | null = null;
  const abort = () => void page?.close();
  o.signal.addEventListener('abort', abort);
  try {
    page = await RenderPage.open(bridge.url, o.browser);
    for (const [index, first] of at.entries()) { o.signal.throwIfAborted(); await page.frames({ index, first, count: 1 }); }
    return files;
  } finally {
    o.signal.removeEventListener('abort', abort);
    await page?.close();
    bridge.close();
  }
}

async function verify(file: string, frames: number, seconds: number, s: ResolvedExport, signal: AbortSignal): Promise<void> {
  const probe = JSON.parse(await run('ffprobe', ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_type,width,height,nb_read_packets,duration:format=duration', '-of', 'json', file], signal)) as {
    streams: { codec_type: string; width?: number; height?: number; nb_read_packets: string }[];
    format: { duration: string };
  };
  const video = probe.streams.find((x) => x.codec_type === 'video');
  const problem =
    !video ? 'нет видео'
    : Number(video.nb_read_packets) !== frames ? `кадров ${video.nb_read_packets} вместо ${frames}`
    : video.width !== s.width || video.height !== s.height ? `размер ${video.width}×${video.height}`
    : s.sound && !probe.streams.some((x) => x.codec_type === 'audio') ? 'нет звука'
    : Math.abs(Number(probe.format.duration) - seconds) > 0.2 ? `длина ${probe.format.duration} с вместо ${seconds}`
    : null;
  if (problem) throw new RenderRejected('VERIFY_FAILED', problem);
}
