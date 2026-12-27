import { MAX_GAIN, itemSchema, sourceOffset, type Item, type Tick } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { clipFrom } from './items.js';
import { endOf, SequenceEdit, usedOf, retime } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const tick = z.int();
const seq = { sequenceId: id };
const ids = z.array(id).min(1);
/** Тиков в одном сэмпле 48 кГц. */
const SAMPLE = 5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Сдвиг в разрешённых пределах и целыми кадрами. Соседом бывает звук, подрезанный до сэмпла:
 * без округления он увёл бы за собой и картинку, а ей мимо кадра стоять нельзя.
 */
function limited(delta: Tick, lo: Tick, hi: Tick, step: Tick): Tick {
  const [a, b] = [Math.ceil(lo / step - 1e-9) * step, Math.floor(hi / step + 1e-9) * step];
  return a > b ? 0 : clamp(delta, a, b);
}

// ---------- вставка ----------

const clipSchema = z.object({
  trackId: id,
  mediaRefId: id,
  sourceIn: tick.min(0),
  duration: tick.positive(),
  audio: z.boolean(),
  speed: z.number().positive().optional(),
});

/** TL-10 и TL-11. Клипы одного вызова связаны: это картинка и звук одного файла. */
export const placeClips = defineCommand({
  id: 'timeline.placeClips',
  args: z.object({ ...seq, at: tick.min(0), clips: z.array(clipSchema).min(1), mode: z.enum(['overwrite', 'insert']) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const at = e.snap(a.at);
    const linkId = a.clips.length > 1 ? e.newId() : undefined;
    const items = a.clips.map((c) => {
      if (e.track(c.trackId).locked) refuse('LOCKED');
      if ((e.track(c.trackId).kind === 'audio') !== c.audio) refuse('NOT_FOUND');
      const ref = Object.hasOwn(doc.mediaRefs, c.mediaRefId) ? doc.mediaRefs[c.mediaRefId]! : refuse('NOT_FOUND');
      const speed = c.speed ?? 1;
      const free = ref.kind === 'image' || ref.duration === undefined ? Infinity : (ref.duration - c.sourceIn) / speed;
      const duration = Math.min(Math.max(e.step, e.snap(c.duration)), Math.floor(free / e.step + 1e-9) * e.step);
      if (duration < e.step) refuse('SHORT_SOURCE');
      return clipFrom(ref, { ...c, speed, id: e.newId(), start: at, duration, ...(linkId ? { linkId } : {}) });
    });
    // Картинка и звук кончаются вместе.
    const duration = Math.min(...items.map((i) => i.duration));
    const targets = items.map((i) => i.trackId);
    if (new Set(targets).size !== targets.length) refuse('BLOCKED');
    const links = new Map<string, string>();
    if (a.mode === 'insert') e.open(at, duration, e.synced(targets), links);
    for (const i of items) {
      e.clear(i.trackId, at, at + duration, links);
      e.put({ ...i, duration });
    }
    return e.finish();
  },
});

/** Вставка скопированных клипов. Время в них отсчитывается от нуля. */
export const pasteItems = defineCommand({
  id: 'timeline.pasteItems',
  args: z.object({ ...seq, at: tick.min(0), items: z.array(itemSchema).min(1), mode: z.enum(['overwrite', 'insert']) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const at = e.snap(a.at);
    const links = new Map<string, string>();
    const remap = (old: string | undefined, map: Map<string, string>) => {
      if (!old) return undefined;
      if (!map.has(old)) map.set(old, e.newId());
      return map.get(old);
    };
    const groups = new Map<string, string>();
    const fresh = a.items.map((i) => {
      if (e.track(i.trackId).locked) refuse('LOCKED');
      if ((e.track(i.trackId).kind === 'caption') !== (i.kind === 'caption')) refuse('NOT_FOUND');
      if (i.mediaRefId && !Object.hasOwn(doc.mediaRefs, i.mediaRefId)) refuse('NOT_FOUND');
      const { linkId, groupId, ...rest } = i;
      const start = at + e.snap(i.start);
      return {
        ...rest, id: e.newId(), start, duration: Math.max(e.step, e.snap(i.duration)),
        ...(linkId ? { linkId: remap(linkId, links)! } : {}), ...(groupId ? { groupId: remap(groupId, groups)! } : {}),
      };
    });
    if (a.mode === 'insert') e.open(at, Math.max(...fresh.map(endOf)) - at, e.synced(fresh.map((i) => i.trackId)));
    for (const i of fresh) {
      const length = e.sourceLength(i);
      if (length !== null && usedOf(i) > length) refuse('SHORT_SOURCE');
      e.clear(i.trackId, i.start, endOf(i));
      e.put(i);
    }
    return e.finish();
  },
});

// ---------- удаление ----------

/** TL-12. Lift оставляет пустоту, extract сдвигает всё правее. */
export const removeRange = defineCommand({
  id: 'timeline.removeRange',
  args: z.object({ ...seq, from: tick.min(0), to: tick, trackIds: z.array(id), ripple: z.boolean() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const [from, to] = [e.snap(a.from), e.snap(a.to)];
    if (to <= from) refuse('NOTHING');
    const targets = a.trackIds.filter((t) => !e.track(t).locked);
    const tracks = a.ripple ? e.synced(targets) : targets;
    if (!tracks.length) refuse('LOCKED');
    const links = new Map<string, string>();
    for (const t of tracks) e.clear(t, from, to, links);
    if (a.ripple) e.shift(to, from - to, tracks);
    return e.finish();
  },
});

const span = z.object({ from: tick.min(0), to: tick });
/** Склеивает участки, которые заходят друг на друга, и ставит их по порядку. */
function joined(spans: { from: Tick; to: Tick }[]): { from: Tick; to: Tick }[] {
  const out: { from: Tick; to: Tick }[] = [];
  for (const s of spans.filter((x) => x.to > x.from).sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}
/** TX-30. Много участков разом: паузы, слова-паразиты. keep: дорожки, которые остаются на месте, например музыка. */
export const removeRanges = defineCommand({
  id: 'timeline.removeRanges',
  args: z.object({ ...seq, ranges: z.array(span).min(1).max(20_000), trackIds: z.array(id), keep: z.array(id).default([]) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const ranges = joined(a.ranges.map((r) => ({ from: e.snap(r.from), to: e.snap(r.to) })));
    if (!ranges.length) refuse('NOTHING');
    const keep = new Set(a.keep);
    const tracks = e.synced(a.trackIds.filter((t) => !e.track(t).locked)).filter((t) => !keep.has(t));
    if (!tracks.length) refuse('LOCKED');
    // Справа налево: место левых участков от правых не зависит.
    for (const { from, to } of ranges.reverse()) {
      const links = new Map<string, string>();
      for (const t of tracks) e.clear(t, from, to, links);
      e.shift(to, from - to, tracks);
    }
    return e.finish();
  },
});
/** TX-30. Переставляет кусок монтажа целиком: абзац расшифровки, сцену. at: куда, в нынешнем времени. */
export const moveRange = defineCommand({
  id: 'timeline.moveRange',
  args: z.object({ ...seq, from: tick.min(0), to: tick, at: tick.min(0), trackIds: z.array(id), keep: z.array(id).default([]) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const [from, to, at] = [e.snap(a.from), e.snap(a.to), e.snap(a.at)];
    if (to <= from || (at >= from && at <= to)) refuse('NOTHING');
    const keep = new Set(a.keep);
    const tracks = e.synced(a.trackIds.filter((t) => !e.track(t).locked)).filter((t) => !keep.has(t));
    if (!tracks.length) refuse('LOCKED');
    const [left, right] = [new Map<string, string>(), new Map<string, string>()];
    const taken: Item[] = [];
    for (const t of tracks) {
      for (const [edge, links] of [[to, right], [from, left]] as const) {
        const over = e.on(t).find((i) => i.start < edge && endOf(i) > edge);
        if (over) e.split(over, edge, links);
      }
      for (const i of e.on(t).filter((x) => x.start >= from && endOf(x) <= to)) { taken.push(i); e.remove(i); }
    }
    e.shift(to, from - to, tracks);
    const target = at > to ? at - (to - from) : at;
    e.open(target, to - from, tracks);
    for (const i of taken) e.put({ ...i, start: i.start - from + target });
    return e.finish();
  },
});

export const removeItems = defineCommand({
  id: 'timeline.removeItems',
  args: z.object({ ...seq, ids, ripple: z.boolean() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids);
    for (const i of items) e.remove(i);
    if (a.ripple) {
      // Клипы видео и звука занимают одно время: склеиваем участки и закрываем их справа налево.
      const spans: [Tick, Tick][] = [];
      for (const i of [...items].sort((x, y) => x.start - y.start)) {
        const last = spans.at(-1);
        if (last && i.start <= last[1]) last[1] = Math.max(last[1], endOf(i));
        else spans.push([i.start, endOf(i)]);
      }
      const tracks = e.synced(items.map((i) => i.trackId));
      for (const [from, to] of spans.reverse()) {
        const { room } = e.roomLeft(to, tracks);
        e.shift(to, -Math.min(to - from, room), tracks);
      }
    }
    return e.finish();
  },
});

/** TL-19. at: пробел в этой точке, null: все пробелы дорожки. */
export const closeGaps = defineCommand({
  id: 'timeline.closeGaps',
  args: z.object({ ...seq, trackId: id, at: tick.nullable() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    if (e.track(a.trackId).locked) refuse('LOCKED');
    const tracks = e.synced([a.trackId]);
    const list = e.on(a.trackId);
    const gaps = list
      .map((i, k) => [k ? endOf(list[k - 1]!) : 0, i.start] as const)
      .filter(([from, to]) => to > from && (a.at === null || (a.at >= from && a.at < to)));
    let closed = false;
    for (const [from, to] of gaps.reverse()) {
      const by = Math.min(to - from, e.roomLeft(to, tracks).room);
      if (by > 0) { e.shift(to, -by, tracks); closed = true; }
    }
    return closed ? e.finish() : refuse(gaps.length ? 'BLOCKED' : 'NOTHING');
  },
});

// ---------- перемещение ----------

export const moveItems = defineCommand({
  id: 'timeline.moveItems',
  args: z.object({
    ...seq, ids, delta: tick,
    /** На сколько дорожек вверх для видео и вниз для звука. */
    lanes: z.object({ video: z.int(), audio: z.int(), caption: z.int() }).partial().default({}),
    mode: z.enum(['overwrite', 'insert']).default('overwrite'),
    fine: z.boolean().default(false),
  }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids);
    const fine = a.fine && items.every((i) => e.track(i.trackId).kind === 'audio');
    const first = Math.min(...items.map((i) => i.start));
    const delta = fine ? Math.max(Math.round(a.delta / SAMPLE) * SAMPLE, -first) : limited(e.snap(a.delta), -first, Infinity, e.step);
    const lanes = { video: e.tracks('video'), audio: e.tracks('audio'), caption: e.tracks('caption') };
    const shift = { video: 0, audio: 0, caption: 0 };
    for (const kind of ['video', 'audio', 'caption'] as const) {
      const rows = items.filter((i) => e.track(i.trackId).kind === kind).map((i) => lanes[kind].findIndex((t) => t.id === i.trackId));
      if (rows.length) shift[kind] = clamp(a.lanes[kind] ?? 0, -Math.min(...rows), lanes[kind].length - 1 - Math.max(...rows));
    }
    const moved = items.map((i) => {
      const { kind } = e.track(i.trackId);
      const target = lanes[kind][lanes[kind].findIndex((t) => t.id === i.trackId) + shift[kind]]!;
      if (target.locked) refuse('LOCKED');
      return { ...i, trackId: target.id, start: i.start + delta };
    });
    if (!delta && moved.every((m, k) => m.trackId === items[k]!.trackId)) return doc;
    for (const i of items) e.remove(i);
    const links = new Map<string, string>();
    if (a.mode === 'insert') {
      const from = Math.floor(Math.min(...moved.map((i) => i.start)) / e.step + 1e-9) * e.step;
      e.open(from, Math.ceil(Math.max(...moved.map(endOf)) / e.step - 1e-9) * e.step - from, e.synced(moved.map((i) => i.trackId)), links);
    }
    for (const i of moved) e.clear(i.trackId, i.start, endOf(i), links);
    for (const i of moved) e.put(i);
    return e.finish();
  },
});

/** TL-20. Меняет клип местами с соседом вместе со связанным звуком. */
export const swapItems = defineCommand({
  id: 'timeline.swapItems',
  args: z.object({ ...seq, id, direction: z.enum(['left', 'right']) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const [me] = e.editable([a.id]);
    const other = (a.direction === 'right' ? e.after(me!) : e.before(me!)) ?? refuse('NOTHING');
    const [left, right] = a.direction === 'right' ? [me!, other] : [other, me!];
    const linked = (i: Item) => (i.linkId ? Object.values(doc.sequences[a.sequenceId]!.items).filter((x) => x.linkId === i.linkId) : [i]);
    // Клипы одной связки менять местами нельзя: каждый поехал бы сразу в обе стороны.
    if (left.linkId && left.linkId === right.linkId) refuse('BLOCKED', other.id);
    const gap = right.start - endOf(left);
    const moved = [
      ...linked(left).map((i) => ({ ...i, start: i.start + right.duration + gap })),
      ...linked(right).map((i) => ({ ...i, start: i.start - left.duration - gap })),
    ];
    // Сосед подрезан мимо кадра: картинка после обмена встала бы тоже мимо.
    for (const i of moved) if (e.track(i.trackId).locked || i.start < 0 || (e.track(i.trackId).kind !== 'audio' && i.start % e.step)) refuse('BLOCKED', i.id);
    for (const i of moved) e.remove(e.find(i.id)!);
    for (const i of moved) {
      const hit = e.on(i.trackId).find((x) => x.start < endOf(i) && endOf(x) > i.start);
      if (hit) refuse('BLOCKED', hit.id);
      e.put(i);
    }
    return e.finish();
  },
});

// ---------- подрезка ----------

const edge = z.enum(['start', 'end']);

/** TL-13 и обычная подрезка края. Сдвиг упирается в исходник, соседа и длину в один кадр. */
export const trimItems = defineCommand({
  id: 'timeline.trimItems',
  args: z.object({ ...seq, ids, edge, delta: tick, ripple: z.boolean(), /** До сэмпла, а не до кадра (AU-04). Только звук: картинка живёт на кадрах. */ fine: z.boolean().default(false) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const edgeOf = (i: Item) => (a.edge === 'start' ? i.start : endOf(i));
    const all = e.editable(a.ids);
    // Сдвиг возможен только от одной точки: берём клипы, край которых совпадает с первым.
    const items = a.ripple ? all.filter((i) => edgeOf(i) === edgeOf(all[0]!)) : all;
    const fine = a.fine && !a.ripple && items.every((i) => e.track(i.trackId).kind === 'audio');
    const least = fine ? SAMPLE * 48 : e.step;
    const own = new Set(items.map((i) => i.id));
    let lo = -Infinity;
    let hi = Infinity;
    for (const i of items) {
      const h = e.handles(i);
      if (a.edge === 'start') {
        const prev = e.before(i);
        lo = Math.max(lo, -h.head, a.ripple ? -Infinity : (prev ? endOf(prev) : 0) - i.start);
        hi = Math.min(hi, i.duration - least);
      } else {
        const next = e.after(i);
        lo = Math.max(lo, least - i.duration);
        hi = Math.min(hi, h.tail, a.ripple || !next ? Infinity : next.start - endOf(i));
      }
    }
    const tracks = e.synced(items.map((i) => i.trackId));
    const anchor = edgeOf(items[0]!);
    const how = { skip: own, strict: a.edge === 'start' };
    if (a.ripple) {
      const others = tracks.filter((t) => !items.some((i) => i.trackId === t));
      const { room } = e.roomLeft(anchor, others, how);
      if (a.edge === 'start') hi = Math.min(hi, room);
      else lo = Math.max(lo, -room);
    }
    const delta = fine ? clamp(Math.round(a.delta / SAMPLE) * SAMPLE, lo, hi) : limited(e.snap(a.delta), lo, hi, e.step);
    if (!delta) return doc;
    for (const i of items) {
      if (a.edge === 'end') e.put(e.cutTail(i, -delta));
      else e.put(a.ripple ? { ...e.cutHead(i, delta), start: i.start } : e.cutHead(i, delta));
    }
    if (a.ripple) e.shift(anchor, a.edge === 'start' ? -delta : delta, tracks, how);
    return e.finish();
  },
});

/** TL-14. Склейка двигается, общая длина не меняется. */
export const rollEdit = defineCommand({
  id: 'timeline.rollEdit',
  args: z.object({ ...seq, left: z.array(id), right: z.array(id), delta: tick }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    if (!a.left.length || !a.right.length) refuse('NOTHING');
    const [left, right] = [e.editable(a.left), e.editable(a.right)];
    const lo = Math.max(...left.map((i) => e.step - i.duration), ...right.map((i) => -e.handles(i).head));
    const hi = Math.min(...right.map((i) => i.duration - e.step), ...left.map((i) => e.handles(i).tail));
    // Соседи, которых нет в наборе, тоже ограничивают движение.
    const own = new Set([...left, ...right].map((i) => i.id));
    const nextLimit = Math.min(...left.map((i) => { const n = e.after(i); return n && !own.has(n.id) ? n.start - endOf(i) : Infinity; }));
    const prevLimit = Math.max(...right.map((i) => { const p = e.before(i); return p && !own.has(p.id) ? endOf(p) - i.start : -i.start; }));
    const delta = limited(e.snap(a.delta), Math.max(lo, prevLimit), Math.min(hi, nextLimit), e.step);
    if (!delta) return doc;
    for (const i of left) e.put(e.cutTail(i, -delta));
    for (const i of right) e.put(e.cutHead(i, delta));
    return e.finish();
  },
});

/** TL-15. Границы на месте, меняется содержимое. delta > 0: материал раньше. */
export const slipItems = defineCommand({
  id: 'timeline.slipItems',
  args: z.object({ ...seq, ids, delta: tick }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => e.sourceLength(i) !== null);
    if (!items.length) refuse('NOTHING');
    let lo = -Infinity;
    let hi = Infinity;
    for (const i of items) {
      const h = e.handles(i);
      const [early, late] = i.time.reverse ? [h.tail, h.head] : [h.head, h.tail];
      hi = Math.min(hi, early);
      lo = Math.max(lo, -late);
    }
    const delta = clamp(e.snap(a.delta), lo, hi);
    if (!delta) return doc;
    for (const i of items) e.put({ ...i, sourceIn: i.sourceIn - Math.round(delta * (usedOf(i) / i.duration)) });
    return e.finish();
  },
});

/** TL-16. Клип едет, соседи встык подстраивают свои края. */
export const slideItems = defineCommand({
  id: 'timeline.slideItems',
  args: z.object({ ...seq, ids, delta: tick }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids);
    // Выбранные клипы, которые стоят встык, едут одним блоком.
    const own = new Set(items.map((i) => i.id));
    const plans = items.flatMap((i) => {
      const prev = e.before(i);
      const next = e.after(i);
      const joinPrev = !!prev && endOf(prev) === i.start;
      const joinNext = !!next && next.start === endOf(i);
      return [{
        i, prev: prev && own.has(prev.id) ? undefined : prev, next: next && own.has(next.id) ? undefined : next,
        joinPrev: joinPrev && !own.has(prev.id), joinNext: joinNext && !own.has(next.id),
      }];
    });
    let lo = -Infinity;
    let hi = Infinity;
    for (const p of plans) {
      lo = Math.max(lo, p.joinPrev ? e.step - p.prev!.duration : (p.prev ? endOf(p.prev) : 0) - p.i.start);
      hi = Math.min(hi, p.joinNext ? p.next!.duration - e.step : p.next ? p.next.start - endOf(p.i) : Infinity);
      if (p.joinPrev) hi = Math.min(hi, e.handles(p.prev!).tail);
      if (p.joinNext) lo = Math.max(lo, -e.handles(p.next!).head);
    }
    const delta = limited(e.snap(a.delta), lo, hi, e.step);
    if (!delta) return doc;
    for (const p of plans) {
      if (p.joinPrev) e.put(e.cutTail(e.find(p.prev!.id)!, -delta));
      if (p.joinNext) e.put(e.cutHead(e.find(p.next!.id)!, delta));
    }
    for (const { i } of plans) e.put({ ...i, start: i.start + delta });
    return e.finish();
  },
});

const SPEED = { min: 0.01, max: 100 };

/** TL-17. Тянем край, материал тот же, меняется скорость. */
export const stretchItems = defineCommand({
  id: 'timeline.stretchItems',
  args: z.object({ ...seq, ids, edge, delta: tick }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => e.sourceLength(i) !== null && usedOf(i) > 0);
    if (!items.length) refuse('NOTHING');
    let lo = -Infinity;
    let hi = Infinity;
    for (const i of items) {
      const frames = (t: number, round: (n: number) => number) => round(t / e.step) * e.step;
      const shortest = Math.max(e.step, frames(usedOf(i) / SPEED.max, Math.ceil));
      const longest = frames(usedOf(i) / SPEED.min, Math.floor);
      const [prev, next] = [e.before(i), e.after(i)];
      if (a.edge === 'end') {
        lo = Math.max(lo, shortest - i.duration);
        hi = Math.min(hi, longest - i.duration, next ? next.start - endOf(i) : Infinity);
      } else {
        lo = Math.max(lo, i.duration - longest, (prev ? endOf(prev) : 0) - i.start);
        hi = Math.min(hi, i.duration - shortest);
      }
    }
    const delta = limited(e.snap(a.delta), lo, hi, e.step);
    if (!delta) return doc;
    for (const i of items) {
      const duration = i.duration + (a.edge === 'end' ? delta : -delta);
      const k = i.duration / duration;
      const curve = { value: i.time.curve.value * k, ...(i.time.curve.keys?.length ? { keys: i.time.curve.keys.map((x) => ({ ...x, v: x.v * k })) } : {}) };
      e.put(retime({ ...i, start: a.edge === 'end' ? i.start : i.start + delta, duration, time: { ...i.time, curve } }, (t) => (t * duration) / i.duration));
    }
    return e.finish();
  },
});

/** Точная скорость числом. Без сдвига клип, которому стало тесно, подрезается. */
export const setSpeed = defineCommand({
  id: 'timeline.setSpeed',
  args: z.object({ ...seq, ids, speed: z.number().min(SPEED.min).max(SPEED.max), ripple: z.boolean() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => e.sourceLength(i) !== null && usedOf(i) > 0).sort((x, y) => y.start - x.start);
    if (!items.length) refuse('NOTHING');
    const tracks = e.synced(items.map((i) => i.trackId));
    const own = new Set(items.map((i) => i.id));
    const done = new Set<string>();
    for (const first of items) {
      if (done.has(first.id)) continue;
      // Картинка и звук одного файла меняются одним шагом, иначе сдвиг применился бы дважды.
      const pair = items.filter((i) => i.start === first.start && i.duration === first.duration);
      pair.forEach((i) => done.add(i.id));
      const wanted = Math.max(e.step, Math.floor(usedOf(first) / a.speed / e.step + 1e-9) * e.step);
      const grow = wanted - first.duration;
      const end = endOf(first);
      let duration = wanted;
      if (a.ripple && grow < 0) {
        const others = tracks.filter((t) => !pair.some((i) => i.trackId === t));
        const room = Math.min(-grow, e.roomLeft(end, others).room);
        for (const i of pair) e.put(retime({ ...i, duration, time: { ...i.time, curve: { value: a.speed } } }, (t) => sourceOffset(i.time.curve, t) / a.speed));
        e.shift(end, -room, tracks, { skip: new Set(pair.map((i) => i.id)) });
        continue;
      }
      if (a.ripple && grow > 0) e.shift(end, grow, tracks, { skip: own.size ? new Set(pair.map((i) => i.id)) : undefined });
      else if (grow > 0) duration = Math.min(wanted, ...pair.map((i) => { const n = e.after(i); return n ? n.start - i.start : Infinity; }));
      for (const i of pair) e.put(retime({ ...i, duration, time: { ...i.time, curve: { value: a.speed } } }, (t) => sourceOffset(i.time.curve, t) / a.speed));
    }
    return e.finish();
  },
});

// ---------- разрез, замена, связка ----------

/** TL-18. */
export const splitItems = defineCommand({
  id: 'timeline.splitItems',
  args: z.object({ ...seq, ids, at: tick }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const at = e.snap(a.at);
    const links = new Map<string, string>();
    const cut = e.editable(a.ids).map((i) => e.split(i, at, links)).filter(Boolean);
    return cut.length ? e.finish() : refuse('NOTHING');
  },
});

/** TL-22. Длина, эффекты и ключи остаются. */
export const replaceClip = defineCommand({
  id: 'timeline.replaceClip',
  args: z.object({ ...seq, ids, mediaRefId: id, sourceIn: tick.min(0) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const ref = Object.hasOwn(doc.mediaRefs, a.mediaRefId) ? doc.mediaRefs[a.mediaRefId]! : refuse('NOT_FOUND');
    for (const i of e.editable(a.ids)) {
      if (i.kind !== 'media') continue;
      const sound = e.track(i.trackId).kind === 'audio';
      if (sound ? ref.hasAudio === false : ref.kind === 'audio') continue;
      const used = usedOf(i);
      if (ref.duration !== undefined && ref.kind !== 'image' && used > ref.duration) refuse('SHORT_SOURCE', i.id);
      e.put({ ...i, kind: 'media', mediaRefId: ref.id, sourceIn: ref.kind === 'image' ? 0 : a.sourceIn });
    }
    return e.finish();
  },
});

const setAll = (name: string, change: (i: Item, link: string) => Item) =>
  defineCommand({
    id: name,
    args: z.object({ ...seq, ids }),
    run(doc, a, ctx) {
      const e = new SequenceEdit(doc, a.sequenceId, ctx);
      const link = e.newId();
      for (const i of e.editable(a.ids)) e.put(change(i, link));
      return e.finish();
    },
  });
const drop = <K extends 'linkId' | 'groupId'>(i: Item, key: K): Item => {
  const { [key]: _gone, ...rest } = i;
  return rest as Item;
};
export const linkItems = setAll('timeline.linkItems', (i, linkId) => ({ ...i, linkId }));
export const unlinkItems = setAll('timeline.unlinkItems', (i) => drop(i, 'linkId'));
export const groupItems = setAll('timeline.groupItems', (i, groupId) => ({ ...i, groupId }));
export const ungroupItems = setAll('timeline.ungroupItems', (i) => drop(i, 'groupId'));

export const enableItems = defineCommand({
  id: 'timeline.enableItems',
  args: z.object({ ...seq, ids, enabled: z.boolean() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    for (const i of e.editable(a.ids)) e.put({ ...i, enabled: a.enabled });
    return e.finish();
  },
});

/** Громкость клипа, где 1 без изменений. */
export const setGain = defineCommand({
  id: 'timeline.setGain',
  args: z.object({ ...seq, ids, gain: z.number().min(0).max(MAX_GAIN) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => i.audio);
    if (!items.length) refuse('NOTHING');
    for (const i of items) e.put({ ...i, audio: { ...i.audio!, gain: { value: a.gain } } });
    return e.finish();
  },
});
