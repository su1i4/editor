import { TRANSITION_ALIGNS, transitionDef, type Item, type ParamDef, type ProjectDoc, type Sequence, type Tick, type Transition, type TransitionAlign } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { endOf, SequenceEdit } from './sequence-edit.js';
import { fitParam } from './properties.js';

const id = z.string().min(1).max(64);
const tick = z.int();
const seq = { sequenceId: id };

/** Склейка: конец одного клипа, начало другого или только одно из двух. */
export type Cut = { trackId: string; fromItemId?: string | undefined; toItemId?: string | undefined; at: Tick };
const cutSchema = z.object({ trackId: id, fromItemId: id.optional(), toItemId: id.optional() });

/** Склейки у этих клипов. Без соседа встык край клипа тоже склейка: переход уходит в пустоту. */
export function cutsOf(s: Sequence, ids: Iterable<string>, o: { open?: boolean } = {}): Cut[] {
  const chosen = new Set(ids);
  const out = new Map<string, Cut>();
  const starts = new Map<string, Item>();
  const ends = new Map<string, Item>();
  for (const i of Object.values(s.items)) { starts.set(`${i.trackId} ${i.start}`, i); ends.set(`${i.trackId} ${endOf(i)}`, i); }
  for (const key of chosen) {
    const i = s.items[key];
    if (!i) continue;
    for (const at of [i.start, endOf(i)]) {
      const [a, b] = [ends.get(`${i.trackId} ${at}`), starts.get(`${i.trackId} ${at}`)];
      // Выделено несколько клипов: берём склейки между ними, внешние края не трогаем.
      if (a && b ? chosen.size > 1 && !(chosen.has(a.id) && chosen.has(b.id)) : !o.open) continue;
      out.set(`${i.trackId} ${at}`, { trackId: i.trackId, at, ...(a ? { fromItemId: a.id } : {}), ...(b ? { toItemId: b.id } : {}) });
    }
  }
  return [...out.values()].sort((x, y) => x.at - y.at);
}
/** Ближайшая к моменту склейка на дорожке. */
export function nearestCut(s: Sequence, trackId: string, at: Tick): Cut | null {
  const own = Object.values(s.items).filter((i) => i.trackId === trackId);
  const cuts = cutsOf(s, own.map((i) => i.id));
  return cuts.sort((x, y) => Math.abs(x.at - at) - Math.abs(y.at - at))[0] ?? null;
}

export function alignOf(t: Transition, s: Sequence): TransitionAlign | null {
  const cut = t.toItemId ? s.items[t.toItemId]?.start : undefined;
  if (!t.fromItemId || cut === undefined) return null;
  if (cut === t.start) return 'start';
  if (cut === t.start + t.duration) return 'end';
  return 'center';
}
const placed = (cut: Tick, duration: Tick, align: TransitionAlign, step: Tick) => cut - (align === 'start' ? 0 : align === 'end' ? duration : Math.floor(duration / 2 / step) * step);

/** Сколько кадров не хватает за краями клипов этого перехода. */
export function missingHandles(e: SequenceEdit, t: Pick<Transition, 'fromItemId' | 'toItemId' | 'start' | 'duration'>): { tail: Tick; head: Tick } {
  const [a, b] = [t.fromItemId ? e.find(t.fromItemId) : undefined, t.toItemId ? e.find(t.toItemId) : undefined];
  if (!a || !b) return { tail: 0, head: 0 };
  return { tail: Math.max(0, t.start + t.duration - endOf(a) - e.handles(a).tail), head: Math.max(0, b.start - t.start - e.handles(b).head) };
}

/** Хватит ли клипам материала для такого перехода. Спрашивает интерфейс, прежде чем поставить. */
export function lacksHandles(doc: ProjectDoc, sequenceId: string, a: { cuts: Omit<Cut, 'at'>[]; duration: Tick; align: TransitionAlign }): boolean {
  const e = new SequenceEdit(doc, sequenceId, { newId: () => '' });
  return a.cuts.some((c) => {
    const to = c.toItemId ? e.find(c.toItemId) : undefined;
    if (!to || !c.fromItemId) return false;
    const duration = Math.max(e.step, e.snap(a.duration));
    const m = missingHandles(e, { ...c, start: placed(to.start, duration, a.align, e.step), duration });
    return m.tail + m.head > 0;
  });
}

