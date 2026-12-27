import { effectDef, effectSchema, MAX_GRADES, MAX_STILLS, projectDocSchema, type Effect, type Item, type Mask } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { copies } from './properties.js';
import { SequenceEdit } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const seq = { sequenceId: id };
const name = z.string().trim().min(1).max(100);
type Grade = { effects: Effect[]; masks: Mask[] };

const isColor = (e: Effect) => effectDef(e.type)?.group === 'color';
/** Цветокоррекция клипа отдельно от остального. Маска, которой пользуется и другой эффект, остаётся клипу. */
export function gradeOf(i: Pick<Item, 'effects' | 'masks'>): Grade {
  const effects = i.effects.filter(isColor);
  const others = new Set(i.effects.filter((e) => !isColor(e)).flatMap((e) => e.maskIds));
  const mine = new Set(effects.flatMap((e) => e.maskIds).filter((m) => !others.has(m)));
  return { effects, masks: i.masks.filter((m) => mine.has(m.id)) };
}
/** Ставит другую цветокоррекцию на место прежней. */
function regrade(i: Item, next: Grade): Item {
  const old = gradeOf(i);
  const gone = new Set(old.masks.map((m) => m.id));
  const first = i.effects.findIndex(isColor);
  const at = first < 0 ? 0 : i.effects.slice(0, first).length;
  const rest = i.effects.filter((e) => !isColor(e));
  return { ...i, effects: [...rest.slice(0, at), ...next.effects, ...rest.slice(at)], masks: [...i.masks.filter((m) => !gone.has(m.id)), ...next.masks] };
}
const videoItem = (e: SequenceEdit, itemId: string): Item => {
  const [i] = e.editable([itemId]);
  return i && e.track(i.trackId).kind === 'video' ? i : refuse('NOTHING');
};

/** Новая версия: копия текущей, сразу включена. Первая добавленная сохраняет и прежнюю. */
export const addGrade = defineCommand({
  id: 'timeline.addGrade',
  args: z.object({ ...seq, itemId: id, name, first: name }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const i = videoItem(e, a.itemId);
    const now = gradeOf(i);
    const old = i.grades ?? (() => { const first = e.newId(); return { active: first, list: [{ id: first, name: a.first, effects: [], masks: [] }] }; })();
    if (old.list.length >= MAX_GRADES) refuse('BLOCKED', i.id);
    const fresh = e.newId();
    const list = [...old.list.map((g) => (g.id === old.active ? { ...g, ...now } : g)), { id: fresh, name: a.name, effects: [], masks: [] }];
    e.put({ ...regrade(i, copies(e, now.effects, now.masks)), grades: { active: fresh, list } });
    return e.finish();
  },
});
export const useGrade = defineCommand({
  id: 'timeline.useGrade',
  args: z.object({ ...seq, itemId: id, gradeId: id }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const i = videoItem(e, a.itemId);
    const g = i.grades?.list.find((x) => x.id === a.gradeId) ?? refuse('NOT_FOUND');
    if (g.id === i.grades!.active) refuse('NOTHING');
    const now = gradeOf(i);
    const list = i.grades!.list.map((x) => (x.id === i.grades!.active ? { ...x, ...now } : x.id === g.id ? { ...x, effects: [], masks: [] } : x));
    e.put({ ...regrade(i, g), grades: { active: g.id, list } });
    return e.finish();
  },
});
/** Включённую версию удалить нельзя: сначала переключитесь. Осталась одна: список больше не нужен. */
export const removeGrade = defineCommand({
  id: 'timeline.removeGrade',
  args: z.object({ ...seq, itemId: id, gradeId: id }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const i = videoItem(e, a.itemId);
    if (!i.grades?.list.some((x) => x.id === a.gradeId)) refuse('NOT_FOUND');
    if (i.grades!.active === a.gradeId) refuse('BLOCKED', i.id);
    const list = i.grades!.list.filter((x) => x.id !== a.gradeId);
    const { grades: _old, ...rest } = i;
    e.put(list.length > 1 ? { ...i, grades: { ...i.grades!, list } } : rest);
    return e.finish();
  },
});

/** Готовая цветокоррекция на клипы: заменяет ту, что была, остальные эффекты не трогает (CC-18, CC-19). */
export const applyGrade = defineCommand({
  id: 'timeline.applyGrade',
  args: z.object({ ...seq, ids: z.array(id).min(1), effects: z.array(effectSchema).max(50), masks: projectDocSchema.shape.stills.unwrap().valueType.shape.masks.default([]) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    if (a.effects.some((x) => !isColor(x))) refuse('NOTHING');
    const items = e.editable(a.ids).filter((i) => e.track(i.trackId).kind === 'video');
    if (!items.length) refuse('NOTHING');
    for (const i of items) e.put(regrade(i, copies(e, a.effects, a.masks)));
    return e.finish();
  },
});

// ---------- галерея проекта ----------

export const addStill = defineCommand({
  id: 'project.addStill',
  args: projectDocSchema.shape.stills.unwrap().valueType.omit({ id: true, at: true }),
  run(doc, a, ctx) {
    const all = Object.values(doc.stills ?? {});
    if (all.length >= MAX_STILLS) refuse('BLOCKED');
    const fresh = ctx.newId();
    return { ...doc, stills: { ...doc.stills, [fresh]: { id: fresh, at: Math.max(0, ...all.map((s) => s.at)) + 1, ...a } } };
  },
});
export const renameStill = defineCommand({
  id: 'project.renameStill',
  args: z.object({ id, name }),
  run(doc, a) {
    const old = doc.stills?.[a.id] ?? refuse('NOT_FOUND');
    return { ...doc, stills: { ...doc.stills, [a.id]: { ...old, name: a.name } } };
  },
});
export const removeStill = defineCommand({
  id: 'project.removeStill',
  args: z.object({ id }),
  run(doc, a) {
    if (!doc.stills?.[a.id]) refuse('NOT_FOUND');
    const { [a.id]: _gone, ...stills } = doc.stills!;
    return { ...doc, stills };
  },
});
