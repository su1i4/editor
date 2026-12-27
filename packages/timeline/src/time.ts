import { sourceOffset, SPEED_PRESET_KEYS, SPEED_PRESETS, valueAt, type Item, type Key } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { sourceAt } from './query.js';
import { endOf, isFrozen, SequenceEdit, usedOf } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const tick = z.int();
const seq = { sequenceId: id };
const ids = z.array(id).min(1);
const handle = z.object({ x: z.number().min(0).max(1), y: z.number().min(-10).max(10) });

/** Клипы с материалом, у которого есть своё время. Картинка и слой коррекции не в счёт. */
const timed = (e: SequenceEdit, list: string[]) => {
  const items = e.editable(list).filter((i) => e.sourceLength(i) !== null);
  return items.length ? items : refuse('NOTHING');
};
/** Материала не хватило: клип отдаёт столько кадров, сколько есть. */
function fit(e: SequenceEdit, i: Item): Item {
  const length = e.sourceLength(i);
  if (length === null || usedOf(i) <= length) return i;
  let duration = i.duration;
  while (duration > e.step && sourceOffset(i.time.curve, duration) > length) duration -= e.step;
  return usedOf({ ...i, duration }) > length ? refuse('SHORT_SOURCE', i.id) : { ...i, duration };
}

/** CL-04, CL-06. Задом наперёд, высота голоса, промежуточные кадры. */
export const setTime = defineCommand({
  id: 'timeline.setTime',
  args: z.object({ ...seq, ids, reverse: z.boolean().optional(), keepPitch: z.boolean().optional(), interpolation: z.enum(['nearest', 'blend', 'flow']).optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    for (const i of timed(e, a.ids)) {
      e.put({ ...i, time: {
        ...i.time, reverse: isFrozen(i) ? false : (a.reverse ?? i.time.reverse), interpolation: a.interpolation ?? i.time.interpolation,
        ...(a.keepPitch === undefined ? {} : { keepPitch: a.keepPitch }),
      } });
    }
    return e.finish();
  },
});

/**
 * CL-05. Кривая скорости. Клип остаётся на месте и той же длины, меняется только то, сколько материала он берёт.
 * Пустой список ключей возвращает среднюю скорость.
 */
export const setSpeedCurve = defineCommand({
  id: 'timeline.setSpeedCurve',
  args: z.object({ ...seq, ids, keys: z.array(z.object({ t: tick, v: z.number().min(0).max(100), interp: z.enum(['linear', 'hold', 'bezier']), in: handle.optional(), out: handle.optional() })).max(200) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const keys = [...new Map(a.keys.map((k) => [k.t, k])).values()].sort((x, y) => x.t - y.t) as Key<number>[];
    if (keys.length && keys.every((k) => k.v === 0)) refuse('NOTHING');
    for (const i of timed(e, a.ids)) {
      const average = Math.min(100, Math.max(0.01, usedOf(i) / i.duration || 1));
      e.put(fit(e, { ...i, time: { ...i.time, curve: keys.length ? { value: average, keys } : { value: average } } }));
    }
    return e.finish();
  },
});

/** Готовый разгон, растянутый на длину каждого клипа. */
export const applySpeedPreset = defineCommand({
  id: 'timeline.applySpeedPreset',
  args: z.object({ ...seq, ids, preset: z.enum(SPEED_PRESET_KEYS as [string, ...string[]]) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    for (const i of timed(e, a.ids)) {
      const keys = SPEED_PRESETS[a.preset as keyof typeof SPEED_PRESETS].map(([at, v]): Key<number> => ({ t: Math.round((at * i.duration) / e.step) * e.step, v, interp: 'bezier', out: { x: 0.42, y: 0 }, in: { x: 0.58, y: 1 } }));
      e.put(fit(e, { ...i, time: { ...i.time, curve: { value: 1, keys: [...new Map(keys.map((k) => [k.t, k])).values()] } } }));
    }
    return e.finish();
  },
});

/** CL-04. duration: вставить стоп-кадр этой длины, всё правее сдвигается. null: весь клип замирает на этом кадре. */
export const freezeFrame = defineCommand({
  id: 'timeline.freezeFrame',
  args: z.object({ ...seq, ids, at: tick, duration: tick.positive().nullable() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const at = e.snap(a.at);
    const items = timed(e, a.ids).filter((i) => e.track(i.trackId).kind === 'video' && at >= i.start && at < endOf(i));
    if (!items.length) refuse('NOTHING');
    const still = (i: Item): Item => {
      const length = e.sourceLength(i)!;
      return { ...i, sourceIn: Math.max(0, Math.min(length - 1, sourceAt(i, at) - (i.time.reverse ? 1 : 0))), time: { curve: { value: 0 }, reverse: false, interpolation: 'nearest' } };
    };
    if (a.duration === null) {
      for (const i of items) e.put(still(i));
      return e.finish();
    }
    const duration = Math.max(e.step, e.snap(a.duration));
    const frozen = items.map((i) => {
      // Движение, эффекты и маски стоят так, как были на этом кадре.
      const { linkId: _own, ...rest } = still(i);
      return freezeKeys({ ...rest, id: e.newId(), start: at, duration }, at - i.start);
    });
    e.open(at, duration, e.synced(items.map((i) => i.trackId)));
    for (const i of frozen) e.put(i);
    return e.finish();
  },
});

/** Ключи клипа превращаются в значения на момент t. */
function freezeKeys(i: Item, t: number): Item {
  const walk = (node: unknown): unknown => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(walk);
    if ('value' in node) return (node as { keys?: unknown[] }).keys?.length ? { value: valueAt(node as never, t) } : node;
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
  };
  return { ...i, motion: walk(i.motion), opacity: walk(i.opacity), effects: walk(i.effects), masks: walk(i.masks), ...(i.trackers ? { trackers: walk(i.trackers) } : {}) } as Item;
}
