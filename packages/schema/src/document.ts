import { z } from 'zod';
import { TICKS_PER_SECOND } from './time.js';
import { CHANNEL_MODES, FADE_SHAPES, SOUND_ROLES } from './sound.js';
import { captionStyleSchema, graphicSchema, shapeSchema, textSchema } from './title.js';

/** Формат проекта, раздел 20 ТЗ. Меняешь форму документа: подними версию и допиши миграцию. */
export const SCHEMA_VERSION = 1;

const id = z.string().min(1).max(64);
const tick = z.int();
const rational = z.object({ num: z.int().positive(), den: z.int().positive() });

const handle = z.object({ x: z.number(), y: z.number() });
const animatable = <T extends z.ZodType>(value: T) =>
  z.object({
    value,
    keys: z
      .array(
        z.object({
          t: tick,
          v: value,
          interp: z.enum(['linear', 'hold', 'bezier']),
          in: handle.optional(),
          out: handle.optional(),
        }),
      )
      .optional(),
  });
const num = animatable(z.number());

export const BLEND_MODES = [
  'normal', 'dissolve',
  'darken', 'multiply', 'color-burn', 'linear-burn', 'darker-color',
  'lighten', 'screen', 'color-dodge', 'linear-dodge', 'lighter-color',
  'overlay', 'soft-light', 'hard-light', 'vivid-light', 'linear-light', 'pin-light', 'hard-mix',
  'difference', 'exclusion', 'subtract', 'divide',
  'hue', 'saturation', 'color', 'luminosity',
] as const;

/** Что повторяет маска: место; ещё масштаб и поворот; ещё перспективу. */
export const TRACK_MODES = ['position', 'similarity', 'perspective'] as const;
export type TrackMode = (typeof TRACK_MODES)[number];

export const motionSchema = z.object({
  /** Доли кадра: 0.5, 0.5 = середина. Не зависят от разрешения секвенции. */
  x: num,
  y: num,
  scaleX: num,
  scaleY: num,
  rotation: num,
  anchorX: num,
  anchorY: num,
  crop: z.object({ left: num, right: num, top: num, bottom: num, feather: num }),
  fit: z.enum(['fit', 'fill', 'stretch']),
});

/** Незнакомый type не ошибка: эффект сохраняется как есть и показывается заглушкой. */
export const effectSchema = z.object({
  id,
  type: z.string().min(1).max(100),
  version: z.int().positive(),
  enabled: z.boolean(),
  /** Сила эффекта, 0..1. Нет: полная. */
  amount: num.optional(),
  params: z.record(z.string(), animatable(z.unknown())),
  maskIds: z.array(id),
  seed: z.int(),
});

export const maskSchema = z.object({
  id,
  kind: z.enum(['rectangle', 'ellipse', 'linear', 'path']),
  mode: z.enum(['add', 'subtract', 'intersect']),
  inverted: z.boolean(),
  opacity: num,
  feather: num,
  expansion: num,
  params: z.record(z.string(), animatable(z.unknown())),
  /**
   * Трекинг (MK-05): маска нарисована на одном кадре, а quad говорит, куда на каждом кадре уехали углы box.
   * Числа в долях клипа, углы по часовой от левого верхнего.
   */
  track: z.object({ mode: z.enum(TRACK_MODES), box: z.tuple([z.number(), z.number(), z.number(), z.number()]), quad: animatable(z.array(z.number()).length(8)) }).optional(),
});

/** Точечный трекинг (MK-06): x и y каждой точки подряд, в долях клипа. */
export const trackerSchema = z.object({ id, name: z.string().max(100), points: animatable(z.array(z.number()).min(2).max(8)) });

const share = z.number().min(0).max(1);
/** Как камера двигалась между соседними кадрами файла: сдвиг, поворот и масштаб подряд, в стотысячных. Меры в высотах кадра, от середины. */
export const analysisSchema = z.object({ id, mediaRefId: id, from: z.number().min(0), step: z.number().positive(), aspect: z.number().positive(), data: z.array(z.int()).max(400_000) });

/** Цветокоррекция целиком: эффекты группы «Цвет» и маски, которые принадлежат только им. */
const gradeSchema = z.object({ effects: z.array(effectSchema).max(50), masks: z.array(maskSchema).max(32) });
export const MAX_GRADES = 10;
export const MAX_STILLS = 100;

