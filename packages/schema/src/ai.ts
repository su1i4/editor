import { z } from 'zod';
import { AI_JOB_STATUSES } from './speech.js';
import type { Tick } from './time.js';

/** Договор об ИИ-помощнике между api, worker-agent, worker-ai и сайтом (разделы 14, 33–38 ТЗ). */

export const SHOTS_QUEUE = 'ai-shots';
export const DESCRIBE_QUEUE = 'ai-describe';
export const EMBED_QUEUE = 'ai-embed';
export const AGENT_QUEUE = 'agent';
export const FRAMES_QUEUE = 'frames';
export type RunJob = { runId: string };
export type FramesJob = { taskId: string };
/** Версия разбора. Подняли: файлы пересчитаются при следующей подготовке. */
export const SHOTS_VERSION = 1;
/** multilingual-e5-small. Другая модель: другая длина и новая миграция. */
export const VECTOR_SIZE = 384;

// ---------- режим и настройки (AS-01, AS-02) ----------

/** off: «Без ИИ», с него начинает каждый. auto появится на этапе 7Б. */
export const AI_MODES = ['off', 'assist'] as const;
export type AiMode = (typeof AI_MODES)[number];
/** fast: малая модель. careful: основная, дороже. */
export const AI_QUALITIES = ['fast', 'careful'] as const;
export type AiQuality = (typeof AI_QUALITIES)[number];
/** Кредиты за просьбу: 1 кредит это цент нашей себестоимости (раздел 38). */
export const RUN_PRICE: Record<AiQuality, number> = { fast: 3, careful: 40 };
/** Разбор: 10 кредитов за час материала. */
export const preparePrice = (duration: Tick): number => Math.max(1, Math.ceil((duration / 240_000 / 3600) * 10));

export const AI_ROLES = ['small', 'main', 'vision'] as const;
export type AiRole = (typeof AI_ROLES)[number];

export const aiStateSchema = z.object({
  mode: z.enum(AI_MODES),
  quality: z.enum(AI_QUALITIES),
  /** Владелец пространства скрыл все кнопки с ИИ. */
  hidden: z.boolean(),
  /** Работает ли помощник: запущен worker-agent и у него есть ключ. */
  available: z.boolean(),
  /** Кто получает расшифровку, описания и кадры: основной поставщик и запасной. */
  vendors: z.array(z.string()),
  credits: z.number(),
  /** Предел кредитов пространства в месяц, null: без предела. */
  monthlyCap: z.number().nullable(),
  spentThisMonth: z.number(),
});
export type AiState = z.infer<typeof aiStateSchema>;
export const setAiModeSchema = z.object({ mode: z.enum(AI_MODES).optional(), quality: z.enum(AI_QUALITIES).optional() });

export const aiSettingsSchema = z.object({ hidden: z.boolean(), monthlyCap: z.int().min(0).max(1_000_000).nullable() });
export type AiSettings = z.infer<typeof aiSettingsSchema>;

// ---------- разбор материала (раздел 35) ----------

export const SEGMENT_KINDS = ['phrase', 'shot', 'sound'] as const;
export type SegmentKind = (typeof SEGMENT_KINDS)[number];
export const SHOT_SIZES = ['wide', 'medium', 'close', 'detail', 'screen'] as const;
export const SOUND_KINDS = ['speech', 'music', 'noise', 'silence'] as const;
export type SoundKind = (typeof SOUND_KINDS)[number];

/** Лицо в плане: время от начала файла и рамка в долях кадра. */
export const facePointSchema = z.tuple([z.int(), z.number(), z.number(), z.number(), z.number()]);
export const shotMetaSchema = z.object({
  /** Почему такая оценка: резкость, свет, тряска, всё от 0 до 1. */
  sharp: z.number().optional(), light: z.number().optional(), steady: z.number().optional(), motion: z.number().optional(),
  /** Самое заметное лицо по ходу плана. */
  faces: z.array(facePointSchema).optional(), people: z.int().optional(),
  /** false: край плана не склейка, а деление длинного плана. */
  cut: z.boolean().optional(),
  frames: z.array(z.string()).optional(),
  who: z.string().optional(), action: z.string().optional(), place: z.string().optional(), size: z.enum(SHOT_SIZES).optional(), sign: z.string().optional(),
  /** Описание не вышло дважды. */
  undescribed: z.boolean().optional(),
});
export type ShotMeta = z.infer<typeof shotMetaSchema>;
export const phraseMetaSchema = z.object({ speaker: z.int(), words: z.tuple([z.int(), z.int()]) });
export const soundMetaSchema = z.object({ kind: z.enum(SOUND_KINDS), db: z.number() });

