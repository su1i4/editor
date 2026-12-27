import { analysisSchema, BLEND_MODES, effectDef, EFFECT_TYPES, effectSchema, isSoundEffect, itemSchema, MASK_KINDS, MASK_PARAMS, maskSchema, MAX_GAIN, pathNodeSchema, SOUND_EFFECT_TYPES, type Animatable, type Effect, type Item, type Key, type Mask, type ParamDef, type PathNode, trackerSchema } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { defaultMotion } from './items.js';
import { SequenceEdit } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const tick = z.int();
const seq = { sequenceId: id };
const ids = z.array(id).min(1);
/** Где лежит значение: ['motion', 'x'], ['effects', id, 'params', 'radius'], ['masks', id, 'feather']. */
const path = z.array(z.string().min(1).max(100)).min(1).max(5);
const handle = z.object({ x: z.number().min(0).max(1), y: z.number().min(-10).max(10) });
const key = z.object({ t: tick, v: z.unknown(), interp: z.enum(['linear', 'hold', 'bezier']), in: handle.optional(), out: handle.optional() });

const COLOR = /^#[0-9a-f]{6}$/i;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const point = (v: unknown): { x: number; y: number } =>
  v && typeof v === 'object' && finite((v as { x?: unknown }).x) && finite((v as { y?: unknown }).y)
    ? { x: clamp((v as { x: number }).x, -10, 10), y: clamp((v as { y: number }).y, -10, 10) } : refuse('NOTHING');

/** Приводит значение к пределам параметра. Мусор отклоняет. */
export function fitParam(def: ParamDef, v: unknown): unknown {
  switch (def.type) {
    case 'number': return finite(v) ? clamp(v, def.min, def.max) : refuse('NOTHING');
    case 'color': return typeof v === 'string' && COLOR.test(v) ? v.toLowerCase() : refuse('NOTHING');
    case 'point': return point(v);
    case 'bool': return typeof v === 'boolean' ? v : refuse('NOTHING');
    case 'choice': return typeof v === 'string' && def.options.includes(v) ? v : refuse('NOTHING');
    case 'lut':
    case 'sound':
    case 'image': return typeof v === 'string' && v.length <= 64 ? v : refuse('NOTHING');
    case 'curve': {
      if (!Array.isArray(v) || v.length < 2 || v.length > 16) return refuse('NOTHING');
      const p = v.map(point).map((q) => ({ x: clamp(q.x, 0, 1), y: clamp(q.y, 0, 1) })).sort((a, b) => a.x - b.x);
      return p.some((q, i) => i > 0 && q.x - p[i - 1]!.x < 1e-4) ? refuse('NOTHING') : p;
    }
  }
}

const LIMITS: Record<string, [number, number]> = {
  'motion.x': [-20, 20], 'motion.y': [-20, 20], 'motion.scaleX': [0, 100], 'motion.scaleY': [0, 100], 'motion.rotation': [-36_000, 36_000],
  'motion.anchorX': [-10, 10], 'motion.anchorY': [-10, 10], 'motion.crop.left': [0, 1], 'motion.crop.right': [0, 1], 'motion.crop.top': [0, 1],
  'motion.crop.bottom': [0, 1], 'motion.crop.feather': [0, 1], opacity: [0, 1], 'audio.gain': [0, MAX_GAIN], 'audio.pan': [-1, 1],
};
const MASK_LIMITS: Record<string, [number, number]> = { opacity: [0, 1], feather: [0, 1], expansion: [-1, 1], x: [-5, 5], y: [-5, 5], width: [0, 10], height: [0, 10], rotation: [-3600, 3600], radius: [0, 1] };

/** Контур маски: точки в долях клипа. */
function outline(v: unknown): PathNode[] {
  const p = z.array(pathNodeSchema).min(3).max(200).safeParse(v);
  if (!p.success) return refuse('NOTHING');
  const near = (q: { x: number; y: number }) => ({ x: clamp(q.x, -5, 5), y: clamp(q.y, -5, 5) });
  return p.data.map((q) => ({ ...near(q), ...(q.in ? { in: near(q.in) } : {}), ...(q.out ? { out: near(q.out) } : {}) }));
}

