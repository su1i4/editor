import type { Item, Sequence, Tick, Track } from '@editor/schema';
import { endOf } from '@editor/timeline';

export const RULER = 30;
export const HEADER = 176;
export const SIZES = { small: { video: 30, audio: 28 }, medium: { video: 54, audio: 46 }, large: { video: 92, audio: 84 } } as const;
const GAP = 2;
const DIVIDER = 6;

export type Row = { track: Track; top: number; height: number };

/** Видео сверху вниз от верхней дорожки, под ним звук. */
export function layout(s: Sequence, size: keyof typeof SIZES): { rows: Row[]; height: number } {
  const all = s.trackOrder.map((t) => s.tracks[t]!);
  const rows: Row[] = [];
  let top = 0;
  for (const track of all.filter((t) => t.kind !== 'audio').reverse()) {
    rows.push({ track, top, height: SIZES[size].video });
    top += SIZES[size].video + GAP;
  }
  top += DIVIDER;
  for (const track of all.filter((t) => t.kind === 'audio')) {
    rows.push({ track, top, height: SIZES[size].audio });
    top += SIZES[size].audio + GAP;
  }
  return { rows, height: top };
}

const cache = new WeakMap<Sequence['items'], Map<string, Item[]>>();
/** Клипы по дорожкам, по порядку. Считается один раз на каждую версию документа. */
export function byTrack(s: Sequence): Map<string, Item[]> {
  let m = cache.get(s.items);
  if (!m) {
    m = new Map();
    for (const i of Object.values(s.items)) {
      const list = m.get(i.trackId);
      if (list) list.push(i);
      else m.set(i.trackId, [i]);
    }
    for (const list of m.values()) list.sort((a, b) => a.start - b.start);
    cache.set(s.items, m);
  }
  return m;
}

/** Номер первого клипа, который кончается после at. */
export function firstVisible(list: Item[], at: Tick): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (endOf(list[mid]!) > at) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export const itemAt = (list: Item[] | undefined, at: Tick): Item | undefined => {
  if (!list) return undefined;
  const i = list[firstVisible(list, at)];
  return i && i.start <= at ? i : undefined;
};

/** Шаг делений линейки: от одного кадра до часа, подпись не чаще чем раз в 90 пикселей. */
export function rulerStep(scale: number, frame: Tick, fps: number): { major: Tick; minor: Tick; fine: boolean } {
  // Кадр шире экрана: делим его на доли секунды, от 0,05 мс.
  if (frame / scale > 900) {
    const major = [12, 24, 48, 120, 240, 480, 1200, 2400].find((t) => t / scale >= 90) ?? 2400;
    return { major, minor: major / (major === 12 || major === 48 || major === 480 ? 4 : 5), fine: true };
  }
  const second = Math.round(fps) * frame;
  const steps: [Tick, number][] = [
    [frame, 1], [2 * frame, 2], [5 * frame, 5], [10 * frame, 10],
    [second, 5], [2 * second, 4], [5 * second, 5], [10 * second, 10], [30 * second, 6], [60 * second, 6], [120 * second, 4], [300 * second, 5], [600 * second, 10], [1800 * second, 6], [3600 * second, 6],
  ];
  const [major, parts] = steps.find(([t]) => t / scale >= 90) ?? steps.at(-1)!;
  return { major, minor: major / parts, fine: false };
}