export const itemSchema = z.object({
  id,
  trackId: id,
  kind: z.enum(['media', 'sequence', 'text', 'shape', 'adjustment', 'caption', 'multicam']),
  start: tick,
  duration: tick,
  sourceIn: tick,
  mediaRefId: id.optional(),
  sequenceId: id.optional(),
  angleId: id.optional(),
  enabled: z.boolean(),
  linkId: id.optional(),
  groupId: id.optional(),
  time: z.object({
    curve: num,
    reverse: z.boolean(),
    interpolation: z.enum(['nearest', 'blend', 'flow']),
    /** Высота голоса не меняется вместе со скоростью. Нет: не меняется. */
    keepPitch: z.boolean().optional(),
  }),
  motion: motionSchema,
  opacity: num,
  blend: z.enum(BLEND_MODES),
  effects: z.array(effectSchema),
  masks: z.array(maskSchema),
  /** Найденные точки, к которым привязывают титры, картинки и эффекты. */
  trackers: z.array(trackerSchema).max(16).optional(),
  /** Стабилизация (CL-07). analysis: разбор движения камеры в doc.analyses. */
  stabilize: z.object({
    analysis: id, mode: z.enum(['smooth', 'tripod']),
    /** 0..1: насколько плавно. */
    strength: share,
    /** Сколько самое большее можно приблизить, чтобы спрятать края. 0.3: на треть. */
    crop: share,
    edges: z.enum(['zoom', 'show']),
    /** Доля кадра, за которую камера успевает прочитать матрицу: правит «желе». */
    rolling: share,
  }).optional(),
  /** Форму клипа задаёт другая дорожка (CL-09). Сама она при этом не видна. */
  matte: z.object({ trackId: id, by: z.enum(['alpha', 'luma']), inverted: z.boolean() }).optional(),
  audio: z.object({
    gain: num, pan: num, fadeIn: tick, fadeOut: tick,
    fadeInShape: z.enum(FADE_SHAPES).optional(), fadeOutShape: z.enum(FADE_SHAPES).optional(),
    channels: z.enum(CHANNEL_MODES).optional(),
    /** Высота в полутонах, скорость при этом та же. */
    pitch: z.number().min(-24).max(24).optional(),
    /** Что это за звук (AU-20). */
    role: z.enum(SOUND_ROLES).optional(),
  }).optional(),
  text: textSchema.optional(),
  shape: shapeSchema.optional(),
  /** Оформление и анимация титра или фигуры. */
  graphic: graphicSchema.optional(),
  /** Версии цветокоррекции (CC-21). Включённая живёт в effects, у неё здесь только имя. */
  grades: z.object({ active: id, list: z.array(gradeSchema.extend({ id, name: z.string().max(100) })).min(1).max(MAX_GRADES) }).optional(),
  caption: z.object({
    content: z.string(), language: z.string(), speaker: z.string().optional(),
    /** Когда звучит каждое слово content, от начала реплики. Число пар равно числу слов, иначе их не учитывают. */
    words: z.array(z.tuple([z.int(), z.int()])).max(2000).optional(),
    /** Номера выделенных слов (TX-23). */
    keys: z.array(z.int().min(0)).max(200).optional(),
  }).optional(),
});

/** Как ведёт себя ручка микшера во время игры: читает, пишет всегда, пишет пока держат, пишет с касания до остановки (AU-06). */
export const AUTOMATION_MODES = ['read', 'write', 'touch', 'latch'] as const;
export type AutomationMode = (typeof AUTOMATION_MODES)[number];
/** Полоса микшера (AU-05): у дорожки, субмикса и мастера она одна и та же. Время ключей: тики секвенции. */
export const stripSchema = z.object({
  gain: num, pan: num,
  /** 5.1: 0 спереди, 1 сзади; доля центра; громкость баса в сабвуфере. */
  depth: num.optional(), center: num.optional(), lfe: num.optional(),
  /** До ручки громкости. */
  effects: z.array(effectSchema).max(50),
  sends: z.array(z.object({ to: id, gain: num, /** До ручки громкости дорожки. */ pre: z.boolean() })).max(16),
  /** Субмикс. Нет: сразу в мастер. */
  out: id.optional(),
  mode: z.enum(AUTOMATION_MODES).optional(),
});
export const busSchema = stripSchema.extend({ id, name: z.string().max(200), muted: z.boolean() });
export const MAX_BUSES = 16;