const newTransition = (e: SequenceEdit, type: string, base: Omit<Transition, 'id' | 'type' | 'params' | 'seed'>): Transition => {
  const def = transitionDef(type) ?? refuse('NOT_FOUND');
  return { ...base, id: e.newId(), type, params: Object.fromEntries(Object.entries(def.params).map(([k, p]) => [k, { value: p.value }])), seed: 1 + Object.keys(e.seq.transitions).length };
};

/**
 * Ставит переход на склейки. missing: чего делать, если за краем клипа нет материала.
 * repeat: крайний кадр повторяется. trim: клипы укорачиваются, всё правее сдвигается.
 */
export const addTransition = defineCommand({
  id: 'timeline.addTransition',
  args: z.object({ ...seq, cuts: z.array(cutSchema).min(1).max(5000), type: id, duration: tick.positive(), align: z.enum(TRANSITION_ALIGNS), missing: z.enum(['repeat', 'trim']) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const def = transitionDef(a.type) ?? refuse('NOT_FOUND');
    const duration = Math.max(e.step * (a.align === 'center' ? 2 : 1), e.snap(a.duration));
    const made: { t: Transition; before: Tick }[] = [];
    const taken = new Set<string>();
    const cuts = a.cuts.map((c) => ({ c, at: (c.toItemId && e.find(c.toItemId)?.start) || 0 })).sort((x, y) => y.at - x.at);
    for (const { c } of cuts) {
      // Предыдущая склейка могла укоротить и эти клипы, поэтому берём их заново.
      const was = { from: c.fromItemId ? e.find(c.fromItemId) : undefined, to: c.toItemId ? e.find(c.toItemId) : undefined };
      const track = e.track(c.trackId);
      if (track.locked || track.kind === 'caption') continue;
      if ((track.kind === 'audio') !== (def.group === 'sound')) continue;
      if ((!was.from && !was.to) || [was.from, was.to].some((i) => i && i.trackId !== c.trackId)) refuse('NOT_FOUND');
      if (was.from && was.to && endOf(was.from) !== was.to.start) refuse('NOTHING');
      const cut = was.to ? was.to.start : endOf(was.from!);
      const base = { trackId: c.trackId, ...(was.from ? { fromItemId: was.from.id } : {}), ...(was.to ? { toItemId: was.to.id } : {}) };
      const start = was.from && was.to ? placed(cut, duration, a.align, e.step) : was.to ? cut : cut - duration;
      if (a.missing === 'trim' && was.from && was.to) {
        const m = missingHandles(e, { ...base, start, duration });
        const [tail, head] = [Math.min(m.tail, was.from.duration - e.step), Math.min(m.head, was.to.duration - e.step)];
        if (tail + head > 0) {
          const tracks = e.synced([c.trackId]);
          const links = new Map<string, string>();
          for (const t of tracks) e.clear(t, cut - tail, cut + head, links);
          e.shift(cut + head, -(tail + head), tracks);
        }
      }
      made.push({ t: newTransition(e, a.type, { ...base, start, duration }), before: cut - start });
      if (was.from) taken.add(`end ${was.from.id}`);
      if (was.to) taken.add(`start ${was.to.id}`);
    }
    if (!made.length) refuse(a.cuts.some((c) => e.track(c.trackId).locked) ? 'LOCKED' : 'NOTHING');
    // На одной склейке один переход: новый встаёт на место старого.
    const kept = Object.values(e.seq.transitions).filter((t) => !taken.has(`end ${t.fromItemId}`) && !taken.has(`start ${t.toItemId}`));
    // Пока укорачивали клипы, склейки могли уехать.
    const settled = made.filter(({ t }) => [t.fromItemId, t.toItemId].every((i) => !i || e.find(i))).map(({ t, before }) => ({ ...t, start: (t.toItemId ? e.find(t.toItemId)!.start : endOf(e.find(t.fromItemId!)!)) - before }));
    return e.finish({ transitions: Object.fromEntries([...kept, ...settled].map((t) => [t.id, t])) });
  },
});

const fits = (def: ParamDef, v: unknown): boolean => {
  try {
    fitParam(def, v);
    return true;
  } catch {
    return false;
  }
};
const one = (e: SequenceEdit, transitionId: string): Transition => {
  const t = Object.hasOwn(e.seq.transitions, transitionId) ? e.seq.transitions[transitionId]! : refuse('NOT_FOUND');
  return e.track(t.trackId).locked ? refuse('LOCKED') : t;
};
const replace = (e: SequenceEdit, next: Transition) => e.finish({ transitions: { ...e.seq.transitions, [next.id]: next } });

export const updateTransition = defineCommand({
  id: 'timeline.updateTransition',
  args: z.object({ ...seq, transitionId: id, type: id.optional(), align: z.enum(TRANSITION_ALIGNS).optional(), start: tick.optional(), duration: tick.positive().optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const t = one(e, a.transitionId);
    const [from, to] = [t.fromItemId ? e.find(t.fromItemId) : undefined, t.toItemId ? e.find(t.toItemId) : undefined];
    let next = t;
    if (a.type && a.type !== t.type) {
      const def = transitionDef(a.type) ?? refuse('NOT_FOUND');
      if ((def.group === 'sound') !== (transitionDef(t.type)?.group === 'sound')) refuse('NOTHING');
      const fresh = newTransition(e, a.type, t);
      // Общие параметры переезжают: направление и центр не сбрасываются.
      next = { ...fresh, id: t.id, seed: t.seed ?? 1, params: Object.fromEntries(Object.entries(fresh.params).map(([k, p]) => [k, t.params[k] && fits(def.params[k]!, t.params[k]!.value) ? t.params[k]! : p])) };
    }
    const cut = to ? to.start : endOf(from!);
    let duration = Math.max(e.step, e.snap(a.duration ?? t.duration));
    let start = a.start === undefined ? t.start : e.snap(a.start);
    if (from && to) {
      if (a.align) start = placed(cut, duration, a.align, e.step);
      else if (a.start === undefined && a.duration !== undefined) start = placed(cut, duration, alignOf(t, e.seq) ?? 'center', e.step);
      start = Math.min(cut, start);
      duration = Math.max(duration, cut - start, e.step);
    } else start = to ? cut : cut - duration;
    // Соседний переход не даёт залезть на себя.
    for (const o of Object.values(e.seq.transitions)) {
      if (o.id === t.id || o.trackId !== t.trackId) continue;
      if (o.start < t.start && o.start + o.duration > start) { duration -= o.start + o.duration - start; start = o.start + o.duration; }
      if (o.start > t.start && o.start < start + duration) duration = o.start - start;
    }
    return duration < e.step ? refuse('BLOCKED') : replace(e, { ...next, start, duration });
  },
});

export const setTransitionParam = defineCommand({
  id: 'timeline.setTransitionParam',
  args: z.object({ ...seq, transitionId: id, name: id, value: z.unknown() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const t = one(e, a.transitionId);
    const def = transitionDef(t.type)?.params[a.name] ?? refuse('NOT_FOUND');
    const value = def.type === 'image' ? (a.value === '' || (typeof a.value === 'string' && Object.hasOwn(doc.mediaRefs, a.value)) ? a.value : refuse('NOT_FOUND')) : fitParam(def, a.value);
    if (value === undefined) refuse('NOTHING');
    return replace(e, { ...t, params: { ...t.params, [a.name]: { value } } });
  },
});

export const removeTransitions = defineCommand({
  id: 'timeline.removeTransitions',
  args: z.object({ ...seq, transitionIds: z.array(id).min(1) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const gone = new Set(a.transitionIds.map((t) => one(e, t).id));
    return e.finish({ transitions: Object.fromEntries(Object.entries(e.seq.transitions).filter(([k]) => !gone.has(k))) });
  },
});

/** Переходы, которым не хватает материала за краем клипов, и сколько его не хватает. */
export function shortTransitions(doc: ProjectDoc, sequenceId: string): { id: string; lack: Tick }[] {
  const e = new SequenceEdit(doc, sequenceId, { newId: () => '' });
  return Object.values(e.seq.transitions).flatMap((t) => { const m = missingHandles(e, t); return m.tail + m.head > 0 ? [{ id: t.id, lack: m.tail + m.head }] : []; });
}
