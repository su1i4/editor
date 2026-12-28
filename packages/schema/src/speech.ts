import { z } from 'zod';
import type { Tick } from './time.js';

/** Договор о речи между api, worker-ai и сайтом (TX-20, AI-01). */

export const SPEECH_QUEUE = 'ai-speech';
export type SpeechJob = { jobId: string };

export const SPEECH_LANGUAGES = ['ru', 'ky', 'en'] as const;
export type SpeechLanguage = (typeof SPEECH_LANGUAGES)[number];
/** own: модель на нашем сервере, звук никуда не уходит. scribe: ElevenLabs, внешний поставщик. */
export const SPEECH_PROVIDERS = ['own', 'scribe'] as const;
export type SpeechProvider = (typeof SPEECH_PROVIDERS)[number];
/** Почему расшифровка не вышла. Тексты лежат в speech.errors. */
export const SPEECH_ERRORS = ['NO_SPEECH', 'NO_AUDIO', 'TOO_LONG', 'PROVIDER_OFF', 'PROVIDER_DENIED', 'PROVIDER_FAILED', 'SPEECH_FAILED'] as const;
export type SpeechError = (typeof SPEECH_ERRORS)[number];

export const AI_JOB_STATUSES = ['queued', 'running', 'done', 'failed', 'canceled'] as const;
export const createAiJobSchema = z.object({
  type: z.literal('speech'),
  assetIds: z.array(z.uuid()).min(1).max(200),
  language: z.enum(['auto', ...SPEECH_LANGUAGES]).default('auto'),
  provider: z.enum(SPEECH_PROVIDERS).default('own'),
  speakers: z.boolean().default(true),
});
export type CreateAiJob = z.input<typeof createAiJobSchema>;
export const aiJobSchema = z.object({
  id: z.string(),
  type: z.literal('speech'),
  assetId: z.string(),
  status: z.enum(AI_JOB_STATUSES),
  progress: z.number(),
  error: z.enum(SPEECH_ERRORS).nullable(),
  createdAt: z.string(),
});
export type AiJob = z.infer<typeof aiJobSchema>;

export const transcriptInfoSchema = z.object({
  /** Меняется с каждой новой расшифровкой. */
  id: z.string(),
  assetId: z.string(),
  language: z.enum(SPEECH_LANGUAGES),
  model: z.string(),
  duration: z.number(),
  words: z.number(),
  speakers: z.number(),
  createdAt: z.string(),
  url: z.string(),
});
export type TranscriptInfo = z.infer<typeof transcriptInfoSchema>;

/** Всё о речи в проекте одним ответом. */
export const speechStateSchema = z.object({
  /** Какие поставщики сейчас работают. Пусто: сервис речи не запущен. */
  available: z.array(z.enum(SPEECH_PROVIDERS)),
  jobs: z.array(aiJobSchema),
  transcripts: z.array(transcriptInfoSchema),
});
export type SpeechState = z.infer<typeof speechStateSchema>;

/** Файл расшифровки. Слово: начало, конец, текст, номер говорящего, 1 если в чистовой текст оно не вошло. */
export const transcriptFileSchema = z.object({
  version: z.literal(1),
  model: z.string(),
  language: z.enum(SPEECH_LANGUAGES),
  duration: z.int(),
  speakers: z.int().positive(),
  words: z.array(z.tuple([z.int(), z.int(), z.string(), z.int(), z.union([z.literal(0), z.literal(1)])])),
  /** Где звучит голос. Пусто, если поставщик этого не сообщил. */
  speech: z.array(z.tuple([z.int(), z.int()])),
});
export type TranscriptFile = z.infer<typeof transcriptFileSchema>;
/** Слово в памяти. from и to в тиках исходника. */
export type SpeechWord = { from: Tick; to: Tick; text: string; speaker: number; extra: boolean };
export type Transcript = Omit<TranscriptFile, 'words' | 'speech' | 'version'> & { words: SpeechWord[]; speech: { from: Tick; to: Tick }[] };
export function readTranscript(json: unknown): Transcript {
  const { version: _version, words, speech, ...rest } = transcriptFileSchema.parse(json);
  return { ...rest, words: words.map(([from, to, text, speaker, extra]) => ({ from, to, text, speaker, extra: extra === 1 })), speech: speech.map(([from, to]) => ({ from, to })) };
}

// ---------- разрешения (AS-02, AS-05) ----------

/**
 * speech: расшифровка на нашем сервере. speech_external: звук уходит в ElevenLabs.
 * analysis: планы, лица и звук файла считает наш сервер, наружу ничего не уходит.
 * material: расшифровка, описания и отобранные кадры уходят поставщикам моделей. Видео целиком сюда не входит, оно появится на этапе 7Б.
 */
export const CONSENT_SCOPES = ['speech', 'speech_external', 'analysis', 'material'] as const;
export type ConsentScope = (typeof CONSENT_SCOPES)[number];
/** Поменялся текст разрешения по смыслу: поднимите число, и сайт спросит заново. */
export const CONSENT_VERSION = 1;
export const consentSchema = z.object({ id: z.string(), scope: z.enum(CONSENT_SCOPES), createdAt: z.string() });
export type Consent = z.infer<typeof consentSchema>;
export const giveConsentSchema = z.object({ scope: z.enum(CONSENT_SCOPES), version: z.literal(CONSENT_VERSION) });
export const consentFor = (p: SpeechProvider): ConsentScope => (p === 'own' ? 'speech' : 'speech_external');

// ---------- события ----------

/** GET /events, поток SSE. Событие говорит, что изменилось, а сами данные сайт берёт обычным запросом. */
export const EVENTS_CHANNEL = 'editor_events';
export const jobEventSchema = z.object({
  type: z.literal('job.progress'),
  /** Всё, кроме export, лежит в jobs. shots и describe: разбор для помощника. */
  job: z.enum(['media', 'speech', 'export', 'shots', 'describe']),
  id: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  /** Файл, о котором задача. У экспорта нет. */
  assetId: z.string().nullable(),
  status: z.string(),
  progress: z.number(),
});
/** Ход просьбы помощнику. Видит только тот, кто её задал. */
export const runEventSchema = z.object({
  type: z.enum(['run.step', 'run.question', 'run.ready', 'run.failed']), id: z.string(), workspaceId: z.string(), projectId: z.string(), threadId: z.string(), userId: z.string(),
  status: z.string(), doing: z.string().nullable(), steps: z.number(),
});
export const serverEventSchema = z.discriminatedUnion('type', [jobEventSchema, runEventSchema]);
export type ServerEvent = z.infer<typeof serverEventSchema>;
