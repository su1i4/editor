import type { AgentOp, Focus, ProjectDoc, RunQuestion, RunResult, ShotMeta, SpeechLanguage, Tick, WAIT_REASONS } from '@editor/schema';
import type { ProblemKey } from '@editor/checks';
import type { Transcripts } from '@editor/speech';
import type { ZodType } from 'zod';
import type { Refs } from './refs.js';

/** Отрезок разбора: фраза, план или звук. id нужен только для номера. */
export type Part = { id: string; mediaRefId: string; kind: 'phrase' | 'shot' | 'sound'; from: Tick; to: Tick; text: string; quality: number | null; meta: ShotMeta & { speaker?: number; words?: [number, number]; kind?: string; db?: number } };
export type FileInfo = { mediaRefId: string; width?: number; height?: number; lufs?: number | null; speech: boolean; shots: boolean; described: boolean; language?: SpeechLanguage };
export type Style = { id: string; name: string };
export type Picture = { label: string; mime: string; data: Uint8Array };

/** Что агенту даёт мир снаружи. Сам он не знает ни базы, ни очередей, ни хранилища. */
export type Outside = {
  search(query: string, kinds: ('phrase' | 'shot')[]): Promise<Part[]>;
  /** Кадры файла в эти моменты: ближайшие из разбора. */
  frames(mediaRefId: string, at: Tick[]): Promise<Picture[]>;
  /** Кадры таймлайна рисует worker-render. null: ещё не готовы, задача поставлена. */
  timelineFrames(doc: ProjectDoc, sequenceId: string, at: Tick[]): Promise<Picture[] | null>;
  /** null: разрешения нет или сервис не работает. false: всё уже сделано. */
  startJob(kind: 'speech' | 'shots', mediaRefIds: string[]): Promise<'started' | 'done' | 'failed' | 'no_consent' | 'off'>;
};
export type World = {
  /** Документ, каким его прислала вкладка, и копия, на которой агент работает. */
  base: ProjectDoc;
  focus: Required<Focus>;
  text: string;
  transcripts: Transcripts;
  parts: Part[];
  files: FileInfo[];
  memory: string[];
  history: { who: 'user' | 'assistant'; text: string }[];
  decisions: { mediaRefId: string; from: Tick; to: Tick; action: 'use' | 'drop'; reason: string; when: string }[];
  luts: Style[];
  presets: (Style & { effects: unknown[]; masks: unknown[] })[];
  fonts: Style[];
  outside: Outside;
};

export type Call = { id: string; name: string; args: unknown };
export type Block = { type: 'text'; text: string; cache?: boolean } | { type: 'image'; mime: string; data: string } | { type: 'call'; call: Call } | { type: 'result'; id: string; name: string; text: string; images?: { mime: string; data: string }[]; error?: boolean };
export type Message = { role: 'user' | 'assistant'; content: Block[]; /** Служебное поставщика: подписи размышлений и прочее, что он ждёт назад. */ extra?: unknown };
export type ToolSpec = { name: string; description: string; schema: Record<string, unknown> };
export type ModelRequest = { role: 'small' | 'main'; system: string; messages: Message[]; tools: ToolSpec[]; signal?: AbortSignal };
export type Usage = { input: number; cached: number; written: number; output: number };
export type ModelReply = { text: string; calls: Call[]; usage: Usage; model: string; /** Доллары. */ cost: number; extra?: unknown };

/** Всё, что надо помнить между шагами. Лежит в ai_runs.state: после падения задача идёт отсюда. */
export type State = {
  version: 1;
  messages: Message[];
  refs: [string, string][];
  ops: AgentOp[];
  /** Отпечаток сделанного: по нему видно, что проект изменился под правками. */
  print?: string;
  /** Вызовы последнего ответа, которые ещё ждут результата. */
  pending: Call[];
  plan: { text: string; done: boolean }[];
  /** Круги исправлений после проверки. */
  rounds: number;
  refusals: { key: string; count: number };
  answer?: string;
  /** Кредитов хватает на основную модель. */
  careful: boolean;
  labels: string[];
};
export type Decision = { mediaRefId: string; from: Tick; to: Tick; action: 'use' | 'drop'; reason: string; alternatives: string[] };
export type Finding = { key: ProblemKey; at: Tick | null; values: Record<string, string | number> };
export type Final = Omit<RunResult, 'batch' | 'problems'> & { decisions: Decision[]; problems: Finding[] };

export type Access = 'read' | 'edit' | 'job' | 'check' | 'talk';
export type ToolResult =
  | { ok: true; text: string; images?: Picture[]; edited?: boolean }
  | { ok: false; reason: string; fixes: string[] }
  | { wait: (typeof WAIT_REASONS)[number]; question?: RunQuestion }
  | { final: Final };
export type Session = { world: World; doc: ProjectDoc; refs: Refs; state: State; runId: string };
export type AgentTool<A = unknown> = { name: string; about: string; access: Access; args: ZodType<A>; run(s: Session, a: A): Promise<ToolResult> | ToolResult };
