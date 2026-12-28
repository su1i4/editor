import { type OpBatch, type RunQuestion, type RunResult, type WAIT_REASONS } from '@editor/schema';
import { CommandError, COMMANDS, execute, printOf } from '@editor/timeline';
import { z } from 'zod';
import { compare, droppedOf } from './changes.js';
import { breachOf } from './policy.js';
import { contextText, systemText, toolSpecs } from './prompt.js';
import { Refs } from './refs.js';
import { newProblems, TOOLS } from './tools.js';
import type { Block, Call, Decision, Final, Finding, Message, ModelReply, ModelRequest, Session, State, ToolResult, World } from './types.js';

export const LIMITS = { steps: 60, refusals: 5, tries: 3 };
const byName = new Map(TOOLS.map((t) => [t.name, t]));

export const freshState = (careful: boolean): State => ({ version: 1, messages: [], refs: [], ops: [], pending: [], plan: [], rounds: 0, refusals: { key: '', count: 0 }, careful, labels: [] });

/**
 * Собирает рабочее место: копия документа, на которой уже повторены прежние правки.
 * Проект успели изменить, и правка больше не ложится: она отбрасывается, агенту об этом говорим.
 */
export function openSession(world: World, saved: State | null, runId: string, careful: boolean): Session {
  const state: State = saved ? structuredClone(saved) : freshState(careful);
  state.careful ||= careful;
  const id = world.focus.sequenceId;
  let doc = world.base;
  let lost = 0;
  try {
    for (const o of state.ops) doc = execute(doc, COMMANDS.get(o.id)!, o.args as never, o.seed);
    // «Вырезать с 10-й по 12-ю секунду» ложится и на чужой монтаж, но вырежет там не то: правки сверяются по отпечатку.
    if (breachOf(world.base, doc, id, new Set(world.focus.protect)) || (state.print !== undefined && printOf(world.base, doc, id) !== state.print)) lost = state.ops.length;
  } catch (e) {
    if (!(e instanceof CommandError || e instanceof z.ZodError)) throw e;
    lost = state.ops.length;
  }
  if (lost) { doc = world.base; state.ops = []; state.labels = []; delete state.print; }
  const s: Session = { world, doc, refs: new Refs(state.refs), state, runId };
  s.refs.learn(doc, id);
  if (!state.messages.length) {
    const { fixed, fresh } = contextText(s, state.careful);
    state.messages.push({ role: 'user', content: [{ type: 'text', text: fixed, cache: true }, { type: 'text', text: fresh }] });
  } else if (lost) {
    say(state.messages, { type: 'text', text: `Проект тем временем изменился, и ваши правки (${lost}) сняты: на новый монтаж они ложатся не туда. Перечитайте read_timeline и сделайте их заново.` });
  }
  return s;
}
/** Два сообщения человека подряд поставщики не любят: дописываем в последнее. */
function say(messages: Message[], ...blocks: Block[]): void {
  const last = messages.at(-1);
  if (last?.role === 'user') last.content.push(...blocks);
  else messages.push({ role: 'user', content: blocks });
}

export type Outcome =
  | { kind: 'continue'; doing: string | null }
  | { kind: 'wait'; reason: (typeof WAIT_REASONS)[number]; question: RunQuestion | null }
  | { kind: 'done'; final: Final }
  | { kind: 'failed'; error: 'LIMIT' | 'STUCK' };
export type StepRecord = { tool: string; args: unknown; ok: boolean; text: string };
export type StepResult = { outcome: Outcome; reply: ModelReply | null; records: StepRecord[] };
export type Think = (r: ModelRequest) => Promise<ModelReply>;

/**
 * Один шаг: ответ модели и её вызовы. Состояние меняется в памяти, а записывает его тот, кто звал, одной транзакцией.
 * Есть недоделанные вызовы (ждали ответа или расшифровку): шаг начинается с них, модель не спрашиваем.
 */
export async function step(s: Session, think: Think, number: number, signal?: AbortSignal): Promise<StepResult> {
  const { state } = s;
  let reply: ModelReply | null = null;
  if (!state.pending.length) {
    if (number > LIMITS.steps) return { outcome: giveUp(s, 'LIMIT'), reply, records: [] };
    reply = await think({ role: state.careful ? 'main' : 'small', system: systemText(), messages: (state.messages = compact(state.messages)), tools: toolSpecs(), ...(signal ? { signal } : {}) });
    // Ответ словами без инструмента это тоже ответ: проверка в finish его не минует.
    const calls: Call[] = reply.calls.length ? reply.calls : [{ id: `end-${number}`, name: 'finish', args: { text: reply.text.trim() || '…' } }];
    const content: Block[] = [...(reply.text ? [{ type: 'text' as const, text: reply.text }] : []), ...calls.map((call) => ({ type: 'call' as const, call }))];
    state.messages.push({ role: 'assistant', content, ...(reply.extra !== undefined && reply.calls.length ? { extra: reply.extra } : {}) });
    state.pending = calls;
  }
  const records: StepRecord[] = [];
  while (state.pending.length) {
    signal?.throwIfAborted();
    const call = state.pending[0]!;
    const r = await runTool(s, call);
    if ('wait' in r) { state.refs = s.refs.save(); return { outcome: { kind: 'wait', reason: r.wait, question: r.question ?? null }, reply, records }; }
    state.pending.shift();
    if ('final' in r) { close(state, call, 'Сдано.'); state.refs = s.refs.save(); records.push({ tool: call.name, args: call.args, ok: true, text: '' }); return { outcome: { kind: 'done', final: r.final }, reply, records }; }
    const text = r.ok ? r.text : `Отказ: ${r.reason}${r.fixes.length ? `\nЧто делать: ${r.fixes.join(' ')}` : ''}`;
    records.push({ tool: call.name, args: call.args, ok: r.ok, text });
    const stuck = count(state, call, r);
    say(state.messages, {
      type: 'result', id: call.id, name: call.name, text: stuck === LIMITS.tries ? `${text}\nЭто третий отказ подряд. Смените подход или закончите finish и объясните, что мешает.` : text, ...(r.ok ? {} : { error: true }),
      ...(r.ok && r.images?.length ? { images: r.images.map((i) => ({ mime: i.mime, data: base64(i.data) })) } : {}),
    });
    if (stuck >= LIMITS.refusals) { close(state); state.refs = s.refs.save(); return { outcome: giveUp(s, 'STUCK'), reply, records }; }
  }
  state.refs = s.refs.save();
  return { outcome: { kind: 'continue', doing: records.at(-1)?.tool ?? null }, reply, records };
}