type Slot = { get: (i: Item) => Animatable | undefined; set: (i: Item, a: Animatable) => Item; fit: (v: unknown) => unknown };

/** Находит анимируемое значение по пути и правила для него. */
function slotOf(p: readonly string[]): Slot | null {
  const number = (limits: [number, number] | undefined) => (v: unknown) => (limits && finite(v) ? clamp(v, ...limits) : refuse('NOTHING'));
  const [root, a, b, c] = p;
  const limits = LIMITS[p.join('.')];
  if (limits) {
    const read = (node: unknown): unknown => p.reduce<unknown>((n, k) => (n as Record<string, unknown> | undefined)?.[k], node);
    const write = (node: Record<string, unknown>, at: number, v: Animatable): Record<string, unknown> =>
      ({ ...node, [p[at]!]: at === p.length - 1 ? v : write(node[p[at]!] as Record<string, unknown>, at + 1, v) });
    return { get: (i) => read(i) as Animatable | undefined, set: (i, v) => write(i, 0, v) as Item, fit: number(limits) };
  }
  if (root === 'effects' && a) {
    const find = (i: Item) => i.effects.find((e) => e.id === a);
    const put = (i: Item, f: (e: Effect) => Effect): Item => ({ ...i, effects: i.effects.map((e) => (e.id === a ? f(e) : e)) });
    if (b === 'amount' && p.length === 3) return { get: (i) => { const e = find(i); return e && (e.amount ?? { value: 1 }); }, set: (i, v) => put(i, (e) => ({ ...e, amount: v as Effect['amount'] })), fit: number([0, 1]) };
    if (b === 'params' && c && p.length === 4) {
      const def = (i: Item) => { const e = find(i); const d = e && effectDef(e.type); return d && Object.hasOwn(d.params, c) ? d.params[c]! : null; };
      let found: ParamDef | null = null;
      return {
        get: (i) => { found = def(i); return found ? (find(i)!.params[c] ?? { value: found.value }) : undefined; },
        set: (i, v) => put(i, (e) => ({ ...e, params: { ...e.params, [c]: v } })),
        fit: (v) => (found ? fitParam(found, v) : refuse('NOT_FOUND')),
      };
    }
  }
  if (root === 'masks' && a) {
    const find = (i: Item) => i.masks.find((m) => m.id === a);
    const put = (i: Item, f: (m: Mask) => Mask): Item => ({ ...i, masks: i.masks.map((m) => (m.id === a ? f(m) : m)) });
    const name = p.at(-1)!;
    const inParams = b === 'params' && p.length === 4;
    if (inParams || (p.length === 3 && ['opacity', 'feather', 'expansion'].includes(name))) {
      return {
        get: (i) => { const m = find(i); return m && (inParams ? m.params[name] : m[name as 'opacity']); },
        set: (i, v) => put(i, (m) => (inParams ? { ...m, params: { ...m.params, [name]: v } } : { ...m, [name]: v })),
        fit: name === 'path' ? outline : number(MASK_LIMITS[name]),
      };
    }
  }
  return null;
}
/** Значение клипа по пути или undefined, если такого нет. */
export const propertyOf = (i: Item, p: readonly string[]): Animatable | undefined => slotOf(p)?.get(i);

const sorted = (keys: Key[]) => [...new Map([...keys].sort((a, b) => a.t - b.t).map((k) => [k.t, k])).values()];

/** Меняет значение. Если у него есть ключи, ставит или правит ключ в точке at. */
export const setProperty = defineCommand({
  id: 'timeline.setProperty',
  args: z.object({ ...seq, ids, path, value: z.unknown(), at: tick }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const slot = slotOf(a.path) ?? refuse('NOT_FOUND');
    let hit = false;
    for (const i of e.editable(a.ids)) {
      const now = slot.get(i);
      if (!now) continue;
      hit = true;
      const v = slot.fit(a.value);
      if (!now.keys?.length) { e.put(slot.set(i, { value: v })); continue; }
      const t = e.snap(clamp(a.at - i.start, 0, i.duration - e.step));
      const old = now.keys.find((k) => k.t === t);
      const near = old ?? now.keys.findLast((k) => k.t < t) ?? now.keys[0]!;
      const next: Key = old ? { ...old, v } : { t, v, interp: near.interp, ...(near.interp === 'bezier' && near.out ? { out: near.out } : {}), ...(near.interp === 'bezier' && near.in ? { in: near.in } : {}) };
      e.put(slot.set(i, { value: v, keys: sorted([...now.keys.filter((k) => k.t !== t), next]) }));
    }
    return hit ? e.finish() : refuse('NOTHING');
  },
});

