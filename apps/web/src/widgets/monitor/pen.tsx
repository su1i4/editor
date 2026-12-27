'use client';

import { defaultGraphic, defaultShape, invert, solid, through, type PathNode } from '@editor/schema';
import { addMask } from '@editor/timeline';
import { useEffect, useRef, useState } from 'react';
import { placeOf, steadyNow, toClip as inClip, useEditor, useEditorState, useSequence } from '@/features/editor';

type P = { x: number; y: number };

/** Перо (TX-04, а для маски MK-02): щелчок ставит угол, протягивание изгибает. Щелчок по первой точке замыкает, Enter заканчивает. */
export function Pen({ readOnly }: { readOnly: boolean }) {
  const on = useEditorState((x) => x.pen);
  return on && !readOnly ? <Sheet /> : null;
}

function Sheet() {
  const s = useEditor();
  const { sequence } = useSequence();
  const svg = useRef<SVGSVGElement>(null);
  const [drawn, setNodes] = useState<PathNode[]>([]);
  const [cursor, setCursor] = useState<P | null>(null);
  const nodes = drawn;
  const bending = useRef(false);
  const { width: W, height: H } = sequence;
  const px = 1 / (svg.current?.getScreenCTM()?.a || 1);
  const point = (e: React.PointerEvent): P => { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse()); return { x: p.x, y: p.y }; };

  const finish = (closed: boolean) => {
    const target = s.state.pen;
    s.ui.setState({ pen: false });
    // Двойной щелчок успевает поставить лишнюю точку на том же месте.
    const nodes = drawn.filter((n, i) => !i || Math.hypot(n.x - drawn[i - 1]!.x, n.y - drawn[i - 1]!.y) > 3 * px);
    if (nodes.length < 2) return;
    if (typeof target === 'object') {
      // Маска живёт в долях клипа и всегда замкнута.
      const item = s.sequence.items[target.itemId];
      if (!item || nodes.length < 3) return s.inform('penShort');
      const { place } = placeOf(s, item, Math.min(item.duration - s.step, Math.max(0, s.frame - item.start)));
      const calm = steadyNow(s, item, Math.min(item.duration - s.step, Math.max(0, s.frame - item.start)));
      const toClip = (c: typeof place, p: P): P => { const q = inClip(c, p); return calm ? through(invert(calm), q.x, q.y) : q; };
      const side = (n: PathNode, h: P | undefined) => { if (!h) return undefined; const [a, b] = [toClip(place, n), toClip(place, { x: n.x + h.x, y: n.y + h.y })]; return { x: b.x - a.x, y: b.y - a.y }; };
      const own = nodes.map((n) => { const [a, b] = [side(n, n.in), side(n, n.out)]; return { ...toClip(place, n), ...(a ? { in: a } : {}), ...(b ? { out: b } : {}) }; });
      if (s.run(addMask, { itemId: item.id, effectId: target.effectId, kind: 'path', nodes: own })) s.ui.setState({ mask: s.sequence.items[item.id]!.masks.at(-1)!.id });
      return;
    }
    const xs = nodes.map((n) => n.x);
    const ys = nodes.map((n) => n.y);
    const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const k = 100 / H;
    const size = (p: P) => ({ x: p.x * k, y: p.y * k });
    const own = nodes.map((n) => ({ x: (n.x - cx) * k, y: (n.y - cy) * k, ...(n.in ? { in: size(n.in) } : {}), ...(n.out ? { out: size(n.out) } : {}) }));
    const base = defaultShape('path');
    s.addGraphic({ shape: { ...base, nodes: own, closed, ...(closed ? { fill: solid('#f0a83c'), line: null } : {}) }, graphic: defaultGraphic(), x: cx / W, y: cy / H });
  };
  const latest = useRef(finish);
  latest.current = finish;
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter' && e.key !== 'Backspace') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Enter') latest.current(false);
      else if (e.key === 'Escape') s.ui.setState({ pen: false });
      else setNodes((n) => n.slice(0, -1));
    };
    addEventListener('keydown', down, true);
    return () => removeEventListener('keydown', down, true);
  }, [s]);

  const seg = (a: PathNode, b: PathNode) => `C${a.x + (a.out?.x ?? 0)} ${a.y + (a.out?.y ?? 0)} ${b.x + (b.in?.x ?? 0)} ${b.y + (b.in?.y ?? 0)} ${b.x} ${b.y}`;
  const all = cursor && nodes.length && !bending.current ? [...nodes, cursor] : nodes;
  return (
    <svg
      ref={svg} viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 size-full cursor-crosshair touch-none"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const p = point(e);
        const [first] = nodes;
        if (first && nodes.length > 2 && Math.hypot(first.x - p.x, first.y - p.y) < 10 * px) return finish(true);
        e.currentTarget.setPointerCapture(e.pointerId);
        bending.current = true;
        setNodes([...nodes, p]);
      }}
      onPointerMove={(e) => {
        const p = point(e);
        setCursor(p);
        if (!bending.current) return;
        setNodes((list) => { const n = list.at(-1)!; const h = { x: p.x - n.x, y: p.y - n.y }; return Math.hypot(h.x, h.y) < 4 * px ? list : [...list.slice(0, -1), { x: n.x, y: n.y, out: h, in: { x: -h.x, y: -h.y } }]; });
      }}
      onPointerUp={() => { bending.current = false; }}
      onDoubleClick={() => finish(false)}
    >
      {all.length > 1 && <path d={`M${all[0]!.x} ${all[0]!.y}${all.slice(1).map((n, i) => seg(all[i]!, n)).join('')}`} className="fill-none stroke-accent stroke-2" vectorEffect="non-scaling-stroke" />}
      {nodes.map((n, i) => (
        <g key={i}>
          {n.out && <path d={`M${n.x - n.out.x} ${n.y - n.out.y}L${n.x + n.out.x} ${n.y + n.out.y}`} className="stroke-text/70" vectorEffect="non-scaling-stroke" />}
          <rect x={n.x - 4 * px} y={n.y - 4 * px} width={8 * px} height={8 * px} className={i === 0 ? 'fill-accent stroke-black' : 'fill-text stroke-black'} vectorEffect="non-scaling-stroke" />
        </g>
      ))}
    </svg>
  );
}
