import { EASINGS, type Easing, type Handle, type Key, type Tick } from '@editor/schema';

/** Действия с группой ключей (CL-24). Чистые функции: на входе и выходе весь список ключей значения. */
type Picked = ReadonlySet<Tick>;
const sort = (k: Key[]) => k.sort((a, b) => a.t - b.t);
/** Сдвинутый ключ вытесняет тот, что стоял на его новом месте. */
const merge = (rest: Key[], moved: Key[]) => { const taken = new Set(moved.map((k) => k.t)); return sort([...rest.filter((k) => !taken.has(k.t)), ...moved]); };

const shiftBy = (keys: readonly Key[], picked: Picked, f: (t: Tick) => Tick): Key[] =>
  merge(keys.filter((k) => !picked.has(k.t)), keys.filter((k) => picked.has(k.t)).map((k) => ({ ...k, t: f(k.t) })));

export const moveKeys = (keys: readonly Key[], picked: Picked, by: Tick): Key[] => shiftBy(keys, picked, (t) => t + by);
/** Растягивает относительно точки from. */
export const stretchKeys = (keys: readonly Key[], picked: Picked, from: Tick, k: number, step: Tick): Key[] => shiftBy(keys, picked, (t) => Math.round((from + (t - from) * k) / step) * step);
export const dropKeys = (keys: readonly Key[], picked: Picked): Key[] => keys.filter((k) => !picked.has(k.t));

const flip = (h: Handle | undefined): Handle | undefined => h && { x: 1 - h.x, y: 1 - h.y };
/** Отражает анимацию во времени между from и to. Форма каждого отрезка тоже зеркальная. */
export function reverseKeys(keys: readonly Key[], picked: Picked, from: Tick, to: Tick): Key[] {
  const group = keys.filter((k) => picked.has(k.t));
  const n = group.length;
  const turned = group.map((_, i): Key => {
    const old = group[n - 1 - i]!;
    // Отрезок от нового ключа i идёт туда, откуда раньше шёл отрезок к старому ключу.
    const segment = group[n - 2 - i];
    const before = group[n - i];
    const [out, into] = [segment?.interp === 'bezier' ? flip(old.in) : undefined, before && old.interp === 'bezier' ? flip(old.out) : undefined];
    return { t: from + to - old.t, v: old.v, interp: segment?.interp ?? 'linear', ...(out ? { out } : {}), ...(into ? { in: into } : {}) };
  });
  return merge(keys.filter((k) => !picked.has(k.t)), turned);
}
/** Форма перехода от каждого выбранного ключа к следующему. */
export function easeKeys(keys: readonly Key[], picked: Picked, easing: Easing): Key[] {
  const e: { interp: Key['interp']; in?: Handle; out?: Handle } = EASINGS[easing];
  const next = keys.map((k) => ({ ...k }));
  next.forEach((k, i) => {
    if (!picked.has(k.t)) return;
    k.interp = e.interp;
    delete k.out;
    if (e.out) k.out = { ...e.out };
    const after = next[i + 1];
    if (!after) return;
    delete after.in;
    if (e.in) after.in = { ...e.in };
  });
  return next;
}
