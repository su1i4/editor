'use client';

import type { Item, PathNode } from '@editor/schema';
import type { Layout } from '@editor/engine';
import { editShape, editText } from '@editor/timeline';
import { useEffect, useRef } from 'react';
import { useEditor } from '@/features/editor';

type P = { x: number; y: number };
type Space = { spot: (x: number, y: number) => P; back: (p: P) => P; point: (e: React.PointerEvent) => P; px: number };

/** Набор титра прямо на кадре (TX-01). Клавиши ловит невидимое поле, поэтому работают раскладки, буфер и ввод с телефона. */
export function Writing({ item, write, spot, back, point, px }: Space & { item: Item; write: { from: number; to: number; layout: Layout } }) {
  const s = useEditor();
  const el = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const anchor = useRef<number | null>(null);
  const { layout } = write;
  const id = item.id;

  const save = () => {
    clearTimeout(timer.current);
    const v = el.current?.value;
    if (v !== undefined && v !== s.sequence.items[id]?.text?.content) s.settle(editText, { ids: [id], content: v });
  };
  const sync = () => { const { selectionStart: from, selectionEnd: to } = el.current!; const w = s.state.writing; if (w?.id === id && (w.from !== from || w.to !== to)) s.write({ id, from, to }); };
  useEffect(() => {
    el.current!.focus({ preventScroll: true });
    el.current!.setSelectionRange(write.from, write.to);
    const away = (e: PointerEvent) => {
      // Панель свойств меняет стиль выделенного куска, поэтому щелчок в ней набор не заканчивает.
      if ((e.target as Element).closest?.('[data-panel="program"] svg, [data-side], input[type="color"]')) return;
      save();
      if (s.state.writing?.id === id) s.write(null);
    };
    addEventListener('pointerdown', away, true);
    return () => { removeEventListener('pointerdown', away, true); clearTimeout(timer.current); };
  }, [id]);

  const near = (p: P): number => {
    const q = back(p);
    const line = Math.max(0, layout.lines.findLastIndex((l) => q.y >= l.top));
    return nearest(line, q.x);
  };
  const nearest = (line: number, x: number) => {
    const l = layout.lines[line]!;
    let best = l.from;
    for (let i = l.from; i <= l.to; i++) { const c = layout.carets[i]!; if (c.line === line && Math.abs(c.x - x) < Math.abs(layout.carets[best]!.x - x)) best = i; }
    return best;
  };
  const select = (a: number, b: number) => { el.current!.setSelectionRange(Math.min(a, b), Math.max(a, b), a > b ? 'backward' : 'forward'); sync(); };
  const box = (x0: number, x1: number, y: number, h: number) => [spot(x0, y), spot(x1, y), spot(x1, y + h), spot(x0, y + h)].map((p) => `${p.x},${p.y}`).join(' ');
  const [from, to] = [Math.min(write.from, layout.carets.length - 1), Math.min(write.to, layout.carets.length - 1)];
  const caret = layout.carets[to]!;
  const lane = layout.lines[caret.line];
  const edge = Math.max(30 * px, 0);
  return (
    <>
      <polygon
        points={box(layout.left - edge, layout.left + layout.width + edge, layout.top - edge, layout.height + 2 * edge)} className="cursor-text fill-transparent"
        onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); el.current!.focus({ preventScroll: true }); const i = near(point(e)); anchor.current = e.shiftKey ? el.current!.selectionStart : i; select(anchor.current, i); }}
        onPointerMove={(e) => { if (anchor.current !== null) { e.stopPropagation(); select(anchor.current, near(point(e))); } }}
        onPointerUp={(e) => { e.stopPropagation(); anchor.current = null; }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          const v = el.current!.value;
          const i = near(point(e as unknown as React.PointerEvent));
          const [a, b] = [/\S*$/u.exec(v.slice(0, i))![0].length, /^\S*/u.exec(v.slice(i))![0].length];
          select(i - a, i + b);
        }}
      />
      {layout.lines.map((l, n) => {
        const [a, b] = [Math.max(from, l.from), Math.min(to, l.to)];
        if (from === to || a > b || (a === b && l.to > l.from)) return null;
        const x1 = layout.carets[b]!.line === n ? layout.carets[b]!.x : l.x + l.width;
        return <polygon key={n} points={box(layout.carets[a]!.x, Math.max(x1, layout.carets[a]!.x + 4 * px), l.top, l.height)} className="pointer-events-none fill-accent/35" />;
      })}
      {from === to && lane && (() => { const [a, b] = [spot(caret.x, lane.top + lane.height * 0.08), spot(caret.x, lane.top + lane.height * 0.92)]; return <path key={`${to}/${layout.carets.length}`} d={`M${a.x} ${a.y}L${b.x} ${b.y}`} className="pointer-events-none animate-pulse stroke-accent stroke-2" vectorEffect="non-scaling-stroke" />; })()}
      <foreignObject x={0} y={0} width={1} height={1} className="overflow-hidden opacity-0">
        <textarea
          ref={el} aria-label={item.text!.content} defaultValue={item.text!.content} maxLength={20_000} spellCheck={false} data-writing
          onChange={(e) => { s.tweak(editText, { ids: [id], content: e.target.value }); sync(); clearTimeout(timer.current); timer.current = setTimeout(save, 900); }}
          onSelect={sync}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') { e.preventDefault(); save(); s.write(null); return; }
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            // Строки на экране переносит раскладка, а не поле, поэтому вверх и вниз ходим по ней.
            e.preventDefault();
            const now = layout.carets[e.currentTarget.selectionDirection === 'backward' ? from : to]!;
            const line = now.line + (e.key === 'ArrowUp' ? -1 : 1);
            const i = line < 0 ? 0 : line >= layout.lines.length ? layout.carets.length - 1 : nearest(line, now.x);
            if (e.shiftKey) select(e.currentTarget.selectionDirection === 'backward' ? to : from, i);
            else select(i, i);
          }}
        />
      </foreignObject>
    </>
  );
}

