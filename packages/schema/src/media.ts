import { z } from 'zod';

/** Договор о медиа между api, воркером и web. */

export const ASSET_KINDS = ['video', 'audio', 'image'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const ASSET_STATUSES = ['uploading', 'queued', 'processing', 'ready', 'failed'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/** Почему файл отклонён. У каждого кода есть текст на всех языках интерфейса. */
export const ASSET_ERRORS = [
  'NOT_MEDIA', 'CORRUPT', 'UNSUPPORTED_CODEC', 'EMPTY', 'TOO_LARGE_FRAME', 'SIZE_MISMATCH', 'PROCESSING_FAILED',
] as const;
export type AssetError = (typeof ASSET_ERRORS)[number];

export const DERIVATIVE_KINDS = ['proxy', 'poster', 'sprite', 'waveform', 'mezzanine'] as const;
export type DerivativeKind = (typeof DERIVATIVE_KINDS)[number];

export const spriteSchema = z.object({
  columns: z.int().positive(),
  rows: z.int().positive(),
  count: z.int().positive(),
  width: z.int().positive(),
  height: z.int().positive(),
});
export type SpriteInfo = z.infer<typeof spriteSchema>;

const rational = z.object({ num: z.int().positive(), den: z.int().positive() });
export const assetMetaSchema = z.object({
  container: z.string(),
  /** Тики. У картинок нет. */
  duration: z.int().optional(),
  bitrate: z.int().optional(),
  video: z
    .object({
      codec: z.string(),
      profile: z.string().optional(),
      /** Уже с учётом поворота и пропорций пикселя. */
      width: z.int(),
      height: z.int(),
      rotation: z.int(),
      fps: rational.optional(),
      variableFps: z.boolean(),
      bitDepth: z.int(),
      alpha: z.boolean(),
      interlaced: z.boolean(),
      hdr: z.enum(['pq', 'hlg']).optional(),
      primaries: z.string().optional(),
      transfer: z.string().optional(),
      matrix: z.string().optional(),
      range: z.enum(['full', 'limited']).optional(),
    })
    .optional(),
  audio: z.object({ codec: z.string(), sampleRate: z.int(), channels: z.int() }).optional(),
  timecode: z.string().optional(),
  camera: z.string().optional(),
  createdAt: z.string().optional(),
});
export type AssetMeta = z.infer<typeof assetMetaSchema>;

export const assetSchema = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number(),
  kind: z.enum(ASSET_KINDS).nullable(),
  status: z.enum(ASSET_STATUSES),
  error: z.enum(ASSET_ERRORS).nullable(),
  /** 0..1, пока идёт обработка. */
  progress: z.number().nullable(),
  meta: assetMetaSchema.nullable(),
  posterUrl: z.string().nullable(),
  sprite: spriteSchema.extend({ url: z.string() }).nullable(),
  hasProxy: z.boolean(),
  /** Ссылки живут не меньше получаса. null: выгрузка ещё не кончилась. */
  urls: z.lazy(() => assetUrlsSchema).nullable(),
});
export type Asset = z.infer<typeof assetSchema>;

export const assetUrlsSchema = z.object({
  original: z.string(),
  proxy: z.string().nullable(),
  waveform: z.string().nullable(),
  mezzanine: z.string().nullable(),
});

export const usageSchema = z.object({ used: z.number(), limit: z.number(), fileLimit: z.number() });
export type Usage = z.infer<typeof usageSchema>;

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
export const createUploadSchema = z.object({
  name: z.string().min(1).max(500).refine((s) => !s.includes('\0')),
  size: z.int().positive(),
  /** Быстрый отпечаток: размер и три куска файла. По нему находим вероятный дубликат и прерванную выгрузку. */
  fingerprint: hex64,
  /** Полный хеш. Его считают, только когда отпечаток уже встречался. */
  sha256: hex64.optional(),
});

export const uploadStateSchema = z.object({
  assetId: z.string(),
  size: z.number(),
  partSize: z.int().positive(),
  /** Номера частей, которые уже лежат в хранилище целиком. */
  uploaded: z.array(z.int()),
});
export type UploadState = z.infer<typeof uploadStateSchema>;

export const createUploadResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('upload'), upload: uploadStateSchema }),
  /** Похожий файл есть. Пришлите полный sha256, чтобы проверить точно. */
  z.object({ kind: z.literal('confirm') }),
  z.object({ kind: z.literal('duplicate'), asset: assetSchema }),
]);

export const signPartsSchema = z.object({ parts: z.array(z.int().min(1).max(10_000)).min(1).max(50) });
export const signedPartsSchema = z.array(z.object({ part: z.int(), url: z.string() }));

export const PART_SIZE = 16 * 1024 * 1024;
export const MAX_PARTS = 10_000;
/** Части равные, кроме последней: этого требует R2. */
export const partSizeFor = (size: number): number =>
  Math.max(PART_SIZE, Math.ceil(size / MAX_PARTS / 1024 / 1024) * 1024 * 1024);
export const partCount = (size: number, partSize: number): number => Math.ceil(size / partSize);
export const partLength = (size: number, partSize: number, part: number): number =>
  Math.min(partSize, size - (part - 1) * partSize);

// ---------- очередь ----------

export const MEDIA_QUEUE = 'media';
export type MediaJob = { jobId: string };

// ---------- волна ----------

/**
 * Файл волны: "EWF1", затем uint32 LE: частота, число уровней, и для каждого уровня
 * сэмплов в столбике и число столбиков. Дальше int16 LE: мин, макс, RMS на каждый столбик, уровни подряд.
 */
export const WAVEFORM_LEVELS = [256, 2048, 16_384] as const;
export type Waveform = { sampleRate: number; levels: { samplesPerBucket: number; count: number; data: Int16Array }[] };

export function parseWaveform(buffer: ArrayBuffer): Waveform {
  const v = new DataView(buffer);
  if (v.byteLength < 12 || v.getUint32(0, false) !== 0x45574631) throw new Error('Это не файл волны');
  const n = v.getUint32(8, true);
  let at = 12 + n * 8;
  return {
    sampleRate: v.getUint32(4, true),
    levels: Array.from({ length: n }, (_, i) => {
      const samplesPerBucket = v.getUint32(12 + i * 8, true);
      const count = v.getUint32(16 + i * 8, true);
      const data = new Int16Array(buffer, at, count * 3);
      at += count * 6;
      return { samplesPerBucket, count, data };
    }),
  };
}
