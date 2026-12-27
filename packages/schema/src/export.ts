import { z } from 'zod';
import type { Rational } from './time.js';

/** Экспорт, раздел 16 ТЗ: форматы, настройки, пресеты и договор о заданиях. */

export const EXPORT_FORMATS = {
  h264: { kind: 'video', ext: 'mp4', mime: 'video/mp4', video: 'avc', audio: 'aac', server: true, alpha: false, factor: 1 },
  hevc: { kind: 'video', ext: 'mp4', mime: 'video/mp4', video: 'hevc', audio: 'aac', server: true, alpha: false, factor: 0.6 },
  av1: { kind: 'video', ext: 'mp4', mime: 'video/mp4', video: 'av1', audio: 'aac', server: true, alpha: false, factor: 0.5 },
  vp9: { kind: 'video', ext: 'webm', mime: 'video/webm', video: 'vp9', audio: 'opus', server: true, alpha: true, factor: 0.65 },
  'av1-webm': { kind: 'video', ext: 'webm', mime: 'video/webm', video: 'av1', audio: 'opus', server: true, alpha: false, factor: 0.5 },
  gif: { kind: 'animation', ext: 'gif', mime: 'image/gif', video: null, audio: null, server: false, alpha: true, factor: 0 },
  webp: { kind: 'animation', ext: 'webp', mime: 'image/webp', video: null, audio: null, server: false, alpha: true, factor: 0 },
  mp3: { kind: 'audio', ext: 'mp3', mime: 'audio/mpeg', video: null, audio: 'mp3', server: false, alpha: false, factor: 0 },
  aac: { kind: 'audio', ext: 'm4a', mime: 'audio/mp4', video: null, audio: 'aac', server: false, alpha: false, factor: 0 },
  wav: { kind: 'audio', ext: 'wav', mime: 'audio/wav', video: null, audio: 'pcm-s24', server: false, alpha: false, factor: 0 },
  flac: { kind: 'audio', ext: 'flac', mime: 'audio/flac', video: null, audio: 'flac', server: false, alpha: false, factor: 0 },
} as const;
export type ExportFormat = keyof typeof EXPORT_FORMATS;
export const EXPORT_FORMAT_KEYS = Object.keys(EXPORT_FORMATS) as [ExportFormat, ...ExportFormat[]];

const side = z.int().min(16).max(8192).refine((n) => n % 2 === 0, 'сторона должна быть чётной');
const rational = z.object({ num: z.int().positive().max(1_000_000), den: z.int().positive().max(1_000_000) })
  .refine((r) => r.num / r.den >= 1 && r.num / r.den <= 120);

export const QUALITIES = ['low', 'medium', 'high', 'max'] as const;
export const exportSettingsSchema = z.object({
  format: z.enum(EXPORT_FORMAT_KEYS),
  /** null: как в секвенции. */
  width: side.nullable().default(null),
  height: side.nullable().default(null),
  fps: rational.nullable().default(null),
  /** Другие пропорции: поля по краям или обрезка. */
  fit: z.enum(['fit', 'fill']).default('fit'),
  rate: z.enum(['quality', 'vbr', 'cbr']).default('quality'),
  quality: z.enum(QUALITIES).default('high'),
  /** Мбит/с, для vbr и cbr. */
  mbps: z.number().min(0.1).max(400).default(12),
  profile: z.enum(['auto', 'baseline', 'main', 'high']).default('auto'),
  /** Секунд между ключевыми кадрами. */
  gop: z.number().min(0.25).max(20).default(2),
  sound: z.boolean().default(true),
  audioKbps: z.int().min(32).max(512).default(192),
  /** Звук каждой дорожки отдельным файлом. */
  stems: z.boolean().default(false),
  /** Субтитры прямо на картинке. Иначе их отдают отдельным файлом. */
  captions: z.boolean().default(true),
  alpha: z.boolean().default(false),
  loop: z.boolean().default(true),
  colors: z.int().min(8).max(256).default(256),
});
export type ExportSettings = z.infer<typeof exportSettingsSchema>;
export type ResolvedExport = ExportSettings & { width: number; height: number; fps: Rational };

export const defaultExport = (patch: Partial<ExportSettings> & { format: ExportFormat }): ExportSettings => exportSettingsSchema.parse(patch);

const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);
export function resolveExport(s: ExportSettings, seq: { width: number; height: number; fps: Rational }): ResolvedExport {
  const height = s.height ?? (s.width ? (s.width * seq.height) / seq.width : seq.height);
  const width = s.width ?? (s.height ? (s.height * seq.width) / seq.height : seq.width);
  return { ...s, width: even(width), height: even(height), fps: s.fps ?? seq.fps, alpha: s.alpha && EXPORT_FORMATS[s.format].alpha };
}

/** Бит на пиксель для H.264. Остальным кодекам нужно меньше. */
const BITS = { low: 0.05, medium: 0.09, high: 0.15, max: 0.28 } as const;
export function videoBitrate(s: ResolvedExport): number {
  if (s.rate !== 'quality') return Math.round(s.mbps * 1e6);
  // Соседние кадры при высокой частоте похожи, поэтому битрейт растёт медленнее, чем fps.
  const fps = 30 * (s.fps.num / s.fps.den / 30) ** 0.6;
  return Math.max(200_000, Math.round(s.width * s.height * fps * BITS[s.quality] * EXPORT_FORMATS[s.format].factor));
}

