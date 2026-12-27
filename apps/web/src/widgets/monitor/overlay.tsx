'use client';

import { invert, through, valueAt, type Item, type Mask, type PathNode, type Tick } from '@editor/schema';
import { artBox, artSize, flatten, geometry, maskPlane, type Layout } from '@editor/engine';
import { correctMask, editText, setMany } from '@editor/timeline';
import { useEffect, useRef, useState } from 'react';
import { steadyNow, useEditor, useEditorState, useSequence } from '@/features/editor';
import { Spots } from './spots';
import { insertKnot, Knots, Outline, Writing } from './writing';

type P = { x: number; y: number };
type Patch = { path: string[]; value: unknown }[];

/** Рамка выбранного клипа и маски прямо на картинке: двигать, тянуть за углы, поворачивать. */
export function Overlay({ readOnly }: { readOnly: boolean }) {
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const selection = useEditorState((x) => x.selection);
  const maskId = useEditorState((x) => x.mask);
  const side = useEditorState((x) => x.side);
  const writing = useEditorState((x) => x.writing);
  const vision = useEditorState((x) => x.vision);
  const pointing = useEditorState((x) => x.tracker);
  useEditorState((x) => x.fonts);
  const playing = useEditorState((x) => x.playing.program);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ from: P; make: (p: P, e: React.PointerEvent) => Patch; last: Patch | null; tick: Tick } | null>(null);
  /** undefined: не тянут, null: взялись и ещё не двинули. */
  const width = useRef<number | null | undefined>(undefined);
  const [tick, setTick] = useState<Tick>(0);
  useEffect(() => {
    let raf = 0;
    const loop = () => { raf = requestAnimationFrame(loop); setTick(s.frame); };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [s]);

  const item = selection.size === 1 || side === 'props' ? [...selection].map((i) => sequence.items[i]).find((i) => i && sequence.tracks[i.trackId]?.kind === 'video') : undefined;
  if (!item || playing || readOnly || item.kind === 'adjustment' && !maskId || tick < item.start || tick >= item.start + item.duration || sequence.tracks[item.trackId]?.locked) return null;
  const t = tick - item.start;
  const { width: W, height: H } = sequence;
  const art = item.text || item.shape ? artBox(item, s.book, sequence) : null;
  if ((item.text || item.shape) && !art) return null;
  const size = art ? artSize(art.box, sequence) : null;
  const g = place(item, t, sequence, size ?? s.assetOf(doc.mediaRefs[item.mediaRefId ?? ''])?.meta?.video);
  const c = g.place;
  const at = (x: number, y: number): P => ({ x: c.x + c.ax * x + c.bx * y, y: c.y + c.ay * x + c.by * y });
  const inverse = (p: P): P => {
    const det = c.ax * c.by - c.bx * c.ay || 1e-9;
    const [x, y] = [p.x - c.x, p.y - c.y];
    return { x: (c.by * x - c.bx * y) / det, y: (-c.ay * x + c.ax * y) / det };
  };
  const mask = item.masks.find((m) => m.id === maskId);

  const point = (e: React.PointerEvent): P => {
    const m = svg.current!.getScreenCTM()!.inverse();
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return { x: p.x, y: p.y };
  };
  const begin = (make: (p: P, e: React.PointerEvent) => Patch) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    svg.current!.setPointerCapture(e.pointerId);
    drag.current = { from: point(e), make, last: null, tick };
  };
  /** Маска, которая едет за объектом: правка действует с этого кадра, и дальше её можно пересчитать. */
  const put = (values: Patch, at: Tick, done: boolean) => {
    if (mask?.track) {
      const args = { itemId: item.id, maskId: mask.id, values: Object.fromEntries(values.map((q) => [q.path[3]!, q.value])), at };
      if (!done) s.tweak(correctMask, args);
      else if (s.settle(correctMask, args)) s.ui.setState({ retrack: mask.id });
      return;
    }
    const args = { ids: [item.id], values, at };
    if (done) s.settle(setMany, args);
    else s.tweak(setMany, args);
  };
  // Маски и точки живут на исходном кадре, а стабилизация его двигает.
  const steady = steadyNow(s, item, t);
  const calm = steady && invert(steady);
  const shake = (x: number, y: number): P => { const q = steady ? through(steady, x, y) : { x, y }; return at(q.x, q.y); };
  const still = (p: P): P => { const q = inverse(p); return calm ? through(calm, q.x, q.y) : q; };
  const plane = mask ? ((vision?.maskId === mask.id && vision.live?.plane) || maskPlane(mask, t)) : null;
  const undo = plane && invert(plane);
  /** Координаты самой маски, до того как она уехала. */
  const own = (x: number, y: number): P => { const q = plane ? through(plane, x, y) : { x, y }; return shake(q.x, q.y); };
  const into = (p: P): P => { const q = still(p); return undo ? through(undo, q.x, q.y) : q; };
  const px = 1 / (svg.current?.getScreenCTM()?.a || 1);
  const v = (a: { value: number }) => valueAt(a, t);
  const m = item.motion;
  const [px0, py0, sx, sy, r0] = [v(m.x), v(m.y), v(m.scaleX), v(m.scaleY), v(m.rotation)];
  const anchor = at(v(m.anchorX), v(m.anchorY));
  /** Точки титра от его середины, в точках кадра. */
  const spot = (x: number, y: number): P => at(0.5 + x / g.width, 0.5 + y / g.height);
  const b = art?.box;
  const pad = b && item.text ? sequence.height * 0.01 : 0;
  /** Рамка: у клипа весь клип, у титра только сам текст или фигура. */
  const edge = (x: number, y: number): P => (b ? spot(b.x - pad + x * (b.width + 2 * pad), b.y - pad + y * (b.height + 2 * pad)) : at(x, y));
  const corners = [edge(0, 0), edge(1, 0), edge(1, 1), edge(0, 1)];
  const write = writing?.id === item.id && item.text && art?.layout ? { ...writing, layout: art.layout as Layout } : null;
  const back = (p: P): P => { const q = inverse(p); return { x: (q.x - 0.5) * g.width, y: (q.y - 0.5) * g.height }; };
  const angle = (p: P) => (Math.atan2(p.y - anchor.y, p.x - anchor.x) * 180) / Math.PI;
  const handle = (p: P, key: string, cursor: string, make: (q: P, e: React.PointerEvent) => Patch) => (
    <circle key={key} cx={p.x} cy={p.y} r={5 * px} className="fill-text stroke-black" style={{ cursor }} vectorEffect="non-scaling-stroke" onPointerDown={begin(make)} />
  );
  const move = (q: P, e: React.PointerEvent): Patch => {
    const d = drag.current!.from;
    let [dx, dy] = [q.x - d.x, q.y - d.y];
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    let [x, y] = [px0 * W + dx, py0 * H + dy];
    // Прилипание к центру кадра.
    if (!e.altKey) { if (Math.abs(x - W / 2) < 6 * px) x = W / 2; if (Math.abs(y - H / 2) < 6 * px) y = H / 2; }
    return [{ path: ['motion', 'x'], value: x / W }, { path: ['motion', 'y'], value: y / H }];
  };
  const scale = (q: P, e: React.PointerEvent): Patch => {
    const d = drag.current!.from;
    if (e.shiftKey) {
      const [a, b] = [local(d, anchor, r0), local(q, anchor, r0)];
      return [{ path: ['motion', 'scaleX'], value: Math.max(0.01, sx * (Math.abs(a.x) < 1 ? 1 : b.x / a.x)) }, { path: ['motion', 'scaleY'], value: Math.max(0.01, sy * (Math.abs(a.y) < 1 ? 1 : b.y / a.y)) }];
    }
    const k = Math.hypot(q.x - anchor.x, q.y - anchor.y) / Math.max(1, Math.hypot(d.x - anchor.x, d.y - anchor.y));
    return [{ path: ['motion', 'scaleX'], value: Math.max(0.01, sx * k) }, { path: ['motion', 'scaleY'], value: Math.max(0.01, sy * k) }];
  };
  const rotate = (q: P, e: React.PointerEvent): Patch => {
    let by = angle(q) - angle(drag.current!.from);
    if (by > 180) by -= 360;
    if (by < -180) by += 360;
    const a = r0 + by;
    return [{ path: ['motion', 'rotation'], value: e.shiftKey ? Math.round(a / 15) * 15 : a }];
  };
  const top = edge(0.5, 0);
  const up = { x: top.x + (c.bx ? -c.bx / Math.hypot(c.bx, c.by) : 0) * 24 * px, y: top.y - (c.by / (Math.hypot(c.bx, c.by) || 1)) * 24 * px };

  /** Край текста двигает ширину блока: дальше строки переносятся сами. */
  const wide = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    svg.current!.setPointerCapture(e.pointerId);
    width.current = null;
  };
  const wider = (e: React.PointerEvent, done: boolean) => {
    if (width.current === undefined) return false;
    const value = Math.min(1000, Math.max(1, (Math.abs(back(point(e)).x) - pad) * 2 / (sequence.height / 100)));
    if (done) { if (width.current !== null) s.settle(editText, { ids: [item.id], block: { width: width.current } }); width.current = undefined; }
    else s.tweak(editText, { ids: [item.id], block: { width: (width.current = value) } });
    return true;
  };
  return (
    <svg
      ref={svg} viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 size-full touch-none overflow-hidden"
      onPointerMove={(e) => { if (wider(e, false)) return; const d = drag.current; if (d) { d.last = d.make(point(e), e); put(d.last, d.tick, false); } }}
      onPointerUp={(e) => { if (wider(e, true)) return; const d = drag.current; drag.current = null; if (d?.last) put(d.last, d.tick, true); }}
      onPointerCancel={() => { drag.current = null; width.current = undefined; s.settle(null); }}
    >
      {pointing?.itemId === item.id ? <Spots item={item} t={t} at={shake} inverse={still} point={point} px={px} /> : mask?.kind === 'path' ? <PathMask mask={mask} t={t} at={own} inverse={into} aspect={g.width / g.height} px={px} point={point} begin={begin} from={() => drag.current!.from} put={(value, done) => put([{ path: ['masks', mask.id, 'params', 'path'], value }], tick, done)} /> : mask ? <MaskShape mask={mask} t={t} at={own} inverse={into} aspect={g.width / g.height} px={px} begin={begin} handle={handle} from={() => drag.current!.from} /> : (
        <>
          <polygon points={corners.map((p) => `${p.x},${p.y}`).join(' ')} className={`fill-transparent stroke-accent ${write ? 'cursor-text' : 'cursor-move'}`} vectorEffect="non-scaling-stroke" onPointerDown={write ? undefined : begin(move)} onDoubleClick={() => item.text && s.write({ id: item.id, from: 0, to: item.text.content.length })} />
          {!write && <><path d={`M${top.x} ${top.y}L${up.x} ${up.y}`} className="stroke-accent" vectorEffect="non-scaling-stroke" />
          <path d={`M${anchor.x - 6 * px} ${anchor.y}h${12 * px}M${anchor.x} ${anchor.y - 6 * px}v${12 * px}`} className="pointer-events-none stroke-accent" vectorEffect="non-scaling-stroke" />
          {item.shape?.kind === 'path' && <Knots item={item} spot={spot} back={back} point={point} px={px} />}
          {item.text && [0, 1].map((x) => { const p = edge(x, 0.5); return <rect key={x} x={p.x - 3 * px} y={p.y - 8 * px} width={6 * px} height={16 * px} rx={2 * px} className="cursor-ew-resize fill-text stroke-black" vectorEffect="non-scaling-stroke" onPointerDown={wide} />; })}
          {corners.map((p, i) => handle(p, `c${i}`, i % 2 ? 'nesw-resize' : 'nwse-resize', scale))}
          {handle(up, 'r', 'grab', rotate)}</>}
        </>
      )}
      {write && <Writing item={item} write={write} spot={spot} back={back} point={point} px={px} />}
    </svg>
  );
}

