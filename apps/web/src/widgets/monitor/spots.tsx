'use client';

import type { Item, Tick } from '@editor/schema';
import { useTranslations } from 'next-intl';
import { spotsAt, trackPoints, useEditor, useEditorState } from '@/features/editor';

type P = { x: number; y: number };

/** Точки трекинга (MK-06): пока их ставят, каждый щелчок добавляет одну. Поставили последнюю, и расчёт пошёл. */
export function Spots({ item, t, at, inverse, point, px }: { item: Item; t: Tick; at: (x: number, y: number) => P; inverse: (p: P) => P; point: (e: React.PointerEvent) => P; px: number }) {
  const s = useEditor();
  const tr = useTranslations('look');
  const state = useEditorState((x) => x.tracker)!;
  const live = useEditorState((x) => (x.vision?.kind === 'points' ? x.vision.live?.spots : undefined));
  const placing = 'placing' in state ? state : null;
  const saved = 'id' in state ? item.trackers?.find((x) => x.id === state.id) : undefined;
  const moving = live && Array.from({ length: live.length / 2 }, (_, i) => ({ x: live[i * 2]!, y: live[i * 2 + 1]! }));
  const spots = moving ?? placing?.spots ?? (saved ? spotsAt(saved, t) : []);
  const more = placing && placing.spots.length < placing.placing;
  return (
    <>
      {more && <rect data-spots x={-1e5} y={-1e5} width={2e5} height={2e5} className="cursor-crosshair fill-transparent" onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        const q = inverse(point(e));
        if (q.x < 0 || q.x > 1 || q.y < 0 || q.y > 1) return;
        const next = [...placing.spots, q];
        s.ui.setState({ tracker: { ...placing, spots: next } });
        if (next.length === placing.placing) void trackPoints(s, item.id, next, tr('trackerName', { n: (item.trackers?.length ?? 0) + 1, points: next.length }));
      }} />}
      {spots.length > 1 && <polygon points={spots.map((p) => { const q = at(p.x, p.y); return `${q.x},${q.y}`; }).join(' ')} className="pointer-events-none fill-none stroke-accent/60" vectorEffect="non-scaling-stroke" />}
      {spots.map((p, i) => { const q = at(p.x, p.y); return <path key={i} d={`M${q.x - 9 * px} ${q.y}h${18 * px}M${q.x} ${q.y - 9 * px}v${18 * px}M${q.x - 5 * px} ${q.y - 5 * px}h${10 * px}v${10 * px}h${-10 * px}z`} className="pointer-events-none fill-none stroke-accent stroke-2" vectorEffect="non-scaling-stroke" />; })}
    </>
  );
}