/** Ответ малой модели на один план. Не прошёл схему дважды: план остаётся без описания. */
export const shotNoteSchema = z.object({
  shot: z.int(), who: z.string().max(200), action: z.string().max(300), place: z.string().max(200), size: z.enum(SHOT_SIZES), sign: z.string().max(300).describe('Текст в кадре дословно, пусто: текста нет.'),
});
export type ShotNote = z.infer<typeof shotNoteSchema>;

export const segmentSchema = z.object({
  id: z.string(), assetId: z.string(), kind: z.enum(SEGMENT_KINDS), from: z.number(), to: z.number(), text: z.string(), quality: z.number().nullable(),
  /** Подписанная ссылка на кадр плана. */
  thumb: z.string().nullable(),
});
export type Segment = z.infer<typeof segmentSchema>;
export const searchSchema = z.object({ query: z.string().trim().min(1).max(300), kinds: z.array(z.enum(SEGMENT_KINDS)).min(1).max(3).default(['phrase', 'shot']), limit: z.int().min(1).max(50).default(20) });
export const foundSchema = z.object({
  /** false: искали только по словам, сервис поиска по смыслу не отвечает. */
  byMeaning: z.boolean(),
  results: z.array(segmentSchema),
});
export type Found = z.infer<typeof foundSchema>;

/** Насколько файл готов для помощника. */
export const materialSchema = z.object({ assetId: z.string(), speech: z.boolean(), shots: z.boolean(), described: z.boolean(), duration: z.number() });
export type Material = z.infer<typeof materialSchema>;
export const PREPARE_ERRORS = ['NO_PICTURE', 'PROVIDER_OFF', 'PROVIDER_FAILED', 'SHOTS_FAILED'] as const;
export const prepareJobSchema = z.object({ id: z.string(), type: z.enum(['shots', 'describe']), assetId: z.string(), status: z.enum(AI_JOB_STATUSES), progress: z.number(), error: z.enum(PREPARE_ERRORS).nullable(), createdAt: z.string() });
export type PrepareJob = z.infer<typeof prepareJobSchema>;
export const materialStateSchema = z.object({ available: z.boolean(), describes: z.boolean(), files: z.array(materialSchema), jobs: z.array(prepareJobSchema) });
export type MaterialState = z.infer<typeof materialStateSchema>;
export const prepareSchema = z.object({ assetIds: z.array(z.uuid()).min(1).max(200), describe: z.boolean().default(true) });
export type Prepare = z.input<typeof prepareSchema>;
/** Планы файлов проекта: склейки для TL-24 и лица для CL-30. */
export const shotsSchema = z.array(z.object({ assetId: z.string(), from: z.number(), to: z.number(), cut: z.boolean(), faces: z.array(facePointSchema) }));
export type Shots = z.infer<typeof shotsSchema>;

// ---------- просьба и её ход (раздел 33) ----------

