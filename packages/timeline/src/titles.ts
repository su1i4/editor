import {
  captionStyleSchema, defaultCaptionStyle, graphicSchema, type CaptionStyle, runsOf, shapeSchema, textRunSchema, textSchema, tokensOf, type Item, type TextBlock, type TextStyle, type Tick, type Track,
} from '@editor/schema';
import { rewrite, wordTimes } from './caption-words.js';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { defaultMotion } from './items.js';
import { endOf, SequenceEdit } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const tick = z.int();
const seq = { sequenceId: id };
const ids = z.array(id).min(1);

const blank = (o: { id: string; trackId: string; kind: Item['kind']; start: Tick; duration: Tick }): Item => ({
  ...o, sourceIn: 0, enabled: true, time: { curve: { value: 1 }, reverse: false, interpolation: 'nearest' }, motion: defaultMotion(), opacity: { value: 1 }, blend: 'normal', effects: [], masks: [],
});

/** TX-01, TX-04. Титр или фигура на видеодорожке. */
export const addGraphic = defineCommand({
  id: 'timeline.addGraphic',
  args: z.object({
    ...seq, trackId: id, at: tick.min(0), duration: tick.positive(), text: textSchema.optional(), shape: shapeSchema.optional(), graphic: graphicSchema,
    x: z.number().optional(), y: z.number().optional(),
  }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const track = e.track(a.trackId);
    if (track.locked) refuse('LOCKED');
    if (track.kind !== 'video' || !a.text === !a.shape) refuse('NOT_FOUND');
    const start = e.snap(a.at);
    const duration = Math.max(e.step, e.snap(a.duration));
    e.clear(track.id, start, start + duration);
    const item = blank({ id: e.newId(), trackId: track.id, kind: a.text ? 'text' : 'shape', start, duration });
    e.put({
      ...item, graphic: a.graphic, ...(a.text ? { text: a.text } : {}), ...(a.shape ? { shape: a.shape } : {}),
      motion: { ...item.motion, ...(a.x === undefined ? {} : { x: { value: a.x } }), ...(a.y === undefined ? {} : { y: { value: a.y } }) },
    });
    return e.finish();
  },
});

/** Куски с одинаковым стилем склеиваются, хвост со стилем блока не хранится. */
function pack(t: TextBlock, pieces: { to: number; style: Partial<TextStyle> }[]): TextBlock {
  const out: { to: number; style: Partial<TextStyle> }[] = [];
  for (const p of pieces) {
    const own = Object.fromEntries(Object.entries(p.style).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(t.style[k as keyof TextStyle])));
    const last = out.at(-1);
    if (p.to <= (last?.to ?? 0)) continue;
    if (last && JSON.stringify(last.style) === JSON.stringify(own)) last.to = p.to;
    else out.push({ to: p.to, style: own });
  }
  while (out.length && !Object.keys(out.at(-1)!.style).length) out.pop();
  const { runs: _old, ...rest } = t;
  return out.length ? { ...rest, runs: out } : rest;
}
/** Новый текст: знаки, которые не менялись, сохраняют свой стиль. */
export function retype(t: TextBlock, content: string): TextBlock {
  if (content === t.content) return t;
  let head = 0;
  while (head < Math.min(content.length, t.content.length) && content[head] === t.content[head]) head++;
  let tail = 0;
  while (tail < Math.min(content.length, t.content.length) - head && content.at(-1 - tail) === t.content.at(-1 - tail)) tail++;
  // Какому старому знаку соответствует каждый новый. -1: его только что набрали.
  const from: number[] = [];
  for (let k = 0; k < content.length; k++) from.push(k < head ? k : k >= content.length - tail ? k - content.length + t.content.length : -1);
  const [a, b] = [t.content.slice(head, t.content.length - tail), content.slice(head, content.length - tail)];
  if (a.length && b.length && a.length * b.length <= 1_000_000) {
    // Правок могло быть несколько сразу: ищем самую длинную общую часть.
    const w = b.length + 1;
    const len = new Uint32Array((a.length + 1) * w);
    for (let x = a.length - 1; x >= 0; x--) for (let y = b.length - 1; y >= 0; y--) len[x * w + y] = a[x] === b[y] ? len[(x + 1) * w + y + 1]! + 1 : Math.max(len[(x + 1) * w + y]!, len[x * w + y + 1]!);
    for (let x = 0, y = 0; x < a.length && y < b.length;) {
      if (a[x] === b[y]) from[head + y++] = head + x++;
      else if (len[(x + 1) * w + y]! >= len[x * w + y + 1]!) x++;
      else y++;
    }
  }
  const runs = runsOf(t);
  const pieces: { to: number; style: Partial<TextStyle> }[] = [];
  // Новые буквы берут стиль той, после которой их набрали.
  let last = from.find((x) => x >= 0) ?? 0;
  for (let k = 0; k < content.length; k++) {
    if (from[k]! >= 0) last = from[k]!;
    const { style } = runs.find((r) => last < r.to) ?? runs.at(-1)!;
    if (pieces.length && pieces.at(-1)!.style === style) pieces.at(-1)!.to = k + 1;
    else pieces.push({ to: k + 1, style });
  }
  return pack({ ...t, content }, pieces);
}
/** Стиль для знаков [from, to). */
export function restyle(t: TextBlock, from: number, to: number, patch: Partial<TextStyle>): TextBlock {
  if (from <= 0 && to >= t.content.length) return pack({ ...t, style: { ...t.style, ...patch } }, (t.runs ?? []).map((r) => ({ to: r.to, style: Object.fromEntries(Object.entries(r.style).filter(([k]) => !(k in patch))) })));
  const pieces: { to: number; style: Partial<TextStyle> }[] = [];
  for (const r of runsOf(t)) {
    const [a, b] = [Math.max(r.from, from), Math.min(r.to, to)];
    if (a >= b) { pieces.push({ to: r.to, style: r.style }); continue; }
    if (a > r.from) pieces.push({ to: a, style: r.style });
    pieces.push({ to: b, style: { ...r.style, ...patch } });
    if (b < r.to) pieces.push({ to: r.to, style: r.style });
  }
  return pack(t, pieces);
}