const local = (p: P, o: P, deg: number): P => {
  const a = (-deg * Math.PI) / 180;
  const [x, y] = [p.x - o.x, p.y - o.y];
  return { x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) };
};

function place(item: Item, t: Tick, seq: { width: number; height: number }, video: { width: number; height: number } | undefined) {
  if (item.kind === 'adjustment') return { width: seq.width, height: seq.height, place: { ax: seq.width, ay: 0, bx: 0, by: seq.height, x: 0, y: 0 } };
  const look = { kind: 'media' as const, motion: item.motion, opacity: item.opacity, blend: item.blend, effects: [], masks: [] };
  if (item.text || item.shape) return geometry({ look: { ...look, motion: { ...item.motion, fit: 'fit' } } } as unknown as Parameters<typeof geometry>[0], t, seq, video!.width, video!.height, video!);
  return geometry({ look } as unknown as Parameters<typeof geometry>[0], t, seq, video?.width ?? seq.width, video?.height ?? seq.height);
}

/** Контур маски в координатах клипа, нарисованный в кадре. */
function MaskShape({ mask, t, at, inverse, aspect, px, begin, handle, from }: {
  mask: Mask; t: Tick; at: (x: number, y: number) => P; inverse: (p: P) => P; aspect: number; px: number; from: () => P;
  begin: (make: (p: P, e: React.PointerEvent) => Patch) => (e: React.PointerEvent) => void; handle: (p: P, key: string, cursor: string, make: (q: P, e: React.PointerEvent) => Patch) => React.ReactNode;
}) {
  const n = (k: string) => { const a = mask.params[k]; return a ? (valueAt(a, t) as number) : 0; };
  const [x, y, w, h, deg] = [n('x'), n('y'), n('width'), n('height'), n('rotation')];
  const a = (deg * Math.PI) / 180;
  /** Из осей маски в кадр. Поворот считаем в настоящих пропорциях клипа. */
  const spot = (u: number, v: number): P => {
    const [dx, dy] = [u * w * aspect, v * h];
    return at(x + (dx * Math.cos(a) - dy * Math.sin(a)) / aspect, y + dx * Math.sin(a) + dy * Math.cos(a));
  };
  const set = (k: string, value: number) => ({ path: ['masks', mask.id, 'params', k], value });
  const own = (p: P): P => {
    const q = inverse(p);
    const [dx, dy] = [(q.x - x) * aspect, q.y - y];
    return { x: (dx * Math.cos(a) + dy * Math.sin(a)) / aspect, y: -dx * Math.sin(a) + dy * Math.cos(a) };
  };
  const move = (p: P): Patch => { const [q, o] = [inverse(p), inverse(from())]; return [set('x', x + q.x - o.x), set('y', y + q.y - o.y)]; };
  const turn = (p: P, e: React.PointerEvent): Patch => {
    const ang = (z: P) => { const q = inverse(z); return (Math.atan2(q.y - y, (q.x - x) * aspect) * 180) / Math.PI; };
    const v = deg + ang(p) - ang(from());
    return [set('rotation', e.shiftKey ? Math.round(v / 15) * 15 : v)];
  };
  const line = 'cursor-move fill-transparent stroke-accent';
  if (mask.kind === 'linear') {
    const far = (u: number) => at(x + (u * Math.cos(a)) / aspect, y + u * Math.sin(a));
    const [p, q] = [far(-3), far(3)];
    return <><path d={`M${p.x} ${p.y}L${q.x} ${q.y}`} className={line} strokeWidth={2} vectorEffect="non-scaling-stroke" onPointerDown={begin(move)} />{handle(at(x, y), 'm', 'move', move)}{handle(far(0.2), 't', 'grab', turn)}</>;
  }
  const shape = mask.kind === 'ellipse' ? Array.from({ length: 64 }, (_, i) => spot(Math.cos((i / 32) * Math.PI) / 2, Math.sin((i / 32) * Math.PI) / 2)) : [spot(-0.5, -0.5), spot(0.5, -0.5), spot(0.5, 0.5), spot(-0.5, 0.5)];
  const top = spot(0, -0.5);
  const mid = spot(0, 0);
  const len = Math.hypot(top.x - mid.x, top.y - mid.y) || 1;
  const up = { x: top.x + ((top.x - mid.x) / len) * 22 * px, y: top.y + ((top.y - mid.y) / len) * 22 * px };
  return (
    <>
      <polygon points={shape.map((p) => `${p.x},${p.y}`).join(' ')} className={line} vectorEffect="non-scaling-stroke" onPointerDown={begin(move)} />
      <path d={`M${top.x} ${top.y}L${up.x} ${up.y}`} className="stroke-accent" vectorEffect="non-scaling-stroke" />
      {([[0.5, 0], [-0.5, 0]] as const).map(([u, v]) => handle(spot(u, v), `x${u}`, 'ew-resize', (p) => [set('width', Math.max(0.01, Math.abs(own(p).x) * 2))]))}
      {([[0, 0.5], [0, -0.5]] as const).map(([u, v]) => handle(spot(u, v), `y${v}`, 'ns-resize', (p) => [set('height', Math.max(0.01, Math.abs(own(p).y) * 2))]))}
      {handle(up, 'r', 'grab', turn)}
    </>
  );
}

