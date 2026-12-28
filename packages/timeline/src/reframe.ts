import { clipTimeOf, TICKS_PER_SECOND, type Item, type Key, type Sequence, type Tick } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { thin } from './mix.js';
import { endOf, SequenceEdit, usedOf } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const tick = z.int();

/** CL-30. Где в исходнике тот, за кем идёт кадр: время файла и середина, доли картинки. */
export type SubjectShot = { from: Tick; to: Tick; points: { t: Tick; x: number; y: number }[] };
export type SubjectKey = { t: Tick; x: number; y: number; hold: boolean };

const RATE = 8;
/** Оператор не дёргается: движения мельче этой доли окна не ведёт, остальное ведёт ровно, разгон и остановка длятся около секунды. */
const SLACK = 0.12;
const SMOOTH = 0.5;
/** Путь считается заранее, поэтому кадр не отстаёт: проход вперёд запаздывает, проход назад спешит, середина идёт вместе с человеком. */
export function follow(target: readonly number[], slack: number, sigma: number): number[] {
  const pass = (l: readonly number[]) => { let x = l[0]!; return l.map((v) => (x = Math.min(v + slack, Math.max(v - slack, x)))); };
  const ahead = pass(target);
  const back = pass([...target].reverse()).reverse();
  const mid = ahead.map((v, n) => (v + back[n]!) / 2);
  const r = Math.ceil(sigma * 3);
  return mid.map((_, n) => {
    let [sum, all] = [0, 0];
    for (let k = -r; k <= r; k++) { const w = Math.exp(-(k * k) / (2 * sigma * sigma)); sum += w * mid[Math.min(mid.length - 1, Math.max(0, n + k))]!; all += w; }
    return sum / all;
  });
}