export const trackSchema = z.object({
  id,
  kind: z.enum(['video', 'audio', 'caption']),
  name: z.string().max(200),
  locked: z.boolean(),
  syncLock: z.boolean(),
  muted: z.boolean(),
  solo: z.boolean(),
  hidden: z.boolean(),
  /** У дорожки субтитров: язык и вид. */
  language: z.string().max(20).optional(),
  captions: captionStyleSchema.optional(),
  /** У звуковой дорожки. Нет: ручка на нуле, обработки нет. */
  mix: stripSchema.optional(),
});

export const transitionSchema = z.object({
  id,
  type: z.string().min(1).max(100),
  trackId: id,
  fromItemId: id.optional(),
  toItemId: id.optional(),
  start: tick,
  duration: tick,
  params: z.record(z.string(), animatable(z.unknown())),
  seed: z.int().optional(),
});

export const markerSchema = z.object({
  id,
  at: tick,
  duration: tick,
  name: z.string().max(200),
  color: z.string().max(32),
  kind: z.enum(['note', 'task', 'chapter', 'beat']),
  note: z.string().max(5000),
});

export const sequenceSchema = z.object({
  id,
  name: z.string().min(1).max(200),
  width: z.int().min(16).max(8192),
  height: z.int().min(16).max(8192),
  fps: rational,
  color: z.object({ working: z.enum(['rec709-linear', 'acescct']), output: z.string() }),
  audio: z.object({ sampleRate: z.literal(48_000), layout: z.enum(['stereo', '5.1']) }),
  trackOrder: z.array(id),
  tracks: z.record(id, trackSchema),
  /** Плоско, со ссылкой на trackId: так правки двух людей сливаются без конфликтов. */
  items: z.record(id, itemSchema),
  transitions: z.record(id, transitionSchema),
  markers: z.record(id, markerSchema),
  buses: z.record(id, busSchema).optional(),
  master: stripSchema.optional(),
  linkedTo: z.object({ sequenceId: id, overrides: z.array(z.string()) }).optional(),
});

export const mediaRefSchema = z.object({
  id,
  assetId: id,
  kind: z.enum(['video', 'audio', 'image']).optional(),
  binId: id.optional(),
  name: z.string().max(500),
  /** Есть ли звук: от этого зависит, создаст ли вставка клип на аудиодорожке. */
  hasAudio: z.boolean().optional(),
  /** Длина исходника. У картинок её нет. */
  duration: tick.optional(),
  /** Дубль записи с микрофона: у дублей одного места общий group (AU-07). head: место в файле, которое звучало на тике at. */
  take: z.object({ group: id, n: z.int().positive(), at: tick, head: tick }).optional(),
  /** Служебный файл: вырезанный силуэт человека (MK-10). В медиатеке не показан. */
  matteOf: id.optional(),
  /** Как зовут говорящих этого файла, по номеру из расшифровки. Имена вписывает человек. */
  voices: z.array(z.string().max(200)).max(100).optional(),
  interpretation: z.object({ fps: rational.optional(), colorSpace: z.string().optional() }),
});

export const projectDocSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  sequenceOrder: z.array(id),
  sequences: z.record(id, sequenceSchema),
  bins: z.record(id, z.object({ id, name: z.string().max(200), parentId: id.optional(), color: z.string().optional() })),
  mediaRefs: z.record(id, mediaRefSchema),
  /** Галерея: сохранённые кадры с цветокоррекцией (CC-19). thumb: маленькая картинка в data-адресе. */
  stills: z.record(id, gradeSchema.extend({ id, at: z.int(), name: z.string().max(100), thumb: z.string().max(30_000).refine((s) => /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]*$/.test(s)) })).optional(),
  /** Разборы движения камеры для стабилизации. Лежат отдельно от клипов, чтобы правка клипа не таскала их с собой. */
  analyses: z.record(id, analysisSchema).optional(),
  styles: z.record(id, z.object({ id, name: z.string().max(200), props: z.record(z.string(), z.unknown()) })),
});