/** Правка титра: сам текст, стиль всего блока или его части, всё остальное в block. */
export const editText = defineCommand({
  id: 'timeline.editText',
  args: z.object({
    ...seq, ids, content: z.string().max(20_000).optional(), style: textRunSchema.optional(), range: z.object({ from: z.int().min(0), to: z.int().min(0) }).optional(),
    block: textSchema.pick({ align: true, leading: true, gap: true, width: true }).partial().optional(),
  }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => i.text);
    if (!items.length) refuse('NOTHING');
    for (const i of items) {
      let text = i.text!;
      if (a.content !== undefined) text = retype(text, a.content);
      if (a.style) text = restyle(text, a.range?.from ?? 0, a.range?.to ?? text.content.length, a.style as Partial<TextStyle>);
      if (a.block) text = { ...text, ...(a.block as Partial<TextBlock>) };
      e.put({ ...i, text });
    }
    return e.finish();
  },
});

export const editShape = defineCommand({
  id: 'timeline.editShape',
  args: z.object({ ...seq, ids, patch: shapeSchema.omit({ kind: true }).partial() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => i.shape);
    if (!items.length) refuse('NOTHING');
    for (const i of items) e.put({ ...i, shape: { ...i.shape!, ...(a.patch as Partial<NonNullable<Item['shape']>>) } });
    return e.finish();
  },
});

/** Обводки, тени, подложка, вырезание и анимация. null в anim убирает её часть. */
export const editGraphic = defineCommand({
  id: 'timeline.editGraphic',
  args: z.object({
    ...seq, ids, patch: graphicSchema.omit({ anim: true }).partial().optional(),
    anim: z.object({ in: graphicSchema.shape.anim.shape.in.nullable(), out: graphicSchema.shape.anim.shape.out.nullable(), loop: graphicSchema.shape.anim.shape.loop.nullable() }).partial().optional(),
  }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => i.graphic);
    if (!items.length) refuse('NOTHING');
    for (const i of items) {
      const anim = Object.fromEntries(Object.entries({ ...i.graphic!.anim, ...a.anim }).filter(([, v]) => v));
      e.put({ ...i, graphic: { ...i.graphic!, ...(a.patch as object), anim } });
    }
    return e.finish();
  },
});