/** Путь кадра внутри клипа. window: какую долю картинки видно по ширине. На склейке путь начинается заново, между планами кадр не едет. */
export function subjectPath(i: Pick<Item, 'sourceIn' | 'duration' | 'time'>, shots: readonly SubjectShot[], window: number): SubjectKey[] {
  const { curve, reverse } = i.time;
  const last = i.sourceIn + usedOf(i);
  const inClip = (s: Tick) => (reverse ? i.duration - clipTimeOf(curve, s - i.sourceIn) : clipTimeOf(curve, s - i.sourceIn));
  const out: SubjectKey[] = [];
  for (const s of shots) {
    const [a, b] = [Math.max(i.sourceIn, s.from), Math.min(last, s.to)];
    const seen = s.points.filter((p) => p.t >= a - TICKS_PER_SECOND && p.t <= b + TICKS_PER_SECOND);
    if (b <= a) continue;
    const start = Math.min(inClip(a), inClip(b));
    const mid = (k: 'x' | 'y') => { const v = seen.map((p) => p[k]).sort((p, q) => p - q); return v.length ? v[v.length >> 1]! : 0.5; };
    const keys: SubjectKey[] = [];
    if (seen.length) {
      // Дрожь рамки убирает медиана по трём соседям.
      const calm = seen.map((p, n) => { const near = seen.slice(Math.max(0, n - 1), n + 2).map((q) => q.x).sort((q, r) => q - r); return { t: p.t, x: near[near.length >> 1]! }; });
      const at = (t: Tick) => { const n = calm.findIndex((p) => p.t >= t); if (n <= 0) return calm[n < 0 ? calm.length - 1 : 0]!.x; const [p, q] = [calm[n - 1]!, calm[n]!]; return p.x + ((q.x - p.x) * (t - p.t)) / Math.max(1, q.t - p.t); };
      const steps = Math.max(1, Math.ceil(((b - a) / TICKS_PER_SECOND) * RATE));
      const times = Array.from({ length: steps + 1 }, (_, n) => a + ((b - a) * n) / steps);
      const x = follow(times.map(at), window * SLACK, SMOOTH * RATE);
      const path = times.map((t, n) => ({ t: Math.round(inClip(t)), v: x[n]! }));
      const y = mid('y');
      for (const p of thin(path.sort((p, q) => p.t - q.t), 0.002)) keys.push({ t: p.t, x: p.v, y, hold: false });
    } else keys.push({ t: Math.round(start), x: 0.5, y: 0.5, hold: false });
    keys.sort((p, q) => p.t - q.t);
    keys[0]!.t = Math.round(start);
    // Последний ключ плана держит кадр до склейки. Стоит он на тик раньше: на самой склейке ключ нового плана.
    const tail = keys.at(-1)!;
    tail.hold = true;
    if (keys.length > 1) tail.t = Math.max(keys.at(-2)!.t + 1, tail.t - 1);
    out.push(...keys);
  }
  return out.sort((p, q) => p.t - q.t);
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** CL-30. Новый размер кадра. Картинка заполняет его целиком, путь записан обычными ключами положения. */
export const reframe = defineCommand({
  id: 'timeline.reframe',
  args: z.object({
    sequenceId: id, width: z.int().min(16).max(8192), height: z.int().min(16).max(8192),
    subjects: z.array(z.object({ itemId: id, aspect: z.number().positive(), keys: z.array(z.object({ t: tick, x: z.number(), y: z.number(), hold: z.boolean() })).max(5000) })).max(20_000),
  }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    if (a.width === e.seq.width && a.height === e.seq.height && !a.subjects.length) refuse('NOTHING');
    const frame = a.width / a.height;
    const path = new Map(a.subjects.map((s) => [s.itemId, s]));
    for (const i of Object.values(e.seq.items)) {
      if (i.kind !== 'media' || e.track(i.trackId).kind !== 'video' || e.track(i.trackId).locked) continue;
      const s = path.get(i.id);
      // Картинка в углу или логотип: её место задал человек.
      if (!s || i.motion.scaleX.keys?.length || i.motion.rotation.value || i.motion.scaleX.value < 0.9) continue;
      const scale = i.motion.scaleX.value;
      const [w, h] = [Math.max(1, s.aspect / frame) * scale, Math.max(1, frame / s.aspect) * scale];
      const place = (k: 'x' | 'y', size: number) => {
        const v = s.keys.map((p) => ({ t: clamp(p.t, 0, i.duration), v: clamp(0.5 + (0.5 - p[k]) * size, 1 - size / 2, size / 2), interp: p.hold ? ('hold' as const) : ('linear' as const) }));
        const unique = v.filter((p, n) => n === 0 || p.t > v[n - 1]!.t);
        const still = unique.every((p) => Math.abs(p.v - unique[0]!.v) < 0.002);
        return !unique.length ? { value: 0.5 } : still ? { value: unique[0]!.v } : { value: unique[0]!.v, keys: unique as Key<number>[] };
      };
      e.put({ ...i, motion: { ...i.motion, fit: 'fill', x: place('x', w), y: place('y', h), anchorX: { value: 0.5 }, anchorY: { value: 0.5 } } });
    }
    return e.finish({ width: a.width, height: a.height });
  },
});

/** Как из планов файлов получить пути для reframe. aspect: стороны картинки файла. */
export function subjectsFor(seq: Sequence, frame: number, of: (mediaRefId: string) => { aspect: number; shots: SubjectShot[] } | null): { itemId: string; aspect: number; keys: SubjectKey[] }[] {
  return Object.values(seq.items).flatMap((i) => {
    if (i.kind !== 'media' || !i.mediaRefId || seq.tracks[i.trackId]?.kind !== 'video') return [];
    const f = of(i.mediaRefId);
    return f ? [{ itemId: i.id, aspect: f.aspect, keys: subjectPath(i, f.shots, Math.min(1, frame / f.aspect)) }] : [];
  });
}

/** TL-24. Режет клип во многих местах разом: так ложатся найденные склейки готового ролика. */
export const splitAt = defineCommand({
  id: 'timeline.splitAt',
  args: z.object({ sequenceId: id, ids: z.array(id).min(1), at: z.array(tick.min(0)).min(1).max(20_000) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    let cut = 0;
    // Справа налево: левая часть сохраняет id, и её можно резать дальше.
    const times = [...new Set(a.at.map(e.snap))].sort((p, q) => q - p);
    const ids = e.editable(a.ids).map((i) => i.id);
    for (const at of times) {
      const links = new Map<string, string>();
      for (const k of ids) { const i = e.find(k); if (i && at > i.start && at < endOf(i) && e.split(i, at, links)) cut++; }
    }
    return cut ? e.finish() : refuse('NOTHING');
  },
});