export type ProjectDoc = z.infer<typeof projectDocSchema>;
export type Sequence = z.infer<typeof sequenceSchema>;
export type Track = z.infer<typeof trackSchema>;
export type Item = z.infer<typeof itemSchema>;
export type Effect = z.infer<typeof effectSchema>;
export type Mask = z.infer<typeof maskSchema>;
export type Strip = z.infer<typeof stripSchema>;
export type Bus = z.infer<typeof busSchema>;
export type Tracker = z.infer<typeof trackerSchema>;
export type Motion = z.infer<typeof motionSchema>;
export type Marker = z.infer<typeof markerSchema>;
export type Transition = z.infer<typeof transitionSchema>;
export type MediaRef = z.infer<typeof mediaRefSchema>;
export type Analysis = z.infer<typeof analysisSchema>;
export type Still = NonNullable<ProjectDoc['stills']>[string];
export type Bin = ProjectDoc['bins'][string];

// ---------- пресеты ----------

export const FRAME_RATES = {
  '23.976': { num: 24_000, den: 1001 },
  '24': { num: 24, den: 1 },
  '25': { num: 25, den: 1 },
  '29.97': { num: 30_000, den: 1001 },
  '30': { num: 30, den: 1 },
  '50': { num: 50, den: 1 },
  '59.94': { num: 60_000, den: 1001 },
  '60': { num: 60, den: 1 },
} as const;
export type FrameRateKey = keyof typeof FRAME_RATES;
export const FRAME_RATE_KEYS = Object.keys(FRAME_RATES).sort((a, b) => Number(a) - Number(b)) as FrameRateKey[];

export const SEQUENCE_PRESETS = {
  youtube1080: { width: 1920, height: 1080 },
  youtube4k: { width: 3840, height: 2160 },
  vertical: { width: 1080, height: 1920 },
  square: { width: 1080, height: 1080 },
  portrait: { width: 1080, height: 1350 },
  cinema: { width: 2048, height: 858 },
} as const;
export type PresetKey = keyof typeof SEQUENCE_PRESETS;
export const PRESET_KEYS = Object.keys(SEQUENCE_PRESETS) as [PresetKey, ...PresetKey[]];

const newId = () => globalThis.crypto.randomUUID();

export function createProjectDoc(options: {
  sequenceName: string;
  preset: PresetKey;
  frameRate: FrameRateKey;
}): ProjectDoc {
  const track = (kind: Track['kind'], name: string): Track => ({
    id: newId(), kind, name, locked: false, syncLock: true, muted: false, solo: false, hidden: false,
  });
  const tracks = [track('video', 'V1'), track('video', 'V2'), track('video', 'V3'), track('audio', 'A1'), track('audio', 'A2')];
  const sequence: Sequence = {
    id: newId(),
    name: options.sequenceName,
    ...SEQUENCE_PRESETS[options.preset],
    fps: { ...FRAME_RATES[options.frameRate] },
    color: { working: 'rec709-linear', output: 'srgb' },
    audio: { sampleRate: 48_000, layout: 'stereo' },
    trackOrder: tracks.map((t) => t.id),
    tracks: Object.fromEntries(tracks.map((t) => [t.id, t])),
    items: {},
    transitions: {},
    markers: {},
  };
  return {
    schemaVersion: SCHEMA_VERSION,
    sequenceOrder: [sequence.id],
    sequences: { [sequence.id]: sequence },
    bins: {},
    mediaRefs: {},
    styles: {},
  };
}

/** Краткие данные для списка проектов, чтобы не читать весь документ. */
export function summarize(doc: ProjectDoc) {
  const first = doc.sequences[doc.sequenceOrder[0] ?? ''];
  const end = first ? Math.max(0, ...Object.values(first.items).map((i) => i.start + i.duration)) : 0;
  return {
    width: first?.width ?? 1920,
    height: first?.height ?? 1080,
    fps: first ? first.fps.num / first.fps.den : 30,
    seconds: end / TICKS_PER_SECOND,
    sequences: doc.sequenceOrder.length,
  };
}
export type ProjectSummary = ReturnType<typeof summarize>;