/** Точки контура: тянутся сами и за ручки. Alt и щелчок делает угол или плавный изгиб, двойной щелчок убирает точку. */
export function Knots({ item, spot, back, point, px }: Space & { item: Item }) {
  const s = useEditor();
  const unit = s.sequence.height / 100;
  const put = (nodes: PathNode[], done: boolean) => { const args = { ids: [item.id], patch: { nodes } }; if (done) s.settle(editShape, args); else s.tweak(editShape, args); };
  return <Outline nodes={item.shape!.nodes ?? []} least={2} put={put} at={(p) => spot(p.x * unit, p.y * unit)} from={(p) => { const q = back(p); return { x: q.x / unit, y: q.y / unit }; }} point={point} px={px} />;
}

/** Точки и ручки контура. Alt и щелчок: угол или дуга. Двойной щелчок: убрать точку. at: из координат контура в кадр, from: обратно. */
export function Outline({ nodes, least, put, at: spot, from, point, px }: { nodes: PathNode[]; least: number; put: (nodes: PathNode[], done: boolean) => void; at: (p: P) => P; from: (p: P) => P; point: (e: React.PointerEvent) => P; px: number }) {
  const drag = useRef<{ i: number; part: 'node' | 'in' | 'out'; start: PathNode[]; last: PathNode[] | null } | null>(null);
  const start = (i: number, part: 'node' | 'in' | 'out') => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (e.altKey && part === 'node') {
      const [a, b] = [nodes[i - 1] ?? nodes.at(-1)!, nodes[i + 1] ?? nodes[0]!];
      const n = nodes[i]!;
      const bend = { x: (b.x - a.x) / 6, y: (b.y - a.y) / 6 };
      return put(nodes.map((q, k) => (k !== i ? q : n.in || n.out ? { x: n.x, y: n.y } : { x: n.x, y: n.y, in: { x: -bend.x, y: -bend.y }, out: bend })), true);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { i, part, start: nodes, last: null };
  };
  const on = (i: number, part: 'node' | 'in' | 'out') => ({
    onPointerDown: start(i, part),
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      e.stopPropagation();
      const at = from(point(e));
      d.last = d.start.map((n, k) => {
        if (k !== d.i) return n;
        if (d.part === 'node') return { ...n, ...at };
        const h = { x: at.x - n.x, y: at.y - n.y };
        const other = d.part === 'in' ? 'out' : 'in';
        // Вторая ручка держит ту же линию, с Shift живёт сама.
        const length = n[other] ? Math.hypot(n[other].x, n[other].y) / (Math.hypot(h.x, h.y) || 1) : 0;
        return { ...n, [d.part]: h, ...(n[other] && !e.shiftKey ? { [other]: { x: -h.x * length, y: -h.y * length } } : {}) };
      });
      put(d.last, false);
    },
    onPointerUp: (e: React.PointerEvent) => { const d = drag.current; drag.current = null; if (!d) return; e.stopPropagation(); if (d.last) put(d.last, true); },
  });
  return (
    <>
      {nodes.map((n, i) => {
        const p = spot(n);
        return (
          <g key={i}>
            {(['in', 'out'] as const).map((k) => { const h = n[k]; if (!h) return null; const q = spot({ x: n.x + h.x, y: n.y + h.y }); return <g key={k}><path d={`M${p.x} ${p.y}L${q.x} ${q.y}`} className="stroke-text/70" vectorEffect="non-scaling-stroke" /><circle cx={q.x} cy={q.y} r={4 * px} className="cursor-pointer fill-accent" {...on(i, k)} /></g>; })}
            <rect data-knot={i} x={p.x - 4.5 * px} y={p.y - 4.5 * px} width={9 * px} height={9 * px} className="cursor-pointer fill-text stroke-black" vectorEffect="non-scaling-stroke" {...on(i, 'node')} onDoubleClick={(e) => { e.stopPropagation(); if (nodes.length > least) put(nodes.filter((_, k) => k !== i), true); }} />
          </g>
        );
      })}
    </>
  );
}