/** Примерный размер в байтах. null: заранее не угадать, размер анимации зависит от картинки. */
export function estimateSize(s: ResolvedExport, seconds: number): number | null {
  const f = EXPORT_FORMATS[s.format];
  if (f.kind === 'animation') return null;
  const audio = s.format === 'wav' ? 48_000 * 2 * 24 : s.format === 'flac' ? 48_000 * 2 * 13 : s.audioKbps * 1000;
  return Math.round(((f.kind === 'video' ? videoBitrate(s) + (s.sound ? audio : 0) : audio) * seconds) / 8);
}

/** Готовые наборы. Названия площадок одинаковы на всех языках, остальное переводит клиент. */
export const EXPORT_PRESETS = {
  youtube1080: defaultExport({ format: 'h264', height: 1080, width: 1920, audioKbps: 320 }),
  youtube4k: defaultExport({ format: 'h264', width: 3840, height: 2160, audioKbps: 320 }),
  vertical: defaultExport({ format: 'h264', width: 1080, height: 1920, fit: 'fill' }),
  square: defaultExport({ format: 'h264', width: 1080, height: 1080, fit: 'fill' }),
  messenger: defaultExport({ format: 'h264', height: 720, quality: 'low', audioKbps: 128 }),
  compact: defaultExport({ format: 'hevc', quality: 'medium' }),
  site: defaultExport({ format: 'vp9', height: 720, quality: 'medium', audioKbps: 128 }),
  gif: defaultExport({ format: 'gif', height: 360, fps: { num: 15, den: 1 } }),
  mp3: defaultExport({ format: 'mp3', audioKbps: 320 }),
  wav: defaultExport({ format: 'wav' }),
} as const satisfies Record<string, ExportSettings>;
export type ExportPresetKey = keyof typeof EXPORT_PRESETS;
export const EXPORT_PRESET_KEYS = Object.keys(EXPORT_PRESETS) as ExportPresetKey[];

const line = (max: number) => z.string().trim().min(1).max(max).refine((s) => !s.includes('\0'));
const date = z.iso.datetime();

export const createPresetSchema = z.object({ name: line(100), shared: z.boolean().default(false), settings: exportSettingsSchema });
export const presetSchema = z.object({ id: z.string(), name: z.string(), shared: z.boolean(), mine: z.boolean(), settings: exportSettingsSchema });
export type ExportPreset = z.infer<typeof presetSchema>;

// ---------- задания ----------

export const RENDER_QUEUE = 'render';
export type RenderJob = { exportId: string };

export const EXPORT_STATUSES = ['queued', 'running', 'done', 'failed', 'canceled'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];
/** У каждого кода есть текст на всех языках. */
export const EXPORT_ERRORS = ['MEDIA_MISSING', 'MEDIA_UNREADABLE', 'FONT_MISSING', 'ENCODER_MISSING', 'NO_GPU', 'NO_SPACE', 'VERIFY_FAILED', 'INTERRUPTED', 'RENDER_FAILED'] as const;
export type ExportError = (typeof EXPORT_ERRORS)[number];

export const createExportSchema = z
  .object({
    id: z.uuid(),
    runner: z.enum(['browser', 'server']),
    name: line(200),
    /** С какой версии документа. Сервер берёт документ сам, присланному не верит. */
    version: z.int().positive(),
    sequenceId: z.string().min(1).max(64),
    from: z.int().min(0),
    to: z.int().positive(),
    settings: exportSettingsSchema,
  })
  .refine((e) => e.to > e.from && e.to - e.from <= 12 * 3600 * 240_000, { path: ['to'] })
  .refine((e) => e.runner === 'browser' || EXPORT_FORMATS[e.settings.format].server, { path: ['settings', 'format'] });
export type CreateExport = z.input<typeof createExportSchema>;

/** Чем браузер сообщает о своём экспорте. */
export const reportExportSchema = z.object({
  status: z.enum(['running', 'done', 'failed', 'canceled']),
  progress: z.number().min(0).max(1).default(0),
  size: z.int().positive().optional(),
  error: z.enum(EXPORT_ERRORS).optional(),
});

export const exportSchema = z.object({
  id: z.string(),
  runner: z.enum(['browser', 'server']),
  name: z.string(),
  status: z.enum(EXPORT_STATUSES),
  progress: z.number(),
  error: z.enum(EXPORT_ERRORS).nullable(),
  size: z.number().nullable(),
  version: z.int(),
  sequenceId: z.string(),
  from: z.int(),
  to: z.int(),
  settings: exportSettingsSchema,
  author: z.string().nullable(),
  createdAt: date,
  finishedAt: date.nullable(),
  /** Файл лежит в хранилище и его можно скачать. */
  hasFile: z.boolean(),
});
export type ExportRecord = z.infer<typeof exportSchema>;
export const exportUrlSchema = z.object({ url: z.string() });

/** Имя файла, которое примут Windows, macOS и Linux. */
export const fileNameOf = (name: string, format: ExportFormat): string =>
  `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 150) || 'video'}.${EXPORT_FORMATS[format].ext}`;
