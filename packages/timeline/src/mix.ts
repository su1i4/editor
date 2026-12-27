import { AUTOMATION_MODES, busSchema, effectDef, effectSchema, isSoundEffect, MAX_BUSES, MAX_GAIN, SOUND_ROLES, stripSchema, type Animatable, type Bus, type Effect, type Item, type Key, type Sequence, type Strip } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse, type Context } from './command.js';
import { fitParam, newEffect } from './properties.js';
import { endOf, SequenceEdit } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const seq = { sequenceId: id };
const tick = z.int();
/** Полоса: id звуковой дорожки, id субмикса или 'master'. */
const strip = id;
export const MASTER_STRIP = 'master';
export const STRIP_PARAMS = ['gain', 'pan', 'depth', 'center', 'lfe'] as const;
export type StripParamName = (typeof STRIP_PARAMS)[number];
const LIMITS: Record<StripParamName, [number, number]> = { gain: [0, MAX_GAIN], pan: [-1, 1], depth: [0, 1], center: [0, 1], lfe: [0, 2] };
const REST: Record<StripParamName, number> = { gain: 1, pan: 0, depth: 0, center: 0, lfe: 0 };
export const defaultStrip = (): Strip => ({ gain: { value: 1 }, pan: { value: 0 }, effects: [], sends: [] });
export const stripParam = (s: Strip, k: StripParamName): Animatable<number> => s[k] ?? { value: REST[k] };

export function stripOf(q: Sequence, id: string): Strip | null {
  if (id === MASTER_STRIP) return q.master ?? defaultStrip();
  if (q.buses && Object.hasOwn(q.buses, id)) return q.buses[id]!;
  const t = Object.hasOwn(q.tracks, id) ? q.tracks[id]! : undefined;
  return t?.kind === 'audio' ? (t.mix ?? defaultStrip()) : null;
}
/** Меняет полосу. Правка дорожки под замком не проходит. */
function edit(doc: Parameters<Parameters<typeof defineCommand>[0]['run']>[0], a: { sequenceId: string; strip: string }, ctx: Context, f: (s: Strip, e: SequenceEdit) => Strip) {
  const e = new SequenceEdit(doc, a.sequenceId, ctx);
  const old = stripOf(e.seq, a.strip) ?? refuse('NOT_FOUND');
  if (a.strip === MASTER_STRIP) return e.finish({ master: f(old, e) });
  if (e.seq.buses?.[a.strip]) return e.finish({ buses: { ...e.seq.buses, [a.strip]: f(old, e) as Bus } });
  const t = e.track(a.strip);
  if (t.locked) refuse('LOCKED');
  return e.finish({ tracks: { ...e.seq.tracks, [t.id]: { ...t, mix: f(old, e) } } });
}
const sorted = (keys: Key<number>[]) => [...new Map([...keys].sort((a, b) => a.t - b.t).map((k) => [k.t, k])).values()];
const fit = (k: StripParamName, v: number) => Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], v));

/** Ручка полосы. Если у неё есть ключи, ставит ключ в точке at. */
export const setStrip = defineCommand({
  id: 'timeline.setStrip',
  args: z.object({ ...seq, strip, param: z.enum(STRIP_PARAMS), value: z.number(), at: tick.min(0) }),
  run: (doc, a, ctx) => edit(doc, a, ctx, (s, e) => {
    const now = stripParam(s, a.param);
    const v = fit(a.param, a.value);
    if (!now.keys?.length) return { ...s, [a.param]: { value: v } };
    const t = e.snap(a.at);
    return { ...s, [a.param]: { value: v, keys: sorted([...now.keys.filter((k) => k.t !== t), { t, v, interp: 'linear' }]) } };
  }),
});
/** AU-06. Записанное движение ручки встаёт на место прежнего в этом отрезке. Пустой список без отрезка убирает автоматизацию. */
export const writeStrip = defineCommand({
  id: 'timeline.writeStrip',
  args: z.object({ ...seq, strip, writes: z.array(z.object({ param: z.enum(STRIP_PARAMS), from: tick.min(0), to: tick, keys: z.array(z.object({ t: tick.min(0), v: z.number() })).max(50_000) })).min(1) }),
  run: (doc, a, ctx) => edit(doc, a, ctx, (s) => a.writes.reduce((acc, w) => {
    const now = stripParam(acc, w.param);
    const keep = (now.keys ?? []).filter((k) => k.t < w.from || k.t > w.to);
    const keys = sorted([...keep, ...w.keys.map((k): Key<number> => ({ t: k.t, v: fit(w.param, k.v), interp: 'linear' }))]);
    return { ...acc, [w.param]: keys.length > 0 ? { value: keys[0]!.v, keys } : { value: now.value } };
  }, s)),
});
export const setAutomation = defineCommand({
  id: 'timeline.setAutomation',
  args: z.object({ ...seq, strip, mode: z.enum(AUTOMATION_MODES) }),
  run: (doc, a, ctx) => edit(doc, a, ctx, ({ mode: _old, ...s }) => (a.mode === 'read' ? s : { ...s, mode: a.mode })),
});
/** Список эффектов полосы целиком: добавить, убрать, переставить, покрутить. */
export const setStripEffects = defineCommand({
  id: 'timeline.setStripEffects',
  args: z.object({ ...seq, strip, effects: z.array(effectSchema).max(50) }),
  run: (doc, a, ctx) => edit(doc, a, ctx, (s) => ({ ...s, effects: a.effects.map((x): Effect => {
    if (!isSoundEffect(x.type)) refuse('NOT_FOUND');
    const def = effectDef(x.type)!;
    return { ...x, maskIds: [], params: Object.fromEntries(Object.entries(x.params).filter(([k]) => Object.hasOwn(def.params, k)).map(([k, v]) => [k, { value: fitParam(def.params[k]!, v.value) }])) };
  }) })),
});

