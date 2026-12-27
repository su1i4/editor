import { open } from 'node:fs/promises';
import { secondsToTicks, type AssetKind, type AssetMeta } from '@editor/schema';
import { input, run, ToolError } from './ffmpeg.js';
import { Rejected } from './reject.js';

type Raw = Record<string, unknown>;
type Stream = {
  index: number;
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  sample_aspect_ratio?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  field_order?: string;
  color_range?: string;
  color_space?: string;
  color_transfer?: string;
  color_primaries?: string;
  sample_rate?: string;
  channels?: number;
  bits_per_raw_sample?: string;
  nb_read_packets?: string;
  duration?: string;
  disposition?: Record<string, number>;
  tags?: Record<string, string>;
  side_data_list?: Raw[];
};
type Probe = { frames?: Stream[]; streams?: Stream[]; format?: { format_name?: string; duration?: string; bit_rate?: string; tags?: Record<string, string> } };

export type Media = {
  kind: AssetKind;
  meta: AssetMeta;
  seconds: number | null;
  videoIndex: number | null;
  audioIndex: number | null;
  pixelFormat: string;
  needs: { video: boolean; audio: boolean };
};

const MAX_SIDE = 16_384;
const MAX_PIXELS = 200e6;

export async function rawProbe(path: string, signal: AbortSignal, extra: string[] = []): Promise<Probe> {
  const out = await run('ffprobe', ['-v', 'error', ...extra, '-show_format', '-show_streams', '-of', 'json', ...input(path)], {
    signal,
    timeoutMs: 110_000,
  });
  return JSON.parse(out) as Probe;
}

/** Начало файла похоже на видео или звук: значит, это повреждённый файл, а не посторонний. */
async function looksLikeMedia(path: string): Promise<boolean> {
  const f = await open(path);
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(16), 0, 16, 0);
    const b = buffer.subarray(0, bytesRead);
    const text = b.toString('latin1');
    return (
      ['ftyp', 'moov', 'mdat', 'free', 'wide'].includes(text.slice(4, 8)) ||
      b.readUIntBE(0, Math.min(4, Math.max(1, bytesRead))) === 0x1a45dfa3 ||
      ['RIFF', 'fLaC', 'OggS', 'GIF8', '\x89PNG'].some((m) => text.startsWith(m)) ||
      text.startsWith('ID3') || text.startsWith('\xff\xd8\xff')
    );
  } finally {
    await f.close();
  }
}

export async function isHeic(path: string): Promise<boolean> {
  const f = await open(path);
  try {
    const { buffer } = await f.read(Buffer.alloc(12), 0, 12, 0);
    return /^ftyp(heic|heix|heim|heis|mif1|msf1|hevc)$/.test(buffer.toString('latin1', 4, 12));
  } finally {
    await f.close();
  }
}

export async function probe(path: string, signal: AbortSignal): Promise<Media> {
  let raw: Probe;
  try {
    raw = await rawProbe(path, signal);
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    throw new Rejected((await looksLikeMedia(path)) ? 'CORRUPT' : 'NOT_MEDIA', e.stderr.slice(-300));
  }
  const streams = raw.streams ?? [];
  const container = raw.format?.format_name ?? '';
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  if (!video && !audio) {
    throw new Rejected(streams.length ? 'EMPTY' : (await looksLikeMedia(path)) ? 'CORRUPT' : 'NOT_MEDIA');
  }

  const still = /_pipe$/.test(container) || (container === 'gif' && (await frameCount(path, signal)) <= 1);
  // Поворот фото лежит не в потоке, а в самом кадре.
  if (still && video) {
    const frame = (await rawProbe(path, signal, ['-select_streams', 'v:0', '-show_frames', '-read_intervals', '%+#1'])).frames?.[0];
    video.side_data_list ??= frame?.side_data_list;
  }
  const seconds = still ? null : positive(raw.format?.duration) ?? positive(video?.duration ?? audio?.duration);
  const kind: AssetKind = video ? (still ? 'image' : 'video') : 'audio';
  const tags = { ...raw.format?.tags, ...video?.tags };
  const camera = [tag(tags, 'com.apple.quicktime.make', 'make'), tag(tags, 'com.apple.quicktime.model', 'model')].filter(Boolean).join(' ');
  const created = tag(tags, 'com.apple.quicktime.creationdate', 'creation_time');
  const timecode = streams.map((s) => s.tags?.timecode).find(Boolean) ?? raw.format?.tags?.timecode;

  const meta: AssetMeta = {
    container,
    ...(seconds ? { duration: secondsToTicks(seconds) } : {}),
    ...(positive(raw.format?.bit_rate) ? { bitrate: Number(raw.format!.bit_rate) } : {}),
    ...(video ? { video: describeVideo(video, still) } : {}),
    ...(audio ? { audio: { codec: audio.codec_name ?? 'unknown', sampleRate: Number(audio.sample_rate) || 0, channels: audio.channels ?? 0 } } : {}),
    ...(timecode ? { timecode: timecode.slice(0, 20) } : {}),
    ...(camera ? { camera: camera.slice(0, 200) } : {}),
    ...(created && !Number.isNaN(Date.parse(created)) ? { createdAt: new Date(created).toISOString() } : {}),
  };
  return {
    kind, meta, seconds,
    videoIndex: video?.index ?? null,
    audioIndex: audio?.index ?? null,
    pixelFormat: video?.pix_fmt ?? '',
    needs: browserNeeds(kind, container, video, audio),
  };
}

