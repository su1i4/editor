import { captionRules, checkMontage, heardItems, safeZone, type Problem } from '@editor/checks';
import { defaultGraphic, defaultStyle, defaultText, EFFECTS, fromDb, ROLE_TARGET, solid, TRANSITIONS, SPEECH_LANGUAGES, type AgentOp, type ProjectDoc, type Sequence, type SpeechLanguage, type Tick } from '@editor/schema';
import { backgroundTracks, captionsFrom, captionSteps, captionTracks, fillersOf, findWords, pausesOf, saidOn, spanOf, spansOfWords, union, type Said, type Step } from '@editor/speech';
import { CommandError, COMMANDS, endOf, execute, expand, printOf, subjectsFor } from '@editor/timeline';
import { z } from 'zod';
import { looksText } from './catalog.js';
import { compare, filmEnd } from './changes.js';
import { breachOf, CLOSED, OPEN } from './policy.js';
import { fileLines, partLine, safe, sec, takesOf, timelineText, tokens } from './view.js';
import type { AgentTool, Part, Session, ToolResult } from './types.js';

const S = 240_000;
/** Моменты и длины модель пишет секундами: "12.5s" или 12.5. */
const time = z.union([z.number(), z.string()]).transform((v, c) => { const n = typeof v === 'number' ? v : Number(v.replace(/s$/, '')); if (!Number.isFinite(n) || n < 0) { c.addIssue({ code: 'custom', message: 'время в секундах, например "12.5s"' }); return z.NEVER; } return Math.round(n * S); }).describe('Секунды: "12.5s"');
const ref = (what: string) => z.string().min(1).max(40).describe(what);
/** Фразу модель иногда называет словами, а не номером: понимаем и так. */
const saying = (what: string) => z.string().min(1).max(500).describe(what);
const tool = <A>(t: AgentTool<A>): AgentTool => t as unknown as AgentTool;
const no = (reason: string, ...fixes: string[]): ToolResult => ({ ok: false, reason, fixes });
const ok = (text: string, edited = false): ToolResult => ({ ok: true, text, ...(edited ? { edited } : {}) });

export const seqOf = (s: Session): Sequence => s.doc.sequences[s.world.focus.sequenceId]!;
const wordsOf = (s: Session): Said[] => saidOn(seqOf(s), s.world.transcripts);
const partOf = (s: Session, short: string): Part | undefined => { const id = s.refs.real(short); return s.world.parts.find((p) => p.id === id); };
const fileOf = (s: Session, short: string) => { const id = s.refs.real(short); return id ? s.doc.mediaRefs[id] : undefined; };

const HINTS: Record<string, string[]> = {
  LOCKED: ['На дорожке замок. Скажите об этом человеку или работайте на другой дорожке.'], NOT_FOUND: ['Такого номера нет. Перечитайте read_timeline и возьмите номер оттуда.'],
  NOTHING: ['Команда ничего не изменила бы. Проверьте значения.'], BLOCKED: ['Место занято или так нельзя. Попробуйте другой способ.'], SHORT_SOURCE: ['В файле не хватает материала за краем. Возьмите короче или align start/end, missing "trim".'],
  PROTECTED: ['Человек защитил этот клип. Обойдите его.'], OUTSIDE: ['Менять можно только открытую секвенцию, без файлов, папок и замков.'], CLOSED: ['Этой команды у помощника нет.'], BROKEN: ['Правка ломает документ. Сделайте иначе.'],
};

/**
 * Выполняет пачку на копии. Всё или ничего: отказ одной команды не оставляет следов.
 * Итог проверяется целиком, поэтому замок и защита держатся при любых командах.
 */