/** Кому полоса отдаёт звук. */
const outs = (s: Strip) => [...(s.out ? [s.out] : []), ...s.sends.map((x) => x.to)];
/** Дойдёт ли звук из from в to: такая связь замкнула бы круг. */
function reaches(q: Sequence, from: string, to: string, seen = new Set<string>()): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  const b = q.buses?.[from];
  return !!b && outs(b).some((x) => reaches(q, x, to, seen));
}
const canFeed = (q: Sequence, from: string, to: string) => !!q.buses?.[to] && !(q.buses[from] && reaches(q, to, from));

export const addBus = defineCommand({
  id: 'timeline.addBus',
  args: z.object({ ...seq, name: z.string().trim().min(1).max(200) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    if (Object.keys(e.seq.buses ?? {}).length >= MAX_BUSES) refuse('BLOCKED');
    const bus: Bus = { ...defaultStrip(), id: e.newId(), name: a.name, muted: false };
    return e.finish({ buses: { ...e.seq.buses, [bus.id]: bus } });
  },
});
/** Кто играл в субмикс, снова играет в мастер. */
export const removeBus = defineCommand({
  id: 'timeline.removeBus',
  args: z.object({ ...seq, busId: id }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    if (!e.seq.buses?.[a.busId]) refuse('NOT_FOUND');
    const free = <T extends Strip>(s: T): T => {
      if (!outs(s).includes(a.busId)) return s;
      const { out, ...rest } = s;
      return { ...rest, ...(out && out !== a.busId ? { out } : {}), sends: s.sends.filter((x) => x.to !== a.busId) } as T;
    };
    const { [a.busId]: _gone, ...buses } = e.seq.buses!;
    return e.finish({
      buses: Object.fromEntries(Object.entries(buses).map(([k, b]) => [k, free(b)])),
      tracks: Object.fromEntries(Object.entries(e.seq.tracks).map(([k, t]) => { const mix = t.mix && free(t.mix); return [k, mix === t.mix ? t : { ...t, mix }]; })),
    });
  },
});
export const updateBus = defineCommand({
  id: 'timeline.updateBus',
  args: z.object({ ...seq, busId: id, name: busSchema.shape.name.min(1).optional(), muted: z.boolean().optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const b = e.seq.buses?.[a.busId] ?? refuse('NOT_FOUND');
    return e.finish({ buses: { ...e.seq.buses, [b.id]: { ...b, name: a.name ?? b.name, muted: a.muted ?? b.muted } } });
  },
});
export const setRoute = defineCommand({
  id: 'timeline.setRoute',
  args: z.object({ ...seq, strip, out: id.nullable() }),
  run: (doc, a, ctx) => edit(doc, a, ctx, ({ out: _old, ...s }, e) => {
    if (a.strip === MASTER_STRIP || (a.out && !canFeed(e.seq, a.strip, a.out))) refuse('BLOCKED');
    return a.out ? { ...s, out: a.out } : s;
  }),
});
/** gain null: убрать посыл. */
export const setSend = defineCommand({
  id: 'timeline.setSend',
  args: z.object({ ...seq, strip, to: id, gain: z.number().min(0).max(MAX_GAIN).nullable(), pre: z.boolean().optional() }),
  run: (doc, a, ctx) => edit(doc, a, ctx, (s, e) => {
    const old = s.sends.find((x) => x.to === a.to);
    if (a.gain === null) return old ? { ...s, sends: s.sends.filter((x) => x !== old) } : refuse('NOT_FOUND');
    if (a.strip === MASTER_STRIP || !canFeed(e.seq, a.strip, a.to)) refuse('BLOCKED');
    const next = { to: a.to, gain: { value: a.gain }, pre: a.pre ?? old?.pre ?? false };
    return { ...s, sends: stripSchema.shape.sends.parse(old ? s.sends.map((x) => (x === old ? next : x)) : [...s.sends, next]) };
  }),
});
/** AU-03. */
export const setLayout = defineCommand({
  id: 'timeline.setLayout',
  args: z.object({ ...seq, layout: z.enum(['stereo', '5.1']) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    return e.finish({ audio: { ...e.seq.audio, layout: a.layout } });
  },
});

// ---------- умный звук ----------

/** AU-20. */
export const setRole = defineCommand({
  id: 'timeline.setRole',
  args: z.object({ ...seq, ids: z.array(id).min(1), role: z.enum(SOUND_ROLES).nullable() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => i.audio);
    if (!items.length) refuse('NOTHING');
    for (const i of items) { const { role: _old, ...audio } = i.audio!; e.put({ ...i, audio: a.role ? { ...audio, role: a.role } : audio }); }
    return e.finish();
  },
});

/** Ручка типа клипа: это параметр обычного эффекта. Нет эффекта, значит ставим. */
export const setRoleKnob = defineCommand({
  id: 'timeline.setRoleKnob',
  args: z.object({ ...seq, ids: z.array(id).min(1), type: z.string(), param: z.string(), value: z.number() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const def = effectDef(a.type);
    if (!def || !isSoundEffect(a.type) || !Object.hasOwn(def.params, a.param)) refuse('NOT_FOUND');
    const items = e.editable(a.ids).filter((i) => i.audio);
    if (!items.length) refuse('NOTHING');
    const value = fitParam(def!.params[a.param]!, a.value);
    for (const i of items) {
      const old = i.effects.find((x) => x.type === a.type);
      const fresh = old ?? newEffect(a.type, e.newId(), 1);
      const next: Effect = { ...fresh, enabled: true, params: { ...fresh.params, [a.param]: { value } } };
      e.put({ ...i, effects: old ? i.effects.map((x) => (x === old ? next : x)) : [...i.effects, next] });
    }
    return e.finish();
  },
});

/**
 * Прореживает записанное движение ручки: лишние точки на прямой не нужны, форма остаётся в пределах tolerance.
 */
export function thin(points: readonly { t: number; v: number }[], tolerance = 0.004): { t: number; v: number }[] {
  if (points.length < 3) return [...points];
  const keep = new Set([0, points.length - 1]);
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [p, q] = [points[a]!, points[b]!];
    let [worst, at] = [tolerance, -1];
    for (let i = a + 1; i < b; i++) {
      const line = p.v + ((q.v - p.v) * (points[i]!.t - p.t)) / Math.max(1, q.t - p.t);
      const off = Math.abs(points[i]!.v - line);
      if (off > worst) [worst, at] = [off, i];
    }
    if (at > 0) { keep.add(at); stack.push([a, at], [at, b]); }
  }
  return [...keep].sort((x, y) => x - y).map((i) => points[i]!);
}

/** AU-21. Приглушает клипы под речь ключами громкости. speech: где говорят, в тиках секвенции. */
export const duck = defineCommand({
  id: 'timeline.duck',
  args: z.object({ ...seq, ids: z.array(id).min(1), speech: z.array(z.object({ from: tick, to: tick })).max(20_000), depth: z.number().min(0).max(60), attack: tick.min(0), release: tick.min(0) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    let hit = false;
    for (const i of e.editable(a.ids)) {
      if (!i.audio) continue;
      const base = Math.max(i.audio.gain.value, ...(i.audio.gain.keys ?? []).map((k) => k.v));
      const keys = duckKeys(a.speech.map((s) => ({ from: s.from - i.start, to: s.to - i.start })), i.duration, base, a);
      if (!keys.length && !i.audio.gain.keys?.length) continue;
      hit = true;
      e.put({ ...i, audio: { ...i.audio, gain: keys.length ? { value: base, keys } : { value: base } } });
    }
    return hit ? e.finish() : refuse('NOTHING');
  },
});
/** Опустились до начала слова, поднялись после конца. Между близкими фразами громкость не возвращаем: качели слышнее слов. */
export function duckKeys(speech: readonly { from: number; to: number }[], length: number, base: number, o: { depth: number; attack: number; release: number }): Key<number>[] {
  const low = base * 10 ** (-o.depth / 20);
  const joined: { from: number; to: number }[] = [];
  for (const s of [...speech].sort((p, q) => p.from - q.from)) {
    if (s.to <= 0 || s.from >= length) continue;
    const last = joined.at(-1);
    if (last && s.from - last.to < (o.attack + o.release) * 1.5) last.to = Math.max(last.to, s.to);
    else joined.push({ ...s });
  }
  const keys: Key<number>[] = [];
  const put = (t: number, v: number) => { const at = Math.round(Math.min(length, Math.max(0, t)) / 5) * 5; if (keys.at(-1)?.t === at) keys.pop(); keys.push({ t: at, v, interp: 'linear' }); };
  for (const s of joined) {
    const down = s.from - o.attack;
    if (down > 0) put(down, base);
    put(Math.max(0, s.from), low);
    if (s.to < length) { put(s.to, low); put(s.to + o.release, base); }
  }
  return keys;
}

/** AU-23. Маркеры на удары. Прежние удары в этом отрезке заменяются. */
export const setBeats = defineCommand({
  id: 'timeline.setBeats',
  args: z.object({ ...seq, from: tick, to: tick, at: z.array(tick.min(0)).max(20_000) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const kept = Object.entries(e.seq.markers).filter(([, m]) => m.kind !== 'beat' || m.at < a.from || m.at >= a.to);
    const made = [...new Set(a.at.map((t) => e.snap(t)))].map((at) => { const fresh = e.newId(); return [fresh, { id: fresh, at, duration: 0, name: '', color: 'amber', kind: 'beat' as const, note: '' }] as const; });
    return e.finish({ markers: Object.fromEntries([...kept, ...made]) });
  },
});
/** Раскладывает клипы по ударам: каждый от одного удара до следующего. Каких не хватило материала, те короче. */
export const layOnBeats = defineCommand({
  id: 'timeline.layOnBeats',
  args: z.object({ ...seq, ids: z.array(id).min(1), beats: z.array(tick.min(0)).min(2).max(20_000) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const beats = [...new Set(a.beats.map((t) => e.snap(t)))].sort((p, q) => p - q);
    const all = e.editable(a.ids).sort((p, q) => p.start - q.start);
    // Звук едет вместе со своей картинкой, а сам по себе по ударам не раскладывается.
    const lead = all.filter((i) => e.track(i.trackId).kind === 'video');
    if (!lead.length || beats.length < 2) refuse('NOTHING');
    const track = lead[0]!.trackId;
    const plan: Item[] = [];
    const taken = new Set<string>();
    const gone: string[] = [];
    lead.slice(0, beats.length - 1).forEach((v, n) => {
      const [from, to] = [beats[n]!, beats[n + 1]!];
      const seen = new Set<string>();
      const sound = all.filter((i) => v.linkId && i.linkId === v.linkId && e.track(i.trackId).kind === 'audio' && !taken.has(i.id) && !seen.has(i.trackId) && !!seen.add(i.trackId));
      const fit = (i: Item, length: number) => (length === i.duration ? i : e.cutTail(i, i.duration - length));
      const room = (i: Item) => i.duration + e.handles(i).tail;
      const length = Math.max(e.step, Math.min(to - from, Math.floor(room(v) / e.step) * e.step));
      plan.push({ ...fit(v, length), start: from, trackId: track });
      for (const i of sound) {
        taken.add(i.id);
        // Звук мог начинаться раньше или позже картинки: с губами он должен остаться вместе.
        const early = v.start - i.start;
        if (early >= i.duration) { gone.push(i.id); continue; }
        const a = early > 0 ? e.cutHead(i, early) : i;
        const late = a.start - v.start;
        const size = Math.min(length - late, room(a));
        if (size < e.step) gone.push(i.id);
        else plan.push({ ...fit(a, size), start: from + late });
      }
    });
    for (const i of all) if (gone.includes(i.id) || plan.some((p) => p.id === i.id)) e.remove(i);
    for (const p of plan) e.clear(p.trackId, p.start, endOf(p));
    for (const p of plan) e.put(p);
    return e.finish();
  },
});