export const RUN_STATUSES = ['queued', 'running', 'waiting', 'ready', 'accepted', 'failed', 'canceled'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const openRun = (s: RunStatus) => s === 'queued' || s === 'running' || s === 'waiting';
/** question: вопрос по делу. price: нужна большая цена. job: ждём расшифровку или разбор. provider: поставщик недоступен. */
export const WAIT_REASONS = ['question', 'price', 'job', 'provider'] as const;
export const RUN_ERRORS = ['LIMIT', 'STUCK', 'PROVIDER_FAILED', 'PROVIDER_OFF', 'ACCESS_LOST', 'DOCUMENT_LOST', 'REVOKED', 'FAILED'] as const;
export type RunError = (typeof RUN_ERRORS)[number];

/** Как в DocumentStore вкладки: повтор даёт тот же документ. */
export const opSchema = z.object({ id: z.string().max(80), args: z.unknown(), seed: z.string().min(1).max(80) });
export type AgentOp = z.infer<typeof opSchema>;
/** Кусок исходника, который после правки больше не слышно и не видно (AS-15). */
export const droppedSchema = z.object({ mediaRefId: z.string(), from: z.number(), to: z.number(), /** Где он стоял на таймлайне. */ at: z.number(), text: z.string(), picture: z.boolean(), sound: z.boolean() });
export type Dropped = z.infer<typeof droppedSchema>;
export const changesSchema = z.object({ added: z.number(), removed: z.number(), changed: z.number(), /** На сколько ролик стал длиннее, тики. */ length: z.number(), /** Первое место правки. */ at: z.number().nullable() });
export type Changes = z.infer<typeof changesSchema>;
export const batchSchema = z.object({
  runId: z.string(), label: z.string(), sequenceId: z.string(), baseVersion: z.number(), ops: z.array(opSchema),
  /** small: применяется сразу. big: сначала «до» и «после» (AS-12, AS-13). */
  size: z.enum(['small', 'big']), changes: changesSchema, dropped: z.array(droppedSchema),
  /** Какие клипы правка трогает и где они стояли (printOf). У вкладки вышло иначе: проект изменился, правку пересчитывают. */
  print: z.string(),
});
export type OpBatch = z.infer<typeof batchSchema>;

export const questionSchema = z.object({ text: z.string(), options: z.array(z.string()).max(4), /** Для price: сколько кредитов. */ credits: z.number().optional() });
export type RunQuestion = z.infer<typeof questionSchema>;
/** Место, на которое ссылается ответ. */
export const runPlaceSchema = z.object({ kind: z.enum(['timeline', 'source']), at: z.number(), to: z.number().optional(), mediaRefId: z.string().optional(), label: z.string() });
export type RunPlace = z.infer<typeof runPlaceSchema>;
export const runResultSchema = z.object({
  text: z.string(), places: z.array(runPlaceSchema), batch: batchSchema.nullable(),
  /** Что помощник принял сам и на что посмотреть глазами. */
  assumptions: z.array(z.string()), weak: z.array(z.string()),
  /** Что не прошло проверку и не исправилось. Тексты лежат в export.checks. */
  problems: z.array(z.object({ key: z.string(), at: z.number().nullable(), values: z.record(z.string(), z.union([z.string(), z.number()])) })),
  /** Правило на будущее, которое помощник предлагает запомнить (AS-19). */
  remember: z.string().nullable(),
});
export type RunResult = z.infer<typeof runResultSchema>;
export const runSchema = z.object({
  id: z.string(), threadId: z.string(), status: z.enum(RUN_STATUSES), wait: z.enum(WAIT_REASONS).nullable(), text: z.string(),
  /** Что делает прямо сейчас: имя инструмента. */
  doing: z.string().nullable(), steps: z.number(), question: questionSchema.nullable(), result: runResultSchema.nullable(),
  error: z.enum(RUN_ERRORS).nullable(), credits: z.number(), quality: z.enum(AI_QUALITIES), createdAt: z.string(),
  /** Что человек сделал с правкой. */
  accepted: z.enum(['here', 'version', 'no']).nullable(),
});
export type Run = z.infer<typeof runSchema>;

export const rangeSchema = z.object({ from: z.int().min(0), to: z.int().min(0) });
/** К чему относится просьба (AS-10): выделение, плейхед, отрезок I–O. */
export const focusSchema = z.object({
  sequenceId: z.string().max(64), selection: z.array(z.string().max(64)).max(2000), playhead: z.int().min(0), range: rangeSchema.nullable(),
  /** Клипы, которые в этой задаче трогать нельзя (AS-18). */
  protect: z.array(z.string().max(64)).max(2000).default([]),
});
export type Focus = z.input<typeof focusSchema>;
export const createRunSchema = z.object({
  /** Задаёт вкладка: повтор запроса не запустит и не спишет второй раз. */
  id: z.uuid(), threadId: z.uuid(), text: z.string().trim().min(1).max(4000), baseVersion: z.int().min(1), focus: focusSchema, quality: z.enum(AI_QUALITIES), credits: z.int().min(0),
});
export type CreateRun = z.input<typeof createRunSchema>;
export const answerSchema = z.object({ text: z.string().trim().min(1).max(1000) });
export const acceptSchema = z.object({ how: z.enum(['here', 'version', 'no']) });

export const threadSchema = z.object({ id: z.string(), title: z.string(), createdAt: z.string() });
export type AiThread = z.infer<typeof threadSchema>;

// ---------- правила на будущее (AS-19) ----------

export const MEMORY_SCOPES = ['user', 'project', 'workspace'] as const;
export const MEMORY_LIMIT = 50;
export const memorySchema = z.object({ id: z.string(), scope: z.enum(MEMORY_SCOPES), text: z.string(), createdAt: z.string() });
export type Memory = z.infer<typeof memorySchema>;
export const addMemorySchema = z.object({ scope: z.enum(MEMORY_SCOPES), projectId: z.uuid().optional(), text: z.string().trim().min(1).max(300) }).refine((m) => m.scope !== 'project' || m.projectId, { path: ['projectId'] });