export function perform(s: Session, steps: { id: string; args: unknown }[], label: string): ToolResult {
  const id = s.world.focus.sequenceId;
  let doc: ProjectDoc = s.doc;
  const made: AgentOp[] = [];
  for (const [n, step] of steps.entries()) {
    const where = steps.length > 1 ? `Команда ${n + 1}, ${step.id}: ` : `${step.id}: `;
    const command = COMMANDS.get(step.id);
    if (!command) return no(`${where}нет такой команды`, 'Возьмите команду из списка в правилах.');
    const seed = `${s.runId.slice(-12)}.${s.state.ops.length + made.length}`;
    const args = { ...(step.args as object), sequenceId: id };
    try {
      const next = execute(doc, command, args as never, seed);
      if (next === doc) continue;
      doc = next;
      made.push({ id: step.id, args, seed });
    } catch (e) {
      if (e instanceof CommandError) return no(`${where}${e.reason}${e.itemId ? ` (${s.refs.short(e.itemId, 'c')})` : ''}`, ...(HINTS[e.reason] ?? []));
      if (e instanceof z.ZodError) return no(`${where}неверные аргументы: ${e.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, 'Исправьте аргументы по описанию команды.');
      throw e;
    }
  }
  // Лишние поля схема молча выбрасывает, и команда проходит вхолостую. «Готово» здесь было бы неправдой.
  if (made.length && JSON.stringify(doc.sequences[id]) === JSON.stringify(seqOf(s))) return no('команда прошла, но ничего не изменила', 'Проверьте имена полей по описанию команды.');
  if (!made.length) return no('Ничего не изменилось', ...HINTS.NOTHING!);
  const breach = breachOf(s.doc, doc, id, new Set(s.world.focus.protect));
  if (breach) return no(`${breach.reason}${breach.at ? ` (${s.refs.short(breach.at, 'c')})` : ''}`, ...(HINTS[breach.reason] ?? []));
  const d = compare(s.doc, doc, id);
  const [was, now] = [seqOf(s).items, doc.sequences[id]!.items];
  const gone = Object.keys(was).filter((i) => !now[i]).slice(0, 20).map((i) => s.refs.short(i, 'c'));
  // Клип, который накрыли другим, пропадает молча. Модель должна это увидеть.
  const covered = gone.length && !steps.some((x) => /remove|cut|flatten/i.test(x.id)) ? ` Внимание: пропали ${gone.join(', ')}, их накрыла правка. Не просили: верните.` : '';
  const bare = Object.keys(seqOf(s).transitions).length > Object.keys(doc.sequences[id]!.transitions).length ? ' Переход убран, на его месте прямая склейка. Просили заменить: поставьте другой через set_transition.' : '';
  s.doc = doc;
  s.state.ops.push(...made);
  s.state.print = printOf(s.world.base, doc, id);
  s.state.labels.push(label);
  s.refs.learn(doc, id);
  const fresh = d.touched.slice(0, 40).map((i) => s.refs.short(i, 'c')).join(', ');
  return ok(`Готово: ${label}. Клипов добавлено ${d.added}, убрано ${d.removed}, изменено ${d.changed}. Длина ${d.length ? `${d.length > 0 ? '+' : '−'}${sec(Math.abs(d.length))}` : 'прежняя'}.${fresh ? ` Затронуты: ${fresh}.` : ''}${covered}${bare}`, true);
}
const performSteps = (s: Session, steps: Step[], label: string) => perform(s, steps.map((x) => ({ id: x.command.id, args: x.args })), label);
const needSpeech = (s: Session): ToolResult => no('На таймлайне нет расшифрованной речи', s.world.files.some((f) => !f.speech) ? 'Запустите start_job {kind: "speech"} для нужных файлов.' : 'В этих файлах речи нет.');
const tracksOf = (s: Session, words: readonly Said[]) => [...new Set(words.map((w) => seqOf(s).items[w.itemId]?.trackId).filter((x) => x !== undefined))];

/**
 * Ролик стал короче, а музыка кончалась вместе с ним: пусть кончается вместе с ним и теперь.
 * Иначе после последнего кадра останется чёрный экран с музыкой, и модель начинает его чинить, ломая соседние клипы.
 */
function withTail(s: Session, steps: { id: string; args: unknown }[]): { id: string; args: unknown }[] {
  const seq = seqOf(s);
  const end = filmEnd(seq);
  const back = new Set(backgroundTracks(seq, s.world.transcripts));
  const tail = Object.values(seq.items).filter((i) => back.has(i.trackId) && !seq.tracks[i.trackId]!.locked && !s.world.focus.protect.includes(i.id) && i.start < end && endOf(i) >= end - S / 10);
  if (!tail.length) return steps;
  let doc: ProjectDoc = s.doc;
  try { for (const [n, x] of steps.entries()) doc = execute(doc, COMMANDS.get(x.id)!, { ...(x.args as object), sequenceId: seq.id } as never, `проба.${n}`); } catch { return steps; }
  const after = doc.sequences[seq.id];
  if (!after) return steps;
  const now = filmEnd(after);
  // Музыку правили сами: значит, так и просили.
  return now >= end ? steps : [...steps, ...tail.flatMap((i) => { const x = after.items[i.id]; return x && x.start === i.start && x.duration === i.duration && endOf(x) > now && x.start < now ? [{ id: 'timeline.trimItems', args: { ids: [i.id], edge: 'end', delta: now - endOf(x), ripple: false } }] : []; })];
}
const cutRanges = (s: Session, ranges: { from: Tick; to: Tick }[], words: readonly Said[], keep: string[], label: string): ToolResult =>
  perform(s, withTail(s, [{ id: 'timeline.removeRanges', args: { ranges, trackIds: tracksOf(s, words), keep } }]), label);

const plain = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function byWords(s: Session, words: readonly Said[], text: string): Part | 'several' | undefined {
  const want = plain(text);
  if (want.length < 4) return undefined;
  const all = s.world.parts.filter((p) => p.kind === 'phrase' && words.some((w) => w.mediaRefId === p.mediaRefId));
  const same = all.filter((p) => plain(p.text) === want);
  const near = same.length ? same : all.filter((p) => plain(p.text).includes(want));
  return near.length > 1 ? 'several' : near[0];
}

/** Номера слов на таймлайне, которые закрывает фраза или её кусок quote. */
function pick(s: Session, words: readonly Said[], phrase: string, quote?: string): number[] | string {
  const p = partOf(s, phrase) ?? byWords(s, words, phrase);
  if (p === 'several') return `таких фраз несколько, назовите номер: «${phrase}»`;
  if (!p || p.kind !== 'phrase' || !p.meta.words) return `фразы ${phrase} нет`;
  const [a, b] = p.meta.words;
  let own = words.flatMap((w, n) => (w.mediaRefId === p.mediaRefId && w.index >= a && w.index < b ? [n] : []));
  if (!own.length) return `фразы ${phrase} нет на таймлайне`;
  if (quote) {
    const list = own.map((n) => words[n]!);
    const at = findWords(list, quote);
    if (at.length !== 1) return at.length ? `слова «${quote}» встречаются во фразе ${phrase} несколько раз, возьмите длиннее` : `слов «${quote}» нет во фразе ${phrase}`;
    own = own.slice(at[0]!, at[0]! + quote.trim().split(/\s+/).length);
  }
  return own;
}

export function problemsOf(s: Session, doc: ProjectDoc): Problem[] {
  const words = Object.fromEntries(Object.entries(s.world.transcripts).map(([k, t]) => [k, t.words]));
  return checkMontage({ doc, sequenceId: s.world.focus.sequenceId, words });
}
const keyOf = (p: Problem) => `${p.key}/${p.itemId ?? ''}/${p.itemId ? '' : Math.round((p.at ?? 0) / S)}`;
/** Замечания, которых до правки не было: за старые помощник не отвечает. */
export function newProblems(s: Session): Problem[] {
  const count = (list: Problem[]) => { const m = new Map<string, number>(); for (const p of list) m.set(p.key, (m.get(p.key) ?? 0) + 1); return m; };
  const before = problemsOf(s, s.world.base);
  const [known, was] = [new Set(before.map(keyOf)), count(before)];
  const now = problemsOf(s, s.doc);
  const total = count(now);
  // Клип разрезали: у замечания новый клип, но самих замечаний больше не стало.
  return now.filter((p) => !known.has(keyOf(p)) && total.get(p.key)! > (was.get(p.key) ?? 0));
}
export const problemLine = (s: Session, p: Problem) => `${p.rule} ${p.key}${p.at !== undefined ? ` в ${sec(p.at)}` : ''}${p.itemId ? ` ${s.refs.short(p.itemId, 'c')}` : ''}${p.values ? ` ${JSON.stringify(p.values)}` : ''}${p.fix ? ` · исправит edit: ${JSON.stringify(p.fix.map((f) => ({ command: f.id, args: s.refs.encode(f.args, seqOf(s)) })))}` : p.key === 'gap' ? ' · чёрный экран. Сомкнуть: edit timeline.closeGaps {trackId: "V1", at: null}' : ''}`;

const bald = (x: string) => x.replace(/^timeline\./, '').replace(/[^a-zA-Z]/g, '').toLowerCase();
const toolOf = (said: string): string | undefined => TOOLS.find((t) => bald(said).startsWith(bald(t.name)) && t.name !== 'edit')?.name;
/** Похожие имена: модель часто помнит смысл команды, но не точное имя. */
function alike(name: string): string {
  const words = name.replace(/^timeline\./, '').split(/(?=[A-Z])|[^a-zA-Z]/).map((w) => w.toLowerCase()).filter((w) => w.length > 2);
  const near = OPEN.map((c) => ({ id: c.id, n: words.filter((w) => c.id.toLowerCase().includes(w)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 5);
  return near.length ? ` Похожие: ${near.map((x) => x.id).join(', ')}.` : '';
}

/** Свободная видеодорожка над всем, что видно на отрезке. Нет такой: добавляет. */
function freeAbove(s: Session, from: Tick, to: Tick): string | ToolResult {
  const free = () => {
    const seq = seqOf(s);
    const tracks = seq.trackOrder.filter((t) => seq.tracks[t]!.kind === 'video');
    const top = Math.max(-1, ...Object.values(seq.items).filter((i) => i.start < to && endOf(i) > from).map((i) => tracks.indexOf(i.trackId)));
    return tracks.slice(top + 1).find((t) => !seq.tracks[t]!.locked && !seq.tracks[t]!.hidden);
  };
  const now = free();
  if (now) return now;
  const r = perform(s, [{ id: 'timeline.addTrack', args: { kind: 'video' } }], 'новая дорожка');
  return free() ?? ('ok' in r && !r.ok ? r : no('нет свободной дорожки', 'Скажите об этом человеку.'));
}

const FORMATS = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350] } as const;

export const TOOLS: AgentTool[] = [
  tool({ name: 'read_project', about: 'Файлы проекта, секвенции, что расшифровано и разобрано.', access: 'read', args: z.object({}), run: (s) => ok(`Файлы:\n${fileLines(s)}\n\nСеквенции: ${s.doc.sequenceOrder.map((q) => `${s.refs.short(q, 'q')} «${safe(s.doc.sequences[q]!.name)}»`).join(', ')}`) }),
  tool({
    name: 'read_timeline', about: 'Клипы на отрезке вместе со словами, которые в них говорят, и свойствами.', access: 'read', args: z.object({ from: time.optional(), to: time.optional() }),
    run: (s, a) => ok(timelineText(s, { ...(a.from === undefined ? {} : { from: a.from }), ...(a.to === undefined ? {} : { to: a.to }) })),
  }),
  tool({
    name: 'read_material', about: 'Фразы, планы, дубли или звук одного файла.', access: 'read',
    args: z.object({ file: ref('Файл, f1'), what: z.enum(['phrases', 'shots', 'takes', 'sound']), from: time.optional(), to: time.optional() }),
    run(s, a) {
      const f = fileOf(s, a.file);
      if (!f) return no(`файла ${a.file} нет`, 'Номера файлов есть в read_project.');
      const kind = a.what === 'shots' ? 'shot' : a.what === 'sound' ? 'sound' : 'phrase';
      const own = s.world.parts.filter((p) => p.mediaRefId === f.id && p.kind === kind && p.to > (a.from ?? 0) && p.from < (a.to ?? Infinity));
      if (!own.length) return no(`в ${a.file} этого нет`, kind === 'phrase' ? 'Файл не расшифрован или в нём не говорят: start_job {kind: "speech"}.' : 'Файл не разобран: start_job {kind: "shots"}.');
      if (a.what === 'takes') { const t = takesOf(own); return ok(t.length ? t.map((g) => `Повтор ${g.all.length} раза, чище ${s.refs.short(g.best.id, 'p')}:\n${g.all.map((p) => `  ${partLine(s, p)}`).join('\n')}`).join('\n') : 'Повторов нет.'); }
      const lines: string[] = [];
      let size = 0;
      for (const p of own) { const l = partLine(s, p); size += tokens(l); if (size > 12_000) { lines.push(`…дальше с ${sec(p.from)}, читайте с from`); break; } lines.push(l); }
      return ok(lines.join('\n'));
    },
  }),
  tool({
    name: 'search', about: 'Ищет по словам и по смыслу во всех файлах проекта: где говорят о цене, где смеются, кадры с вывеской.', access: 'read', args: z.object({ query: z.string().min(1).max(300), kinds: z.array(z.enum(['phrase', 'shot'])).min(1).default(['phrase', 'shot']) }),
    async run(s, a) {
      const found = await s.world.outside.search(a.query, a.kinds);
      return ok(found.length ? found.slice(0, 15).map((p) => `${partLine(s, p, true)}${wherePlayed(s, p)}`).join('\n') : 'Ничего не нашлось.');
    },
  }),
  tool({
    name: 'look', about: 'Показывает кадры: файла (file) или таймлайна (без file). Берите, только когда слов и описаний мало.', access: 'read', args: z.object({ file: ref('Файл').optional(), at: z.array(time).min(1).max(24) }),
    async run(s, a) {
      const f = a.file ? fileOf(s, a.file) : null;
      if (a.file && !f) return no(`файла ${a.file} нет`, 'Номера файлов есть в read_project.');
      const images = f ? await s.world.outside.frames(f.id, a.at) : await s.world.outside.timelineFrames(s.doc, s.world.focus.sequenceId, a.at);
      if (!images) return { wait: 'job' };
      return images.length ? { ok: true, text: images.map((i) => i.label).join('\n'), images } : no('кадров нет', f ? 'Файл не разобран: start_job {kind: "shots"}.' : 'Опирайтесь на read_timeline.');
    },
  }),
  tool({
    name: 'read_history', about: 'Прошлые решения: что взято, что выброшено и почему. Отсюда ответ на «почему этот фрагмент».', access: 'read', args: z.object({ file: ref('Файл').optional() }),
    run(s, a) {
      const own = s.world.decisions.filter((d) => !a.file || s.refs.real(a.file) === d.mediaRefId);
      return ok(own.length ? own.slice(-150).map((d) => `${d.when} ${d.action === 'use' ? 'взято' : 'выброшено'} ${s.refs.short(d.mediaRefId, 'f')} ${sec(d.from)}–${sec(d.to)}: ${safe(d.reason)}`).join('\n') : 'Записанных решений нет: эти клипы поставил человек. Так и скажите.');
    },
  }),
  tool({
    name: 'read_styles', about: 'Что можно поставить: эффекты, звуковые эффекты, переходы с параметрами, LUT, свои пресеты, шрифты.', access: 'read', args: z.object({ what: z.enum(['effects', 'sounds', 'transitions', 'luts', 'presets', 'fonts']), group: z.string().max(40).optional() }),
    run(s, a) {
      if (a.what === 'luts' || a.what === 'presets' || a.what === 'fonts') { const l = s.world[a.what]; return ok(l.length ? l.slice(0, 200).map((x) => `${x.id} «${safe(x.name)}»`).join('\n') : 'Пусто.'); }
      return ok(looksText(a.what, a.group) || 'Такой группы нет.');
    },
  }),
  tool({
    name: 'write_plan', about: 'План из нескольких шагов и отметки о сделанном. Нужен только для крупной задачи.', access: 'edit', args: z.object({ steps: z.array(z.object({ text: z.string().max(300), done: z.boolean() })).min(1).max(20) }),
    run(s, a) { s.state.plan = a.steps; return ok('План записан.'); },
  }),
  tool({
    name: 'edit', about: 'Пачка команд редактора. Выполняется вся или не выполняется ничего. Время в аргументах строкой: "12.5s". Пример: {command: "timeline.setGain", args: {ids: ["c3"], gain: 0.5}}.', access: 'edit',
    args: z.object({ label: z.string().min(1).max(80).describe('Что сделано, коротко, на языке человека: «Заменил переход»'), ops: z.array(z.object({ command: z.string().max(80).describe('Имя команды из списка в правилах, например timeline.addEffect. Не номер клипа: клипы пишутся в args'), args: z.record(z.string(), z.unknown()).describe('Аргументы команды: {ids: ["c3"], type: "blur"}') })).min(1).max(200) }),
    run(s, a) {
      const seq = seqOf(s);
      const named = a.ops.map((o) => ({ id: COMMANDS.has(o.command) ? o.command : `timeline.${o.command}`, args: o.args, said: o.command }));
      const odd = named.find((o) => !COMMANDS.has(o.id));
      if (odd) return no(`${odd.said}: нет такой команды`, ...(toolOf(odd.said) ? [`${toolOf(odd.said)} это отдельный инструмент, а не команда: вызовите его напрямую, без edit.`] : /^[a-z]\d+$/.test(odd.said) ? [`${odd.said} это номер, а не команда. Напишите {command: "имя из списка в правилах", args: {ids: ["${odd.said}"], …}}.`] : [`Возьмите команду из списка в правилах.${alike(odd.said)}`]));
      if (named.some((o) => o.id === 'timeline.addCaptionTrack' && (o.args.cues as unknown[] | undefined)?.length) && wordsOf(s).length) return no('субтитры из речи так не делают', 'Вызовите make_captions: он возьмёт точное время каждого слова.');
      const steps = named.map((o) => ({ id: o.id, args: fill(s, o.id, s.refs.decode(o.args, seq, o.id) as Record<string, unknown>) }));
      const closed = steps.find((x) => CLOSED.has(x.id));
      if (closed) return no(`${closed.id}: CLOSED`, ...HINTS.CLOSED!, ...(closed.id === 'timeline.reframe' ? ['Для размера кадра есть инструмент reframe.'] : []));
      return perform(s, withTail(s, steps), a.label);
    },
  }),
  tool({
    name: 'add_title', about: 'Титр: текст поверх картинки. Дорожку выбирает сам.', access: 'edit',
    args: z.object({
      text: z.string().min(1).max(500), at: time, duration: time.default(3 * S), place: z.enum(['center', 'lower', 'top']).default('center').describe('lower: внизу слева, для имени и должности'),
      size: z.number().min(1).max(30).default(8).describe('Размер, % высоты кадра'), color: z.string().regex(/^#[0-9a-f]{6}$/i).default('#ffffff'),
    }),
    run(s, a) {
      const trackId = freeAbove(s, a.at, a.at + a.duration);
      if (typeof trackId !== 'string') return trackId;
      const spot = { center: {}, lower: { x: 0.3, y: 0.8 }, top: { y: 0.15 } }[a.place];
      return perform(s, [{ id: 'timeline.addGraphic', args: { trackId, at: a.at, duration: a.duration, text: defaultText(a.text, { style: defaultStyle({ size: a.size, fill: solid(a.color) }) }), graphic: defaultGraphic(), ...spot } }], 'добавил титр');
    },
  }),
  tool({
    name: 'overlay', about: 'Перебивка: показать кадры файла поверх ролика на отрезке. Речь и длина ролика не меняются.', access: 'edit',
    args: z.object({ file: ref('Файл, f2'), at: time.describe('Где в ролике начать, "12.5s"'), to: time.describe('Где в ролике закончить'), from: time.default(0).describe('С какого места файла') }),
    run(s, a) {
      const f = fileOf(s, a.file);
      if (!f) return no(`файла ${a.file} нет`, 'Номера файлов есть в read_project.');
      if (a.to <= a.at) return no('конец раньше начала', 'at и to это места в ролике.');
      const trackId = freeAbove(s, a.at, a.to);
      if (typeof trackId !== 'string') return trackId;
      return perform(s, [{ id: 'timeline.placeClips', args: { at: a.at, mode: 'overwrite', clips: [{ trackId, mediaRefId: f.id, sourceIn: a.from, duration: a.to - a.at, audio: false }] } }], 'поставил перебивку');
    },
  }),
  tool({
    name: 'set_length', about: 'Делает клип ровно такой длины: подрезает или вытягивает конец, остальные клипы сдвигаются следом. Скорость не меняется.', access: 'edit',
    args: z.object({ clips: z.array(ref('Клип, c3')).min(1).max(500), duration: time.describe('Новая длина клипа, "2s"') }),
    run(s, a) {
      const seq = seqOf(s);
      const ids = a.clips.map((c) => s.refs.real(c)).filter((x): x is string => !!x && !!seq.items[x]);
      if (!ids.length) return no('таких клипов нет', ...HINTS.NOT_FOUND!);
      const steps = ids.map((i) => ({ i, delta: a.duration - seq.items[i]!.duration })).filter((x) => x.delta).map(({ i, delta }) => ({ id: 'timeline.trimItems', args: { ids: expand(seq, [i]), edge: 'end', delta, ripple: true } }));
      return steps.length ? perform(s, withTail(s, steps), 'поменял длину клипа') : no('клип уже такой длины');
    },
  }),
  tool({
    name: 'move_clip', about: 'Переставляет клип: ставит его перед другим, остальные раздвигаются. Поставить первым: before это нынешний первый клип.', access: 'edit',
    args: z.object({ clip: ref('Какой клип, c6'), before: ref('Перед каким, c1. Нет: в конец').optional() }),
    run(s, a) {
      const seq = seqOf(s);
      const [clip, goal] = [seq.items[s.refs.real(a.clip) ?? ''], a.before ? seq.items[s.refs.real(a.before) ?? ''] : undefined];
      if (!clip || (a.before && !goal)) return no('такого клипа нет', ...HINTS.NOT_FOUND!);
      const own = expand(seq, [clip.id]).map((i) => seq.items[i]!.trackId);
      const at = goal?.start ?? Math.max(...Object.values(seq.items).filter((i) => i.trackId === clip.trackId).map(endOf));
      return perform(s, [{ id: 'timeline.moveRange', args: { from: clip.start, to: endOf(clip), at, trackIds: [...new Set(own)], keep: backgroundTracks(seq, s.world.transcripts).filter((t) => !own.includes(t)) } }], 'переставил клип');
    },
  }),
  tool({
    name: 'set_transition', about: 'Ставит переход на склейку или меняет тот, что там стоит. Просят заменить переход: возьмите его номер и другой type.', access: 'edit',
    args: z.object({ transition: ref('Номер перехода, t1').optional(), at: time.optional().describe('Или место склейки'), type: z.enum(Object.keys(TRANSITIONS) as [string, ...string[]]), duration: time.optional() }),
    run(s, a) {
      const seq = seqOf(s);
      const cuts = Object.values(seq.items).filter((i) => seq.tracks[i.trackId]!.kind === 'video' && !seq.tracks[i.trackId]!.locked).flatMap((i) => { const n = Object.values(seq.items).find((x) => x.trackId === i.trackId && x.start === endOf(i)); return n ? [{ trackId: i.trackId, fromItemId: i.id, toItemId: n.id, at: endOf(i) }] : []; });
      const cut = a.at === undefined ? undefined : cuts.sort((x, y) => Math.abs(x.at - a.at!) - Math.abs(y.at - a.at!))[0];
      const old = a.transition ? seq.transitions[s.refs.real(a.transition) ?? ''] : cut && Object.values(seq.transitions).find((t) => t.fromItemId === cut.fromItemId && t.toItemId === cut.toItemId);
      if (old) {
        if (old.type === a.type && a.duration === undefined) return no(`здесь уже стоит ${a.type}`, 'Возьмите другой type.');
        return perform(s, [{ id: 'timeline.updateTransition', args: { transitionId: old.id, type: a.type, ...(a.duration ? { duration: a.duration } : {}) } }], 'заменил переход');
      }
      if (!cut) return no(a.transition ? `перехода ${a.transition} нет` : 'не сказано, где ставить', 'Назовите transition или at: место склейки.');
      return perform(s, [{ id: 'timeline.addTransition', args: { cuts: [{ trackId: cut.trackId, fromItemId: cut.fromItemId, toItemId: cut.toItemId }], type: a.type, duration: a.duration ?? S, align: 'center', missing: 'repeat' } }], 'поставил переход');
    },
  }),
  tool({
    name: 'cut_by_text', about: 'Монтаж по словам: удалить фразы, оставить только их или переставить. Край режется по границе слова, музыка остаётся на месте.', access: 'edit',
    args: z.object({
      remove: z.array(z.object({ phrase: saying('Фраза, p12'), quote: z.string().max(500).optional().describe('Только эти слова фразы, дословно') })).max(500).optional(), keep: z.array(saying('Фраза, p12')).max(500).optional().describe('Оставить только эти фразы, остальную речь вырезать'),
      move: z.object({ phrase: saying('Какую, p12'), before: saying('Перед какой, p3') }).optional(), reason: z.string().max(300).optional(),
    }),
    run(s, a) {
      const words = wordsOf(s);
      if (!words.length) return needSpeech(s);
      const seq = seqOf(s);
      const keep = backgroundTracks(seq, s.world.transcripts);
      if (a.move) {
        const [from, to] = [pick(s, words, a.move.phrase), pick(s, words, a.move.before)];
        if (typeof from === 'string') return no(from, 'Номера фраз есть в read_timeline и read_material.');
        if (typeof to === 'string') return no(to, 'Номера фраз есть в read_timeline и read_material.');
        const own = spanOf(words, from[0]!, from.at(-1)! + 1, seq);
        return perform(s, [{ id: 'timeline.moveRange', args: { ...own, at: spanOf(words, to[0]!, to.at(-1)! + 1, seq).from, trackIds: tracksOf(s, from.map((n) => words[n]!)), keep } }], 'переставил фразу');
      }
      const gone = new Set<number>();
      if (a.keep?.length) {
        const saved = new Set<number>();
        for (const p of a.keep) { const n = pick(s, words, p); if (typeof n === 'string') return no(n, 'Номера фраз есть в read_timeline и read_material.'); n.forEach((x) => saved.add(x)); }
        words.forEach((_, n) => { if (!saved.has(n)) gone.add(n); });
      }
      for (const r of a.remove ?? []) { const n = pick(s, words, r.phrase, r.quote); if (typeof n === 'string') return no(n, 'Номера фраз есть в read_timeline и read_material.'); n.forEach((x) => gone.add(x)); }
      if (!gone.size) return no('нечего вырезать', 'Укажите remove, keep или move.');
      const ranges = spansOfWords(words, gone, seq);
      return cutRanges(s, ranges, words, keep, `вырезал слова: ${gone.size}`);
    },
  }),
  tool({
    name: 'remove_pauses', about: 'Паузы длиннее min и слова-паразиты. Сначала list: true покажет, что нашлось, потом list: false вырежет.', access: 'edit',
    args: z.object({ list: z.boolean(), min: time.default(0.8 * S).describe('Не меняйте, если человек не назвал длину'), keep: time.default(0.2 * S), pauses: z.boolean().default(true), fillers: z.enum(['none', 'sounds', 'all']).default('none').describe('Лишние слова, только если просят. sounds: «э-э» и запинки. all: ещё «ну», «короче»'), from: time.optional(), to: time.optional() }),
    run(s, a) {
      const words = wordsOf(s);
      if (!words.length) return needSpeech(s);
      const seq = seqOf(s);
      const background = backgroundTracks(seq, s.world.transcripts);
      const inside = (x: { from: Tick; to: Tick }) => x.to > (a.from ?? 0) && x.from < (a.to ?? Infinity);
      const pauses = a.pauses ? pausesOf(seq, words, s.world.transcripts, { min: a.min, keep: a.keep, background }).filter(inside) : [];
      const junk = a.fillers === 'none' ? [] : fillersOf(words, (m) => s.world.transcripts[m]!.language).filter((f) => (a.fillers === 'all' || f.kind !== 'word') && inside({ from: words[f.from]!.from, to: words[f.to - 1]!.to }));
      if (!pauses.length && !junk.length) return ok('Ничего такого не нашлось.');
      const numbers = junk.flatMap((f) => Array.from({ length: f.to - f.from }, (_, k) => f.from + k));
      const ranges = union([...pauses, ...(numbers.length ? spansOfWords(words, numbers, seq) : [])]);
      const total = ranges.reduce((n, r) => n + r.to - r.from, 0);
      if (a.list) return ok(`Пауз ${pauses.length}, лишних слов ${junk.length}, вместе ${sec(total)}.\n${pauses.slice(0, 40).map((p) => `пауза ${sec(p.from)}–${sec(p.to)}`).join('\n')}\n${junk.slice(0, 60).map((f) => `${f.kind} «${safe(f.text)}» в ${sec(words[f.from]!.from)}`).join('\n')}`);
      return cutRanges(s, ranges, words, background, [pauses.length && `убрал паузы: ${pauses.length}`, junk.length && `лишние слова: ${junk.length}`].filter(Boolean).join(', '));
    },
  }),
  tool({
    name: 'make_captions', about: 'Просят субтитры: берите этот инструмент, а не edit. Делает их из готовой расшифровки: строки и скорость чтения по правилам, безопасная зона.', access: 'edit',
    args: z.object({ words: z.int().min(0).max(5).default(0).describe('По сколько слов разом, 0: фразами'), active: z.boolean().default(false).describe('Подсвечивать слово, которое звучит'), keywords: z.boolean().default(false).describe('Выделить важные слова'), size: z.number().min(1).max(20).optional().describe('Размер, % высоты кадра'), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), dock: z.enum(['top', 'center', 'bottom']).optional() }),
    run(s, a) {
      const words = wordsOf(s);
      if (!words.length) return needSpeech(s);
      const seq = seqOf(s);
      const count: Record<SpeechLanguage, number> = { ru: 0, ky: 0, en: 0 };
      for (const w of words) count[s.world.transcripts[w.mediaRefId]!.language]++;
      const language = SPEECH_LANGUAGES.reduce((x, y) => (count[y] > count[x] ? y : x));
      const rules = captionTracks(seq)[0]?.captions?.rules ?? captionRules(seq);
      const cues = captionsFrom(words, { rules, step: (S * seq.fps.den) / seq.fps.num, maxWords: a.words });
      const steps = captionSteps(seq, cues, { language, rules, replace: true, active: a.active, keywords: a.keywords, ...(a.dock ? { dock: a.dock } : {}), style: { ...(a.size ? { size: a.size } : {}), ...(a.color ? { fill: { type: 'solid', color: a.color } } : {}) } });
      return 'locked' in steps ? no('LOCKED', ...HINTS.LOCKED!) : performSteps(s, steps, `субтитры: ${cues.length}`);
    },
  }),
  tool({
    name: 'reframe', about: 'Другие стороны кадра с ведением лица: вертикальный ролик из горизонтального.', access: 'edit', args: z.object({ format: z.enum(['16:9', '9:16', '1:1', '4:5']) }),
    run(s, a) {
      const seq = seqOf(s);
      const [width, height] = FORMATS[a.format];
      const used = [...new Set(Object.values(seq.items).filter((i) => i.mediaRefId && seq.tracks[i.trackId]?.kind === 'video').map((i) => i.mediaRefId!))];
      const blind = used.filter((m) => s.doc.mediaRefs[m]?.kind === 'video' && !s.world.files.find((f) => f.mediaRefId === m)?.shots);
      const subjects = subjectsFor(seq, width / height, (m) => {
        const f = s.world.files.find((x) => x.mediaRefId === m);
        if (!f?.width || !f.height) return null;
        return { aspect: f.width / f.height, shots: s.world.parts.filter((p) => p.mediaRefId === m && p.kind === 'shot').map((p) => ({ from: p.from, to: p.to, points: (p.meta.faces ?? []).map(([t, x, y, w, h]) => ({ t, x: x + w / 2, y: y + h / 2 })) })) };
      });
      // У вертикального кадра снизу и сверху кнопки площадки: субтитры уходят из-под них.
      const zone = safeZone({ width, height });
      const captions = captionTracks(seq).filter((x) => !x.locked && x.captions && x.captions.dock !== 'center' && x.captions.margin < zone[x.captions.dock]).map((x) => ({ id: 'timeline.setCaptionTrack', args: { trackId: x.id, style: { margin: zone[x.captions!.dock as 'top' | 'bottom'] } } }));
      const r = perform(s, [{ id: 'timeline.reframe', args: { width, height, subjects } }, ...captions], `кадр ${a.format}`);
      return 'ok' in r && r.ok && blind.length ? { ...r, text: `${r.text} Лица не искали в ${blind.map((m) => s.refs.short(m, 'f')).join(', ')}: там кадр стоит посередине. Точнее будет после start_job {kind: "shots"}.` } : r;
    },
  }),
  tool({
    name: 'mix_audio', about: 'Громкость: выравнивает речь и приглушает музыку, пока говорят.', access: 'edit', args: z.object({ normalize: z.boolean().default(false).describe('Выровнять громкость речи и музыки. Только если просят про громкость целиком'), duck: z.boolean().default(true).describe('Приглушать музыку под речью'), depth: z.number().min(3).max(30).default(12).describe('На сколько дБ приглушить музыку') }),
    run(s, a) {
      const seq = seqOf(s);
      const words = wordsOf(s);
      const music = new Set(backgroundTracks(seq, s.world.transcripts));
      const heard = heardItems(seq).filter((i) => i.audio && !seq.tracks[i.trackId]!.locked && !s.world.focus.protect.includes(i.id));
      const steps: { id: string; args: unknown }[] = [];
      const deaf: string[] = [];
      if (a.normalize) {
        const items = heard.flatMap((i): { id: string; by: number }[] => {
          const lufs = s.world.files.find((f) => f.mediaRefId === i.mediaRefId)?.lufs;
          if (typeof lufs !== 'number') { if (i.mediaRefId) deaf.push(i.mediaRefId); return []; }
          const want = i.audio!.role ? ROLE_TARGET[i.audio!.role] : music.has(i.trackId) ? ROLE_TARGET.music : ROLE_TARGET.speech;
          const now = Math.max(i.audio!.gain.value, ...(i.audio!.gain.keys ?? []).map((k) => k.v));
          const by = Math.min(16, fromDb(want - lufs)) / Math.max(1e-6, now);
          return Math.abs(by - 1) > 0.06 && now > 0 ? [{ id: i.id, by }] : [];
        });
        if (items.length) steps.push({ id: 'timeline.scaleGains', args: { items } });
      }
      const quiet = heard.filter((i) => music.has(i.trackId));
      if (a.duck && quiet.length && words.length) steps.push({ id: 'timeline.duck', args: { ids: quiet.map((i) => i.id), speech: union(words.map((w) => ({ from: w.from, to: w.to + S * 0.25 }))), depth: a.depth, attack: Math.round(S * 0.2), release: Math.round(S * 0.6) } });
      const unknown = deaf.length ? ` Громкость не измерена у ${[...new Set(deaf)].map((m) => s.refs.short(m, 'f')).join(', ')}: start_job {kind: "shots"}.` : '';
      if (!steps.length) return no(`менять нечего.${unknown}`);
      const r = perform(s, steps, 'звук: громкость и музыка');
      return 'ok' in r && r.ok ? { ...r, text: r.text + unknown } : r;
    },
  }),
  tool({
    name: 'apply_look', about: 'Цвет и вид на группу клипов: светлее, теплее, контрастнее (adjust), LUT, свой пресет или эффекты другого клипа.', access: 'edit', args: z.object({ clips: z.array(ref('Клип')).min(1).max(2000), lut: z.string().max(64).optional(), preset: z.string().max(64).optional(), like: ref('Клип-образец').optional(), adjust: z.object(Object.fromEntries(Object.entries(EFFECTS.basic!.params).flatMap(([k, d]) => (d.type === 'number' ? [[k, z.number().min(d.min).max(d.max).optional()]] : [])))).optional().describe('На сколько изменить нынешнее. exposure в ступенях: чуть светлее 0.3, заметно 0.8. Остальное от -100 до 100: чуть 15, заметно 40'), strength: z.number().min(0).max(1).default(1) }),
    run(s, a) {
      const seq = seqOf(s);
      const ids = a.clips.map((c) => s.refs.real(c)).filter((x): x is string => !!x && !!seq.items[x]);
      if (!ids.length) return no('таких клипов нет', ...HINTS.NOT_FOUND!);
      const adjust = Object.entries((a.adjust ?? {}) as Record<string, number | undefined>).filter((x): x is [string, number] => !!x[1]);
      if (adjust.length) {
        const own = (i: string) => seq.items[i]!.effects.find((e) => e.type === 'basic' && e.enabled && !e.maskIds.length);
        const bare = ids.filter((i) => !own(i));
        const steps: { id: string; args: unknown }[] = bare.length ? [{ id: 'timeline.pasteEffects', args: { ids: bare, effects: [{ id: 'basic', type: 'basic', version: 1, enabled: true, params: Object.fromEntries(adjust.map(([k, v]) => [k, { value: v }])), maskIds: [], seed: 0 }] } }] : [];
        for (const i of ids) {
          const e = own(i);
          if (!e) continue;
          for (const [k, v] of adjust) {
            const d = EFFECTS.basic!.params[k] as { min: number; max: number; value: number };
            steps.push({ id: 'timeline.setProperty', args: { ids: [i], path: ['effects', e.id, 'params', k], value: Math.min(d.max, Math.max(d.min, Number(e.params[k]?.value ?? d.value) + v)), at: Math.max(seq.items[i]!.start, s.world.focus.playhead) } });
          }
        }
        return perform(s, steps, 'поправил цвет');
      }
      const from = a.like ? seq.items[s.refs.real(a.like) ?? ''] : undefined;
      if (from?.effects.length) return perform(s, [{ id: 'timeline.pasteEffects', args: { ids: ids.filter((i) => i !== from.id), effects: from.effects, masks: from.masks } }], 'перенёс вид клипа');
      const preset = s.world.presets.find((p) => p.id === a.preset);
      if (preset) return perform(s, [{ id: 'timeline.pasteEffects', args: { ids, effects: preset.effects, masks: preset.masks } }], `пресет «${preset.name}»`);
      if (a.lut && s.world.luts.some((l) => l.id === a.lut)) return perform(s, [{ id: 'timeline.pasteEffects', args: { ids, effects: [{ id: 'lut', type: 'lut', version: 1, enabled: true, amount: { value: a.strength }, params: { lut: { value: a.lut } }, maskIds: [], seed: 0 }] } }], 'LUT');
      return no('нечего поставить', 'Возьмите id из read_styles: luts или presets, либо like: клип с эффектами.');
    },
  }),
  tool({
    name: 'start_job', about: 'Запускает расшифровку речи или разбор планов и ждёт конца. Нужен, только если без этого просьбу не выполнить.', access: 'job', args: z.object({ kind: z.enum(['speech', 'shots']), files: z.array(ref('Файл')).min(1).max(50) }),
    async run(s, a) {
      const files = a.files.map((f) => fileOf(s, f)).filter((f) => f !== undefined);
      if (!files.length) return no('таких файлов нет', 'Номера файлов есть в read_project.');
      const ready = (f: (typeof files)[number]) => { const own = s.world.files.find((x) => x.mediaRefId === f.id); return a.kind === 'speech' ? own?.speech : own?.shots; };
      if (files.every(ready)) return ok(`Уже готово. Читайте read_material {file: "${a.files[0]}", what: "${a.kind === 'speech' ? 'phrases' : 'shots'}"}.`);
      const r = await s.world.outside.startJob(a.kind, files.map((f) => f.id));
      if (r === 'started') return { wait: 'job' };
      if (r === 'done') return ok('Готово, материал обновлён. Перечитайте read_material или read_timeline.');
      if (r === 'failed') return no('не получилось', 'Второй раз не запускайте: работайте с тем, что есть, и скажите об этом в weak.');
      return r === 'no_consent' ? no('человек не давал на это разрешения', a.kind === 'speech' ? 'Попросите его нажать «Расшифровать речь» во вкладке «Текст».' : 'Попросите его нажать «Подготовить для ИИ» в панели помощника.') : no('сервис сейчас не работает', 'Сделайте, что можно, без него и скажите об этом.');
    },
  }),
  tool({
    name: 'check', about: 'Проверяет ролик по правилам: пустоты, резы внутри слов, субтитры, переходы.', access: 'check', args: z.object({ all: z.boolean().default(false).describe('true: и старые замечания, не только от ваших правок') }),
    run(s, a) { const list = a.all ? problemsOf(s, s.doc) : newProblems(s); return ok(list.length ? list.slice(0, 40).map((p) => problemLine(s, p)).join('\n') : 'Замечаний нет.'); },
  }),
  tool({
    name: 'ask_user', about: 'Один вопрос человеку, если ответ меняет результат. Не спрашивайте то, что можно узнать самому.', access: 'talk', args: z.object({ text: z.string().min(1).max(300), options: z.array(z.string().min(1).max(80)).max(4).default([]) }),
    run(s, a) {
      if (s.state.answer === undefined) return { wait: 'question', question: { text: a.text, options: a.options } };
      const text = s.state.answer;
      delete s.state.answer;
      return ok(`Человек ответил: ${text}`);
    },
  }),
  tool({
    name: 'take_on', about: 'Просьба крупная: пересобрать ролик, отобрать лучшее из длинного материала, поменять стиль целиком. Передаёт её основной модели, это дороже, поэтому человек подтвердит цену. Мелочь делайте сами.', access: 'talk', args: z.object({ why: z.string().min(1).max(300) }),
    run(s, a) {
      if (s.state.careful) return ok('Уже работает основная модель, продолжайте.');
      if (s.state.answer === undefined) return { wait: 'price', question: { text: a.why, options: [] } };
      delete s.state.answer;
      s.state.careful = true;
      return ok('Человек согласен. Продолжайте.');
    },
  }),
  tool({
    name: 'finish', about: 'Ответ человеку. Единственный способ закончить. Говорите только о том, что сделано и проверено.', access: 'talk',
    args: z.object({
      text: z.string().min(1).max(3000).regex(/\p{L}{2}/u, 'нужен ответ словами').describe('Ответ на языке просьбы, коротко: что сделано и где'), places: z.array(z.object({ at: time, to: time.optional(), file: ref('Файл, если место в исходнике').optional(), label: z.string().max(120) })).max(30).default([]).describe('Места, на которые можно перейти'),
      assumptions: z.array(z.string().max(300)).max(10).default([]).describe('Что решили сами'), weak: z.array(z.string().max(300)).max(10).default([]).describe('Что не вышло и что посмотреть глазами'),
      decisions: z.array(z.object({ part: saying('Фраза или план, p12'), use: z.boolean(), reason: z.string().max(300), instead: z.array(ref('Чем заменить')).max(3).default([]) })).max(300).default([]).describe('Почему взято или выброшено. Для отбора обязательно'), remember: z.string().max(300).nullable().default(null).describe('Правило на будущее, если человек просит делать так всегда. Запомнится после его согласия'),
    }),
    run(s, a) {
      // Все правки отказаны, а в ответе «готово»: человек поверит и не проверит.
      const failed = !s.state.ops.length && s.state.messages.some((m) => m.content.some((b) => b.type === 'result' && b.error && EDITS.has(b.name)));
      if (failed && !a.weak.length && s.state.rounds < 2) { s.state.rounds++; return no('ни одна правка не прошла, таймлайн прежний', 'Сделайте правку иначе. Не выходит: честно скажите, что не сделано, и напишите причину в weak.'); }
      const problems = s.state.ops.length ? newProblems(s) : [];
      const stop = problems.filter((p) => p.strict === 'stop');
      // Ассистент не говорит «готово», пока проверка не пройдена. Два круга на исправления, потом называем прямо.
      if (stop.length && s.state.rounds < 2) { s.state.rounds++; return no(`правки создали проблемы:\n${stop.slice(0, 20).map((p) => problemLine(s, p)).join('\n')}`, 'Исправьте и снова вызовите finish. Не выходит: отмените лишнее другой правкой.'); }
      return { final: {
        text: a.text, assumptions: a.assumptions, weak: a.weak, remember: a.remember,
        places: a.places.flatMap((p) => { const f = p.file ? fileOf(s, p.file) : null; return p.file && !f ? [] : [{ kind: f ? ('source' as const) : ('timeline' as const), at: p.at, ...(p.to === undefined ? {} : { to: p.to }), ...(f ? { mediaRefId: f.id } : {}), label: p.label }]; }),
        decisions: a.decisions.flatMap((d) => { const p = partOf(s, d.part); return p ? [{ mediaRefId: p.mediaRefId, from: p.from, to: p.to, action: d.use ? ('use' as const) : ('drop' as const), reason: d.reason, alternatives: d.instead.map((x) => partOf(s, x)?.id).filter((x) => x !== undefined) }] : []; }),
        problems: stop.map((p) => ({ key: p.key, at: p.at ?? null, values: p.values ?? {} })),
      } };
    },
  }),
];

const EDITS: ReadonlySet<string> = new Set(TOOLS.filter((t) => t.access === 'edit').map((t) => t.name));

/** Где фраза уже звучит на таймлайне: человеку нужен переход туда, а не в файл. */
function wherePlayed(s: Session, p: Part): string {
  const seq = seqOf(s);
  const home = Object.values(seq.items).filter((i) => i.mediaRefId === p.mediaRefId && i.sourceIn < p.to && i.sourceIn + i.duration * i.time.curve.value > p.from).sort((a, b) => a.start - b.start)[0];
  return home ? ` · на таймлайне ${sec(Math.min(endOf(home), home.start + Math.max(0, p.from - home.sourceIn) / (home.time.curve.value || 1)))}` : '';
}

/** Команда вида субтитров ждёт стиль целиком, а модель называет только то, что меняет. */
const PAIRED: ReadonlySet<string> = new Set(['removeItems', 'moveItems', 'trimItems', 'splitItems', 'setSpeed', 'slipItems', 'slideItems', 'stretchItems'].map((x) => `timeline.${x}`));
function fill(s: Session, id: string, args: Record<string, unknown>): Record<string, unknown> {
  const seq = seqOf(s);
  // В готовых инструментах поле зовётся clips, и модель переносит это имя сюда.
  if (args.ids === undefined && Array.isArray(args.clips) && args.clips.every((x) => typeof x === 'string')) { const { clips, ...rest } = args; return fill(s, id, { ...rest, ids: clips }); }
  // Музыка под монтажом остаётся на месте, как и в готовых инструментах.
  if ((id === 'timeline.moveRange' || id === 'timeline.removeRanges') && args.keep === undefined) { const own = new Set(args.trackIds as string[] | undefined); return { ...args, keep: backgroundTracks(seq, s.world.transcripts).filter((t) => !own.has(t)) }; }
  // Картинка и её звук едут вместе, как при работе мышью: иначе губы разойдутся со словами.
  if (PAIRED.has(id) && Array.isArray(args.ids)) return { ...args, ids: expand(seq, args.ids as string[]) };
  if (id === 'timeline.addTransition') {
    // Склейку модель часто называет одним клипом. Команда поняла бы это как появление из чёрного, а сосед стоит вплотную.
    const all = Object.values(seq.items);
    const cuts = (Array.isArray(args.cuts) ? (args.cuts as { fromItemId?: string | null; toItemId?: string | null }[]) : []).map((c) => {
      const [from, to] = [seq.items[c.fromItemId ?? ''], seq.items[c.toItemId ?? '']];
      if (to && !c.fromItemId) { const x = all.find((i) => i.trackId === to.trackId && endOf(i) === to.start); return x ? { ...c, fromItemId: x.id } : c; }
      if (from && !c.toItemId) { const x = all.find((i) => i.trackId === from.trackId && i.start === endOf(from)); return x ? { ...c, toItemId: x.id } : c; }
      return c;
    });
    return { duration: S, align: 'center', missing: 'repeat', ...args, ...(cuts.length ? { cuts } : {}) };
  }
  if (id === 'timeline.setFade' && args.duration === undefined) {
    const own = (args.ids as string[] | undefined)?.map((i) => seq.items[i]?.audio?.[args.edge === 'in' ? 'fadeIn' : 'fadeOut'] ?? 0) ?? [];
    return own.every((x) => !x) ? { ...args, duration: S } : args;
  }
  if (id === 'timeline.addGraphic') {
    const t = args.text as { content?: unknown; style?: object } | undefined;
    return { ...args, graphic: { ...defaultGraphic(), ...(args.graphic as object | undefined) }, ...(t ? { text: { ...defaultText(''), ...t, style: { ...defaultStyle(), ...t.style } } } : {}) };
  }
  if (id !== 'timeline.setCaptionTrack') return args;
  // Размер и цвет букв лежат на уровень глубже, чем место и плашка.
  const inner = Object.keys(defaultStyle());
  const flat = (args.style ?? {}) as Record<string, unknown> & { style?: object };
  const lifted = Object.fromEntries(Object.entries(flat).filter(([k]) => inner.includes(k)));
  const style = Object.keys(lifted).length ? { ...Object.fromEntries(Object.entries(flat).filter(([k]) => !inner.includes(k))), style: { ...lifted, ...flat.style } } : (args.style as { style?: object } | undefined);
  const now = seq.tracks[String(args.trackId)]?.captions?.style;
  return style?.style && now ? { ...args, style: { ...style, style: { ...now, ...style.style } } } : args;
}