/** Несколько значений одного клипа одним шагом: перетаскивание по кадру меняет сразу X и Y. */
export const setMany = defineCommand({
  id: 'timeline.setMany',
  args: z.object({ ...seq, ids, values: z.array(z.object({ path, value: z.unknown() })).min(1).max(50), at: tick }),
  run: (doc, a, ctx) => a.values.reduce((d, v) => setProperty.run(d, { sequenceId: a.sequenceId, ids: a.ids, at: a.at, ...v }, ctx), doc),
});

/** Заменяет все ключи значения. Пустой список убирает анимацию. */
export const setKeys = defineCommand({
  id: 'timeline.setKeys',
  args: z.object({ ...seq, itemId: id, path, keys: z.array(key).max(10_000), value: z.unknown().optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const [i] = e.editable([a.itemId]);
    const slot = slotOf(a.path) ?? refuse('NOT_FOUND');
    const now = slot.get(i!) ?? refuse('NOT_FOUND');
    const keys = sorted(a.keys.map((k) => ({ ...k, t: e.snap(k.t), v: slot.fit(k.v) })));
    const value = a.value === undefined ? now.value : slot.fit(a.value);
    e.put(slot.set(i!, keys.length ? { value, keys } : { value }));
    return e.finish();
  },
});

/** То же для нескольких значений одного клипа одним шагом отмены. */
export const editKeys = defineCommand({
  id: 'timeline.editKeys',
  args: z.object({ ...seq, itemId: id, edits: z.array(z.object({ path, keys: z.array(key).max(10_000), value: z.unknown().optional() })).min(1).max(500) }),
  run: (doc, a, ctx) => a.edits.reduce((d, e) => setKeys.run(d, { sequenceId: a.sequenceId, itemId: a.itemId, ...e }, ctx), doc),
});

/** Простые свойства без анимации. */
export const setLook = defineCommand({
  id: 'timeline.setLook',
  args: z.object({ ...seq, ids, blend: z.enum(BLEND_MODES).optional(), fit: z.enum(['fit', 'fill', 'stretch']).optional(),
    /** Общий масштаб сразу по обеим осям. */
    scale: z.number().min(0).max(100).optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    for (const i of e.editable(a.ids)) {
      const motion = { ...i.motion, ...(a.fit ? { fit: a.fit } : {}), ...(a.scale === undefined ? {} : { scaleX: { value: a.scale }, scaleY: { value: a.scale } }) };
      e.put({ ...i, ...(a.blend ? { blend: a.blend } : {}), motion });
    }
    return e.finish();
  },
});
export const resetMotion = defineCommand({
  id: 'timeline.resetMotion',
  args: z.object({ ...seq, ids }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    for (const i of e.editable(a.ids)) e.put({ ...i, motion: defaultMotion(), opacity: { value: 1 }, blend: 'normal' });
    return e.finish();
  },
});

// ---------- эффекты ----------

/** Звуковой эффект ложится на звук, остальные на картинку. */
const suited = (e: SequenceEdit, want: string[], sound: boolean): Item[] => {
  const all = e.editable(want).filter((i) => (sound ? !!i.audio : e.track(i.trackId).kind === 'video'));
  return all.length ? all : refuse('NOTHING');
};
const MAX_EFFECTS = 50;

export function newEffect(type: string, effectId: string, seed: number): Effect {
  const def = effectDef(type) ?? refuse('NOT_FOUND');
  return { id: effectId, type, version: 1, enabled: true, amount: { value: 1 }, params: Object.fromEntries(Object.entries(def.params).map(([k, p]) => [k, { value: p.value }])), maskIds: [], seed };
}
/** Случайность эффекта задаёт его номер, поэтому превью и экспорт одинаковы (FX-05). */
const seedOf = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7) % 1_000_000;

export const addEffect = defineCommand({
  id: 'timeline.addEffect',
  args: z.object({ ...seq, ids, type: z.enum([...EFFECT_TYPES, ...SOUND_EFFECT_TYPES] as [string, ...string[]]) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    for (const i of suited(e, a.ids, isSoundEffect(a.type))) {
      if (i.effects.length >= MAX_EFFECTS) refuse('BLOCKED', i.id);
      const fresh = e.newId();
      e.put({ ...i, effects: [...i.effects, newEffect(a.type, fresh, seedOf(fresh))] });
    }
    return e.finish();
  },
});

const one = (doc: Parameters<Parameters<typeof defineCommand>[0]['run']>[0], a: { sequenceId: string; itemId: string }, ctx: Parameters<Parameters<typeof defineCommand>[0]['run']>[2]) => {
  const e = new SequenceEdit(doc, a.sequenceId, ctx);
  return { e, i: e.editable([a.itemId])[0]! };
};

export const removeEffect = defineCommand({
  id: 'timeline.removeEffect',
  args: z.object({ ...seq, itemId: id, effectId: id }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    const gone = i.effects.find((x) => x.id === a.effectId) ?? refuse('NOT_FOUND');
    const effects = i.effects.filter((x) => x !== gone);
    // Маска только этого эффекта без него превратилась бы в маску всего клипа.
    const used = new Set(effects.flatMap((x) => x.maskIds));
    e.put({ ...i, effects, masks: i.masks.filter((m) => !gone.maskIds.includes(m.id) || used.has(m.id)) });
    return e.finish();
  },
});
export const moveEffect = defineCommand({
  id: 'timeline.moveEffect',
  args: z.object({ ...seq, itemId: id, effectId: id, to: z.int().min(0) }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    const me = i.effects.find((x) => x.id === a.effectId) ?? refuse('NOT_FOUND');
    const rest = i.effects.filter((x) => x !== me);
    e.put({ ...i, effects: [...rest.slice(0, a.to), me, ...rest.slice(a.to)] });
    return e.finish();
  },
});
export const enableEffect = defineCommand({
  id: 'timeline.enableEffect',
  args: z.object({ ...seq, itemId: id, effectId: id, enabled: z.boolean() }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    if (!i.effects.some((x) => x.id === a.effectId)) refuse('NOT_FOUND');
    e.put({ ...i, effects: i.effects.map((x) => (x.id === a.effectId ? { ...x, enabled: a.enabled } : x)) });
    return e.finish();
  },
});

/** Эффекты с новыми id. Маски переезжают вместе с ними. */
export function copies(e: SequenceEdit, effects: Effect[], masks: Mask[]): { effects: Effect[]; masks: Mask[] } {
  const names = new Map<string, string>();
  const used = new Set(effects.flatMap((x) => x.maskIds));
  const own = masks.filter((m) => used.has(m.id)).map((m) => { const fresh = e.newId(); names.set(m.id, fresh); return { ...m, id: fresh }; });
  return { masks: own, effects: effects.map((x) => { const fresh = e.newId(); return { ...x, id: fresh, seed: seedOf(fresh), maskIds: x.maskIds.flatMap((m) => names.get(m) ?? []) }; }) };
}

/** Набор эффектов из пресета (FX-03). */
export const pasteEffects = defineCommand({
  id: 'timeline.pasteEffects',
  args: z.object({ ...seq, ids, effects: z.array(effectSchema).min(1).max(MAX_EFFECTS), masks: itemSchema.shape.masks.default([]) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const sound = a.effects.every((x) => isSoundEffect(x.type));
    for (const i of suited(e, a.ids, sound)) {
      const c = copies(e, a.effects.filter((x) => isSoundEffect(x.type) === sound), a.masks);
      if (i.effects.length + c.effects.length > MAX_EFFECTS) refuse('BLOCKED', i.id);
      e.put({ ...i, effects: [...i.effects, ...c.effects], masks: [...i.masks, ...c.masks] });
    }
    return e.finish();
  },
});

/** TL-36. Переносит выбранные свойства с одного клипа на другие. */
export const pasteAttributes = defineCommand({
  id: 'timeline.pasteAttributes',
  args: z.object({ ...seq, ids, from: itemSchema, what: z.array(z.enum(['motion', 'opacity', 'effects', 'masks', 'audio', 'style'])).min(1) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const want = new Set(a.what);
    let hit = false;
    for (const i of e.editable(a.ids)) {
      let next = i;
      if (e.track(i.trackId).kind === 'video') {
        if (want.has('motion')) next = { ...next, motion: a.from.motion };
        // Вид титра: стиль букв, обводки, подложка и анимация. Сами слова остаются.
        if (want.has('style') && a.from.graphic && i.graphic) next = { ...next, graphic: a.from.graphic, ...(i.text && a.from.text ? { text: { ...a.from.text, content: i.text.content, runs: undefined } } : {}) };
        if (want.has('opacity')) next = { ...next, opacity: a.from.opacity, blend: a.from.blend };
        const effectMasks = new Set(a.from.effects.flatMap((x) => x.maskIds));
        if (want.has('effects') && a.from.effects.length) {
          const c = copies(e, a.from.effects, a.from.masks);
          next = { ...next, effects: [...next.effects, ...c.effects].slice(0, MAX_EFFECTS), masks: [...next.masks, ...c.masks] };
        }
        if (want.has('masks')) next = { ...next, masks: [...next.masks, ...a.from.masks.filter((m) => !effectMasks.has(m.id)).map((m) => ({ ...m, id: e.newId() }))] };
      } else if (a.from.audio && i.audio) {
        const { fadeIn: _in, fadeOut: _out, ...sound } = a.from.audio;
        if (want.has('audio')) next = { ...next, audio: { ...i.audio, ...sound } };
        if (want.has('effects') && a.from.effects.length) next = { ...next, effects: [...next.effects, ...copies(e, a.from.effects, []).effects].slice(0, MAX_EFFECTS) };
      }
      if (next !== i) { e.put(next); hit = true; }
    }
    return hit ? e.finish() : refuse('NOTHING');
  },
});

// ---------- маски ----------

/** Контур, с которого начинают, если пером ничего не нарисовали. */
const DIAMOND: PathNode[] = [{ x: 0.5, y: 0.2 }, { x: 0.8, y: 0.5 }, { x: 0.5, y: 0.8 }, { x: 0.2, y: 0.5 }];

/** effectId null: маска на весь клип (MK-03). nodes: контур пера (MK-02). */
export const addMask = defineCommand({
  id: 'timeline.addMask',
  args: z.object({ ...seq, itemId: id, effectId: id.nullable(), kind: z.enum(MASK_KINDS as [string, ...string[]]), nodes: z.array(pathNodeSchema).optional() }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    if (a.effectId && !i.effects.some((x) => x.id === a.effectId)) refuse('NOT_FOUND');
    if (i.masks.length >= 32) refuse('BLOCKED', i.id);
    const kind = a.kind as keyof typeof MASK_PARAMS;
    const mask: Mask = {
      id: e.newId(), kind, mode: 'add', inverted: false, opacity: { value: 1 }, feather: { value: kind === 'linear' ? 0.3 : 0.05 }, expansion: { value: 0 },
      params: kind === 'path' ? { path: { value: outline(a.nodes ?? DIAMOND) } } : Object.fromEntries(Object.entries(MASK_PARAMS[kind]).map(([k, v]) => [k, { value: v }])),
    };
    e.put({ ...i, masks: [...i.masks, mask], effects: i.effects.map((x) => (x.id === a.effectId ? { ...x, maskIds: [...x.maskIds, mask.id] } : x)) });
    return e.finish();
  },
});
export const removeMask = defineCommand({
  id: 'timeline.removeMask',
  args: z.object({ ...seq, itemId: id, maskId: id }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    if (!i.masks.some((m) => m.id === a.maskId)) refuse('NOT_FOUND');
    e.put({ ...i, masks: i.masks.filter((m) => m.id !== a.maskId), effects: i.effects.map((x) => (x.maskIds.includes(a.maskId) ? { ...x, maskIds: x.maskIds.filter((m) => m !== a.maskId) } : x)) });
    return e.finish();
  },
});
export const updateMask = defineCommand({
  id: 'timeline.updateMask',
  args: z.object({ ...seq, itemId: id, maskId: id, inverted: z.boolean().optional(), mode: z.enum(['add', 'subtract', 'intersect']).optional() }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    if (!i.masks.some((m) => m.id === a.maskId)) refuse('NOT_FOUND');
    e.put({ ...i, masks: i.masks.map((m) => (m.id === a.maskId ? { ...m, inverted: a.inverted ?? m.inverted, mode: a.mode ?? m.mode } : m)) });
    return e.finish();
  },
});

/** Порядок важен: вычитание и пересечение действуют на всё, что выше по списку (MK-04). */
export const moveMask = defineCommand({
  id: 'timeline.moveMask',
  args: z.object({ ...seq, itemId: id, maskId: id, before: id.nullable() }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    const m = i.masks.find((x) => x.id === a.maskId) ?? refuse('NOT_FOUND');
    if (a.before === m.id) return doc;
    const rest = i.masks.filter((x) => x !== m);
    const at = a.before === null ? rest.length : rest.findIndex((x) => x.id === a.before);
    if (at < 0) refuse('NOT_FOUND');
    e.put({ ...i, masks: [...rest.slice(0, at), m, ...rest.slice(at)] });
    return e.finish();
  },
});
/** Итог трекинга (MK-05) или null: маска снова стоит на месте. */
export const setMaskTrack = defineCommand({
  id: 'timeline.setMaskTrack',
  args: z.object({ ...seq, itemId: id, maskId: id, track: maskSchema.shape.track.unwrap().nullable() }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    if (!i.masks.some((m) => m.id === a.maskId)) refuse('NOT_FOUND');
    e.put({ ...i, masks: i.masks.map((m) => { if (m.id !== a.maskId) return m; const { track: _old, ...rest } = m; return a.track ? { ...rest, track: a.track } : rest; }) });
    return e.finish();
  },
});
/** Правка маски, которая уже едет за объектом: до этого кадра всё остаётся как было. */
export const correctMask = defineCommand({
  id: 'timeline.correctMask',
  args: z.object({ ...seq, itemId: id, maskId: id, values: z.record(z.string(), z.unknown()), at: tick }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    const t = e.snap(clamp(a.at - i.start, 0, i.duration - e.step));
    let next = i;
    for (const [name, value] of Object.entries(a.values)) {
      const slot = slotOf(['masks', a.maskId, 'params', name]) ?? refuse('NOT_FOUND');
      const now = slot.get(next) ?? refuse('NOT_FOUND');
      const v = slot.fit(value);
      const old: Key[] = now.keys?.length ? now.keys : t > 0 ? [{ t: 0, v: now.value, interp: 'hold' }] : [];
      next = slot.set(next, old.length ? { value: v, keys: sorted([...old.filter((k) => k.t < t), { t, v, interp: 'hold' }]) } : { value: v });
    }
    e.put(next);
    return e.finish();
  },
});

// ---------- точки и форма с другой дорожки ----------

export const putTracker = defineCommand({
  id: 'timeline.putTracker',
  args: z.object({ ...seq, itemId: id, tracker: trackerSchema }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    const list = i.trackers ?? [];
    const known = list.some((x) => x.id === a.tracker.id);
    if (!known && list.length >= 16) refuse('BLOCKED', i.id);
    e.put({ ...i, trackers: known ? list.map((x) => (x.id === a.tracker.id ? a.tracker : x)) : [...list, a.tracker] });
    return e.finish();
  },
});
export const removeTracker = defineCommand({
  id: 'timeline.removeTracker',
  args: z.object({ ...seq, itemId: id, trackerId: id }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    const { trackers = [], ...rest } = i;
    const left = trackers.filter((x) => x.id !== a.trackerId);
    if (left.length === trackers.length) refuse('NOT_FOUND');
    e.put({ ...rest, ...(left.length ? { trackers: left } : {}) });
    return e.finish();
  },
});
/** Картинка натянута на четыре найденные точки: сначала на весь кадр, потом углами по местам. */
export const pinCorners = defineCommand({
  id: 'timeline.pinCorners',
  args: z.object({ ...seq, itemId: id, corners: z.record(z.enum(['topLeft', 'topRight', 'bottomRight', 'bottomLeft']), z.array(key).min(1).max(20_000)) }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    const old = i.effects.find((x) => x.type === 'cornerPin');
    if (!old && i.effects.length >= MAX_EFFECTS) refuse('BLOCKED', i.id);
    const pin = old ?? newEffect('cornerPin', e.newId(), 0);
    const params = Object.fromEntries(Object.entries(a.corners).map(([k, keys]) => { const all = keys.map((q) => ({ ...q, v: point(q.v) })) as Key[]; return [k, all.length > 1 ? { value: all[0]!.v, keys: sorted(all) } : { value: all[0]!.v }]; }));
    const next = { ...pin, enabled: true, params: { ...pin.params, ...params } };
    e.put({ ...i, motion: { ...defaultMotion(), fit: 'stretch' }, effects: old ? i.effects.map((x) => (x === old ? next : x)) : [...i.effects, next] });
    return e.finish();
  },
});
/** CL-07. analysis: свежий разбор камеры, если его только что посчитали. */
export const setStabilize = defineCommand({
  id: 'timeline.setStabilize',
  args: z.object({ ...seq, itemId: id, stabilize: itemSchema.shape.stabilize.unwrap().nullable(), analysis: analysisSchema.optional() }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    const analyses = { ...doc.analyses, ...(a.analysis ? { [a.analysis.id]: a.analysis } : {}) };
    if (a.stabilize && !Object.hasOwn(analyses, a.stabilize.analysis)) refuse('NOT_FOUND');
    const { stabilize: _old, ...rest } = i;
    e.put(a.stabilize ? { ...rest, stabilize: a.stabilize } : rest);
    const next = e.finish();
    // Разбор, который больше никому не нужен, убираем: он большой.
    const used = new Set(Object.values(next.sequences).flatMap((s) => Object.values(s.items).flatMap((x) => x.stabilize?.analysis ?? [])));
    const kept = Object.fromEntries(Object.entries(analyses).filter(([k]) => used.has(k)));
    const same = Object.keys(kept).length === Object.keys(doc.analyses ?? {}).length && !a.analysis;
    if (same) return next;
    const { analyses: _was, ...body } = next;
    return Object.keys(kept).length ? { ...body, analyses: kept } : body;
  },
});
/** CL-09. */
export const setMatte = defineCommand({
  id: 'timeline.setMatte',
  args: z.object({ ...seq, itemId: id, matte: itemSchema.shape.matte.unwrap().nullable() }),
  run(doc, a, ctx) {
    const { e, i } = one(doc, a, ctx);
    if (a.matte && (a.matte.trackId === i.trackId || e.track(a.matte.trackId).kind !== 'video')) refuse('NOT_FOUND');
    const { matte: _old, ...rest } = i;
    e.put(a.matte ? { ...rest, matte: a.matte } : rest);
    return e.finish();
  },
});

// ---------- слой коррекции ----------

/** CL-08. Его эффекты действуют на всё, что ниже. */
export const addAdjustment = defineCommand({
  id: 'timeline.addAdjustment',
  args: z.object({ ...seq, trackId: id, at: tick.min(0), duration: tick.positive() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const track = e.track(a.trackId);
    if (track.locked) refuse('LOCKED');
    if (track.kind !== 'video') refuse('NOT_FOUND');
    const start = e.snap(a.at);
    const duration = Math.max(e.step, e.snap(a.duration));
    e.clear(track.id, start, start + duration);
    e.put({
      id: e.newId(), trackId: track.id, kind: 'adjustment', start, duration, sourceIn: 0, enabled: true, time: { curve: { value: 1 }, reverse: false, interpolation: 'nearest' },
      motion: defaultMotion(), opacity: { value: 1 }, blend: 'normal', effects: [], masks: [],
    });
    return e.finish();
  },
});
