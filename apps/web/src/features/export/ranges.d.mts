import type { Item, Marker, Tick } from '@editor/schema';
export type RangeKind = 'all' | 'marks' | 'selection' | 'markers';
export type Range = { from: Tick; to: Tick; name: string };
export function rangesOf(
  kind: RangeKind,
  s: { end: Tick; marks: { in: Tick | null; out: Tick | null }; selected: Pick<Item, 'start' | 'duration'>[]; markers: Pick<Marker, 'at' | 'duration' | 'name' | 'kind'>[] },
): Range[];
export function emptySpans(spans: { start: Tick; duration: Tick }[], from: Tick, to: Tick): { from: Tick; to: Tick }[];