/** У каждого вызова должен быть ответ: просьбу могут продолжить, а поставщик такой разговор иначе не примет. */
function close(state: State, last?: Call, text = ''): void {
  if (last) say(state.messages, { type: 'result', id: last.id, name: last.name, text });
  for (const c of state.pending) say(state.messages, { type: 'result', id: c.id, name: c.name, text: 'Не выполнено: работа уже закончена.', error: true });
  state.pending = [];
}

function base64(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 8190) out += btoa(String.fromCharCode(...b.subarray(i, i + 8190)));
  return out;
}

async function runTool(s: Session, call: Call): Promise<ToolResult> {
  const tool = byName.get(call.name);
  if (!tool) return { ok: false, reason: `инструмента ${call.name} нет`, fixes: [`Есть: ${[...byName.keys()].join(', ')}.`] };
  const args = tool.args.safeParse(call.args ?? {});
  if (!args.success) return { ok: false, reason: `неверные аргументы: ${args.error.issues.slice(0, 6).map((i) => `${i.path.join('.') || 'всё'}: ${i.message}`).join('; ')}`, fixes: ['Исправьте аргументы по схеме инструмента.'] };
  return tool.run(s, args.data);
}

/** Сколько раз подряд отказано в одном и том же. Удача обнуляет счёт. */
function count(state: State, call: Call, r: Exclude<ToolResult, { wait: unknown } | { final: unknown }>): number {
  if (r.ok) { state.refusals = { key: '', count: 0 }; return 0; }
  const ops = (call.args as { ops?: { command?: string }[] } | null)?.ops;
  const key = `${call.name}/${Array.isArray(ops) ? (ops[0]?.command ?? '') : ''}`;
  state.refusals = { key, count: state.refusals.key === key ? state.refusals.count + 1 : 1 };
  return state.refusals.count;
}

/** Предел: сдаём лучшее, что есть, и говорим об этом. Нечего сдавать: отказ без списания. */
function giveUp(s: Session, error: 'LIMIT' | 'STUCK'): Outcome {
  if (!s.state.ops.length) return { kind: 'failed', error };
  const problems = newProblems(s).filter((p) => p.strict === 'stop').map((p): Finding => ({ key: p.key, at: p.at ?? null, values: p.values ?? {} }));
  return { kind: 'done', final: { text: '', places: [], assumptions: [], weak: [`stopped.${error}`], remember: null, decisions: [], problems } };
}

/** Старые чтения и кадры больше не нужны: состояние всегда можно перечитать. Держим начало и последние шаги. */
const KEEP_FULL = 12;
export function compact(messages: readonly Message[]): Message[] {
  const from = messages.length - KEEP_FULL;
  return messages.map((m, n) => (n === 0 || n >= from ? m : { ...m, content: m.content.map((b) => (b.type !== 'result' ? b : { type: 'result' as const, id: b.id, name: b.name, ...(b.error ? { error: true } : {}), text: b.text.length > 1200 ? `${b.text.slice(0, 1000)}\n…сокращено, при нужде прочтите заново` : b.text })) }));
}

/** Итог задачи: ответ и пачка команд, которую вкладка повторит как свою правку. */
export function resultOf(s: Session, final: Final, baseVersion: number): { result: RunResult; decisions: Decision[] } {
  const { decisions, ...rest } = final;
  const id = s.world.focus.sequenceId;
  const ops = s.state.ops;
  const d = compare(s.world.base, s.doc, id);
  const batch: OpBatch | null = ops.length && s.doc !== s.world.base ? {
    runId: s.runId, label: s.state.labels.slice(-3).join('; ').slice(0, 200), sequenceId: id, baseVersion, ops, size: d.size,
    changes: { added: d.added, removed: d.removed, changed: d.changed, length: d.length, at: d.at }, dropped: droppedOf(s.world.base, s.doc, id, s.world.transcripts), print: printOf(s.world.base, s.doc, id),
  } : null;
  return { result: { ...rest, batch }, decisions };
}
