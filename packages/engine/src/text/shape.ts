import type { Shape } from '@editor/schema';

const n = (v: number) => Math.round(v * 1000) / 1000;
type Point = { x: number; y: number };
type Knot = Point & { in?: Point | undefined; out?: Point | undefined };

/** Контур фигуры от её середины, строкой SVG: одна и та же строка идёт в рендер, в рамку на экране и в таймлайн. */
export function shapePath(s: Shape, unit: number): { d: string; /** Наконечники стрелки. */ heads: string; closed: boolean; box: { x: number; y: number; width: number; height: number } } {
  const [w, h] = [s.width * unit, s.height * unit];
  let box = { x: -w / 2, y: -h / 2, width: w, height: h };
  const poly = (points: Point[]) => `M${points.map((p) => `${n(p.x)} ${n(p.y)}`).join('L')}Z`;
  const round = (count: number, radius: (i: number) => number) => Array.from({ length: count }, (_, i) => {
    const a = (i / count) * Math.PI * 2 - Math.PI / 2;
    return { x: (Math.cos(a) * radius(i) * w) / 2, y: (Math.sin(a) * radius(i) * h) / 2 };
  });
  switch (s.kind) {
    case 'rectangle': {
      const r = Math.min((s.radius ?? 0) * unit, w / 2, h / 2);
      const [x, y] = [w / 2, h / 2];
      const d = r <= 0 ? poly([{ x: -x, y: -y }, { x, y: -y }, { x, y }, { x: -x, y }])
        : `M${n(r - x)} ${n(-y)}H${n(x - r)}A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(r - y)}V${n(y - r)}A${n(r)} ${n(r)} 0 0 1 ${n(x - r)} ${n(y)}H${n(r - x)}A${n(r)} ${n(r)} 0 0 1 ${n(-x)} ${n(y - r)}V${n(r - y)}A${n(r)} ${n(r)} 0 0 1 ${n(r - x)} ${n(-y)}Z`;
      return { d, heads: '', closed: true, box };
    }
    case 'ellipse':
      return { d: `M${n(-w / 2)} 0A${n(w / 2)} ${n(h / 2)} 0 0 1 ${n(w / 2)} 0A${n(w / 2)} ${n(h / 2)} 0 0 1 ${n(-w / 2)} 0Z`, heads: '', closed: true, box };
    case 'polygon':
      return { d: poly(round(s.sides ?? 6, () => 1)), heads: '', closed: true, box };
    case 'star': {
      const k = s.sides ?? 5;
      return { d: poly(round(k * 2, (i) => (i % 2 ? (s.inner ?? 0.5) : 1))), heads: '', closed: true, box };
    }
    default: {
      const nodes: Knot[] = s.kind === 'path' && s.nodes?.length ? s.nodes.map((p) => ({ x: p.x * unit, y: p.y * unit, in: p.in && { x: p.in.x * unit, y: p.in.y * unit }, out: p.out && { x: p.out.x * unit, y: p.out.y * unit } })) : [{ x: -w / 2, y: -h / 2 }, { x: w / 2, y: h / 2 }];
      const closed = s.kind === 'path' && !!s.closed && nodes.length > 2;
      const all = nodes.flatMap((p) => [p, ...(p.in ? [{ x: p.x + p.in.x, y: p.y + p.in.y }] : []), ...(p.out ? [{ x: p.x + p.out.x, y: p.y + p.out.y }] : [])]);
      const [x0, x1, y0, y1] = [Math.min(...all.map((p) => p.x)), Math.max(...all.map((p) => p.x)), Math.min(...all.map((p) => p.y)), Math.max(...all.map((p) => p.y))];
      if (s.kind === 'path') box = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      const heads: string[] = [];
      const size = (s.line?.width ?? 1) * unit * (s.head?.size ?? 4);
      // Наконечник смотрит туда, куда уходит линия, а сама линия кончается у его основания.
      const cap = (tip: Knot, next: Knot, handle: Point | undefined): Knot => {
        const from = handle ? { x: tip.x + handle.x, y: tip.y + handle.y } : next;
        const a = Math.atan2(tip.y - from.y, tip.x - from.x);
        const at = (along: number, side: number) => ({ x: tip.x + Math.cos(a) * along - Math.sin(a) * side, y: tip.y + Math.sin(a) * along + Math.cos(a) * side });
        heads.push(poly([at(0, 0), at(-size, size * 0.5), at(-size, -size * 0.5)]));
        const cut = at(-size * 0.8, 0);
        return { ...tip, ...cut };
      };
      const line = [...nodes];
      if (!closed && s.kind === 'arrow' && s.head) {
        if (s.head.end) line[line.length - 1] = cap(nodes.at(-1)!, nodes.at(-2)!, nodes.at(-1)!.in);
        if (s.head.start) line[0] = cap(nodes[0]!, nodes[1]!, nodes[0]!.out);
      }
      const seg = (a: Knot, b: Knot) => a.out || b.in
        ? `C${n(a.x + (a.out?.x ?? 0))} ${n(a.y + (a.out?.y ?? 0))} ${n(b.x + (b.in?.x ?? 0))} ${n(b.y + (b.in?.y ?? 0))} ${n(b.x)} ${n(b.y)}` : `L${n(b.x)} ${n(b.y)}`;
      const d = `M${n(line[0]!.x)} ${n(line[0]!.y)}${line.slice(1).map((p, i) => seg(line[i]!, p)).join('')}${closed ? `${seg(line.at(-1)!, line[0]!)}Z` : ''}`;
      return { d, heads: heads.join(''), closed, box };
    }
  }
}
