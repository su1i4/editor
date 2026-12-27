import type { Item, Marker, Tick } from '@editor/schema';

export type Range = { from: Tick; to: Tick; name: string };
export type RangeKind = 'all' | 'marks' | 'selection' | 'markers';

/**
 * Какие куски секвенции экспортировать (EX-08).
 * По маркерам: главы, а если их нет, то все маркеры. Маркер с длиной сам задаёт кусок, точка тянется до следующей.
 */
export function rangesOf(kind: RangeKind, { end, marks, selected, markers }: { end: Tick; marks: { in: Tick | null; out: Tick | null }; selected: readonly Pick<Item, 'start' | 'duration'>[]; markers: readonly Marker[] }): Range[] {
  const clip = (from: Tick, to: Tick, name: string): Range[] => (Math.min(to, end) > Math.max(0, from) ? [{ from: Math.max(0, from), to: Math.min(to, end), name }] : []);
  if (kind === 'marks') return marks.in === null && marks.out === null ? [] : clip(marks.in ?? 0, marks.out ?? end, '');
  if (kind === 'selection') return selected.length ? clip(Math.min(...selected.map((i) => i.start)), Math.max(...selected.map((i) => i.start + i.duration)), '') : [];
  if (kind === 'markers') {
    const chapters = markers.filter((m) => m.kind === 'chapter');
    // Удары музыки это разметка для монтажа, а не куски ролика.
    const list = [...(chapters.length ? chapters : markers.filter((m) => m.kind !== 'beat'))].sort((a, b) => a.at - b.at);
    return list.flatMap((m, i) => clip(m.at, m.duration > 0 ? m.at + m.duration : (list[i + 1]?.at ?? end), m.name));
  }
  return clip(0, end, '');
}

/** Участки, которые не накрыты ни одним отрезком. */
export function emptySpans(spans: readonly { start: Tick; duration: Tick }[], from: Tick, to: Tick): { from: Tick; to: Tick }[] {
  const out: { from: Tick; to: Tick }[] = [];
  let at = from;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.start >= to) break;
    if (s.start > at) out.push({ from: at, to: s.start });
    at = Math.max(at, s.start + s.duration);
  }
  if (at < to) out.push({ from: at, to });
  return out;
}