async function frameCount(path: string, signal: AbortSignal): Promise<number> {
  const p = await rawProbe(path, signal, ['-count_packets', '-select_streams', 'v:0']);
  return Number(p.streams?.[0]?.nb_read_packets ?? 0);
}

const positive = (v: unknown): number | null => (Number(v) > 0 && Number.isFinite(Number(v)) ? Number(v) : null);
const tag = (tags: Record<string, string>, ...names: string[]) => names.map((n) => tags[n]).find(Boolean);

function ratio(v: string | undefined, sign = '/'): { num: number; den: number } | null {
  const [num = 0, den = 0] = (v ?? '').split(sign).map(Number);
  return num > 0 && den > 0 && Number.isInteger(num) && Number.isInteger(den) ? { num, den } : null;
}

function describeVideo(s: Stream, still: boolean): NonNullable<AssetMeta['video']> {
  if (!s.codec_name || s.codec_name === 'unknown' || s.codec_name === 'none') throw new Rejected('UNSUPPORTED_CODEC');
  if (!s.width || !s.height) throw new Rejected('CORRUPT', 'нет размера кадра');
  if (Math.max(s.width, s.height) > MAX_SIDE || s.width * s.height > MAX_PIXELS) throw new Rejected('TOO_LARGE_FRAME');

  const matrix = s.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation as number | undefined;
  const rotation = ((Math.round(-(matrix ?? 0) / 90) * 90) % 360 + 360) % 360;
  const sar = ratio(s.sample_aspect_ratio, ':') ?? { num: 1, den: 1 };
  const wide = Math.max(1, Math.round((s.width * sar.num) / sar.den));
  const [width, height] = rotation % 180 ? [s.height, wide] : [wide, s.height];

  const real = ratio(s.r_frame_rate);
  const average = ratio(s.avg_frame_rate);
  const fps = average ?? real;
  const pix = s.pix_fmt ?? '';
  const transfer = s.color_transfer;
  return {
    codec: s.codec_name,
    ...(s.profile ? { profile: String(s.profile) } : {}),
    width, height, rotation,
    ...(fps && !still ? { fps } : {}),
    variableFps: !still && !!real && !!average && Math.abs((real.num / real.den) / (average.num / average.den) - 1) > 0.01,
    bitDepth: Number(/p?(9|10|12|14|16)(le|be)$/.exec(pix)?.[1] ?? 8),
    alpha: /^(yuva|rgba|bgra|argb|abgr|gbrap|ya|pal8)/.test(pix) || s.tags?.alpha_mode === '1',
    interlaced: ['tt', 'bb', 'tb', 'bt'].includes(s.field_order ?? ''),
    ...(transfer === 'smpte2084' ? { hdr: 'pq' as const } : transfer === 'arib-std-b67' ? { hdr: 'hlg' as const } : {}),
    ...(s.color_primaries ? { primaries: s.color_primaries } : {}),
    ...(transfer ? { transfer } : {}),
    ...(s.color_space ? { matrix: s.color_space } : {}),
    ...(s.color_range ? { range: s.color_range === 'pc' ? ('full' as const) : ('limited' as const) } : {}),
  };
}

const WEB_VIDEO: Record<string, string[]> = {
  h264: ['yuv420p', 'yuvj420p'],
  hevc: ['yuv420p', 'yuvj420p', 'yuv420p10le'],
  vp8: ['yuv420p', 'yuva420p'],
  vp9: ['yuv420p', 'yuva420p'],
  av1: ['yuv420p', 'yuv420p10le'],
};

/** Что из исходника браузер прочитать не сможет. Для этого делается мезонин. */
function browserNeeds(kind: AssetKind, container: string, video?: Stream, audio?: Stream): Media['needs'] {
  if (kind === 'image') return { video: !/^(jpeg|png|webp|gif)/.test(container), audio: false };
  const box = /(^|,)(mov|mp4|matroska|webm|mp3|wav|flac|ogg|aac)(,|$)/.test(container);
  return {
    video: !!video && !(box && WEB_VIDEO[video.codec_name ?? '']?.includes(video.pix_fmt ?? '')),
    audio: !!audio && !(box && /^(aac|mp3|opus|vorbis|flac|pcm_(s16|s24|s32|f32|u8|s8).*)$/.test(audio.codec_name ?? '')),
  };
}