/** Новая точка на контуре рядом с местом щелчка. Форма контура от этого не меняется. */
export function insertKnot(nodes: PathNode[], p: P, aspect: number): PathNode[] {
  const lerp = (a: P, b: P, t: number): P => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  let best = { d: Infinity, i: 0, t: 0.5 };
  const curve = (i: number) => { const [a, b] = [nodes[i]!, nodes[(i + 1) % nodes.length]!]; return [a, { x: a.x + (a.out?.x ?? 0), y: a.y + (a.out?.y ?? 0) }, { x: b.x + (b.in?.x ?? 0), y: b.y + (b.in?.y ?? 0) }, b] as [P, P, P, P]; };
  const split = ([a, b, c, d]: [P, P, P, P], t: number) => { const [ab, bc, cd] = [lerp(a, b, t), lerp(b, c, t), lerp(c, d, t)]; const [l, r] = [lerp(ab, bc, t), lerp(bc, cd, t)]; return { ab, l, m: lerp(l, r, t), r, cd }; };
  nodes.forEach((_, i) => { for (let k = 1; k < 40; k++) { const { m } = split(curve(i), k / 40); const d = Math.hypot((m.x - p.x) * aspect, m.y - p.y); if (d < best.d) best = { d, i, t: k / 40 }; } });
  const [a, b] = [nodes[best.i]!, nodes[(best.i + 1) % nodes.length]!];
  const { ab, l, m, r, cd } = split(curve(best.i), best.t);
  const by = (o: P, q: P) => ({ x: q.x - o.x, y: q.y - o.y });
  const bent = !!(a.out || b.in);
  const next = nodes.map((n) => (!bent ? n : n === a ? { ...n, out: by(a, ab) } : n === b ? { ...n, in: by(b, cd) } : n));
  return [...next.slice(0, best.i + 1), bent ? { ...m, in: by(m, l), out: by(m, r) } : m, ...next.slice(best.i + 1)];
}