/** Маска пером: тянется целиком за линию и по точкам. Двойной щелчок по линии ставит новую точку (MK-02). */
function PathMask({ mask, t, at, inverse, aspect, px, point, begin, from, put }: {
  mask: Mask; t: Tick; at: (x: number, y: number) => P; inverse: (p: P) => P; aspect: number; px: number; point: (e: React.PointerEvent) => P; from: () => P;
  begin: (make: (p: P, e: React.PointerEvent) => Patch) => (e: React.PointerEvent) => void; put: (nodes: PathNode[], done: boolean) => void;
}) {
  const nodes = valueAt(mask.params.path!, t) as PathNode[];
  const spot = (p: P) => at(p.x, p.y);
  const line = flatten(nodes).map(spot).map((p) => `${p.x},${p.y}`).join(' ');
  const move = (p: P): Patch => { const [q, o] = [inverse(p), inverse(from())]; return [{ path: ['masks', mask.id, 'params', 'path'], value: nodes.map((n) => ({ ...n, x: n.x + q.x - o.x, y: n.y + q.y - o.y })) }]; };
  return (
    <>
      <polygon data-mask="path" points={line} className="cursor-move fill-transparent stroke-accent" vectorEffect="non-scaling-stroke" onPointerDown={begin(move)} onDoubleClick={(e) => put(insertKnot(nodes, inverse(point(e as unknown as React.PointerEvent)), aspect), true)} />
      <Outline nodes={nodes} least={3} put={put} at={spot} from={inverse} point={point} px={px} />
    </>
  );
}