// ---------- субтитры (TX-21) ----------

const own = captionStyleSchema.shape;
/** null убирает: выключить подсветку, вернуть обычные правила. undefined до диска не доживает. */
const lookPatch = captionStyleSchema.partial().extend({ active: own.active.unwrap().nullable().optional(), keywords: own.keywords.unwrap().nullable().optional(), speakers: own.speakers.unwrap().nullable().optional(), rules: own.rules.unwrap().nullable().optional() });
const EXTRA = new Set(['active', 'keywords', 'speakers', 'rules']);
const withLook = (was: CaptionStyle | undefined, patch: z.output<typeof lookPatch> | undefined): CaptionStyle =>
  Object.fromEntries(Object.entries({ ...(was ?? defaultCaptionStyle()), ...patch }).filter(([k, v]) => v !== undefined && !(v === null && EXTRA.has(k)))) as CaptionStyle;

export const addCaptionTrack = defineCommand({
  id: 'timeline.addCaptionTrack',
  args: z.object({
    ...seq, language: z.string().min(1).max(20), name: z.string().trim().min(1).max(200),
    style: lookPatch.optional(),
    cues: z.array(z.object({ start: tick.min(0), end: tick, text: z.string().min(1).max(5000), speaker: z.string().max(200).optional(), words: z.array(z.tuple([tick, tick])).max(2000).optional(), keys: z.array(z.int().min(0)).max(200).optional() })).max(20_000).default([]),
  }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const old = e.tracks('caption');
    if (old.length >= 20) refuse('BLOCKED');
    const track: Track = {
      id: e.newId(), kind: 'caption', name: a.name, language: a.language, captions: withLook(old[0]?.captions, a.style),
      locked: false, syncLock: true, muted: false, solo: false, hidden: false,
    };
    const made = new SequenceEdit(e.finish({ trackOrder: [...e.seq.trackOrder, track.id], tracks: { ...e.seq.tracks, [track.id]: track } }), a.sequenceId, { newId: () => e.newId() });
    let busy = 0;
    for (const c of [...a.cues].sort((x, y) => x.start - y.start)) {
      // Реплики в файле бывают внахлёст: следующая начинается там, где кончилась прошлая.
      const start = Math.max(busy, made.snap(c.start));
      const end = Math.max(start + made.step, made.snap(c.end));
      made.put({ ...blank({ id: e.newId(), trackId: track.id, kind: 'caption', start, duration: end - start }), caption: { content: c.text, language: a.language, ...(c.speaker ? { speaker: c.speaker } : {}), ...(c.words?.length === tokensOf(c.text).length ? { words: c.words.map(([x, y]): [number, number] => [x + c.start - start, y + c.start - start]) } : {}), ...(c.keys?.length ? { keys: c.keys } : {}) } });
      busy = end;
    }
    return made.finish();
  },
});
export const setCaptionTrack = defineCommand({
  id: 'timeline.setCaptionTrack',
  args: z.object({ ...seq, trackId: id, language: z.string().min(1).max(20).optional(), style: lookPatch.optional(), all: z.boolean().default(false) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const own = e.track(a.trackId);
    if (own.kind !== 'caption') refuse('NOT_FOUND');
    const tracks = { ...e.seq.tracks };
    for (const t of a.all ? e.tracks('caption') : [own]) tracks[t.id] = { ...t, captions: withLook(t.captions, a.style), ...(a.language && t.id === own.id ? { language: a.language } : {}) };
    return e.finish({ tracks });
  },
});
export const addCaption = defineCommand({
  id: 'timeline.addCaption',
  args: z.object({ ...seq, trackId: id, at: tick.min(0), duration: tick.positive(), content: z.string().max(5000) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const track = e.track(a.trackId);
    if (track.locked) refuse('LOCKED');
    if (track.kind !== 'caption') refuse('NOT_FOUND');
    const start = e.snap(a.at);
    if (e.on(track.id).some((i) => i.start <= start && endOf(i) > start)) refuse('BLOCKED');
    const next = e.on(track.id).find((i) => i.start > start);
    const duration = Math.min(Math.max(e.step, e.snap(a.duration)), next ? next.start - start : Infinity);
    e.put({ ...blank({ id: e.newId(), trackId: track.id, kind: 'caption', start, duration }), caption: { content: a.content, language: track.language ?? 'ru' } });
    return e.finish();
  },
});
export const editCaption = defineCommand({
  id: 'timeline.editCaption',
  args: z.object({ ...seq, itemId: id, content: z.string().max(5000).optional(), speaker: z.string().max(200).nullable().optional(), keys: z.array(z.int().min(0)).max(200).optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const i = e.editable([a.itemId])[0]!;
    if (!i.caption) return refuse('NOTHING');
    const { speaker: was, keys, ...rest } = a.content === undefined || a.content === i.caption.content ? i.caption : rewrite(i.caption, a.content, i.duration);
    const speaker = a.speaker === undefined ? was : a.speaker;
    const marked = a.keys === undefined ? keys : [...new Set(a.keys)].filter((k) => k < tokensOf(rest.content).length).sort((x, y) => x - y);
    e.put({ ...i, caption: { ...rest, ...(speaker ? { speaker } : {}), ...(marked?.length ? { keys: marked } : {}) } });
    return e.finish();
  },
});
/** Делит реплику по месту в тексте. at нет: время делится по доле знаков. */
export const splitCaption = defineCommand({
  id: 'timeline.splitCaption',
  args: z.object({ ...seq, itemId: id, char: z.int().positive(), at: tick.optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const i = e.editable([a.itemId])[0]!;
    const text = i.caption?.content ?? refuse('NOTHING');
    const [left, right] = [text.slice(0, a.char).trim(), text.slice(a.char).trim()];
    if (!left || !right) refuse('NOTHING');
    const n = tokensOf(left).length;
    const times = i.caption!.words && tokensOf(text).length === n + tokensOf(right).length ? wordTimes(i.caption!, i.duration) : null;
    const at = e.snap(a.at ?? (times ? i.start + (times[n - 1]![1] + times[n]![0]) / 2 : i.start + (i.duration * a.char) / text.length));
    if (at <= i.start || at >= endOf(i)) refuse('NOTHING');
    const { words: _words, keys = [], ...own } = i.caption!;
    const half = (content: string, from: number, to: number, shift: number) => {
      const marked = keys.filter((k) => k >= from && k < to).map((k) => k - from);
      return { ...own, content, ...(times ? { words: times.slice(from, to).map(([x, y]): [number, number] => [x - shift, y - shift]) } : {}), ...(marked.length ? { keys: marked } : {}) };
    };
    e.put({ ...i, duration: at - i.start, caption: half(left, 0, n, 0) });
    e.put({ ...i, id: e.newId(), start: at, duration: endOf(i) - at, caption: half(right, n, Infinity, at - i.start) });
    return e.finish();
  },
});
/** Соседние реплики одной дорожки становятся одной. */
export const mergeCaptions = defineCommand({
  id: 'timeline.mergeCaptions',
  args: z.object({ ...seq, ids: z.array(id).min(2) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => i.caption).sort((x, y) => x.start - y.start);
    const [first] = items;
    if (!first || items.length < 2 || items.some((i) => i.trackId !== first.trackId)) return refuse('NOTHING');
    const own = new Set(items.map((i) => i.id));
    const end = endOf(items.at(-1)!);
    if (e.on(first.trackId).some((i) => !own.has(i.id) && i.start >= first.start && i.start < end)) refuse('BLOCKED');
    for (const i of items) e.remove(i);
    const timed = items.some((i) => i.caption!.words);
    const words = items.flatMap((i) => wordTimes(i.caption!, i.duration).map(([x, y]): [number, number] => [x + i.start - first.start, y + i.start - first.start]));
    let before = 0;
    const keys = items.flatMap((i) => { const marked = (i.caption!.keys ?? []).map((k) => k + before); before += tokensOf(i.caption!.content).length; return marked; });
    const { words: _words, keys: _keys, ...said } = first.caption!;
    e.put({ ...first, duration: end - first.start, caption: { ...said, content: items.map((i) => i.caption!.content).join(' '), ...(timed ? { words } : {}), ...(keys.length ? { keys } : {}) } });
    return e.finish();
  },
});
