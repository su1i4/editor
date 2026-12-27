import { runsOf, tokensOf, type Anim, type AnimUnit, type Decor, type Graphic, type Paint, type Plate } from '@editor/schema';
import type { Art } from '../scene';
import type { FontBook } from './fonts';
import { layoutText, type Box, type Layout } from './layout';
import { shapePath } from './shape';

type Rect = { x: number; y: number; width: number; height: number };
/** Одна краска внутри части: заливка контура и линия по нему. */
type Ink = { path: Path2D; fill: Paint | null; line?: { width: number; paint: Paint; dash: number; cap: 'butt' | 'round' } };
/** Часть, которая двигается сама по себе: буква, слово, строка или весь блок. */
type Part = { inks: Ink[]; box: Rect; place: Record<AnimUnit, number> };

/** Титр без пикселей: где что стоит. От размера картинки не зависит. */
export type Plan = { box: Rect; layout: Layout | null; unit: AnimUnit; parts: Part[]; boxes: Record<AnimUnit, Box[]>; counts: Record<AnimUnit, number>; /** Каким по счёту словом текста будет слово раскладки. */ tokens?: number[] };
/** Кусок атласа: какую часть он рисует и куда. */
export type Cell = { box: Rect; u: number; v: number; w: number; h: number; place: Record<AnimUnit, number> };
export type Sheet = { canvas: OffscreenCanvas; cells: Cell[]; /** Вместе с тенью и обводкой. */ reach: Rect };

const UNITS: AnimUnit[] = ['block', 'line', 'word', 'letter'];
const NOWHERE: Rect = { x: 0, y: 0, width: 0, height: 0 };
const union = (a: Rect, b: Rect): Rect => {
  if (!a.width && !a.height) return b;
  if (!b.width && !b.height) return a;
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};
const inflate = (r: Rect, k: number): Rect => ({ x: r.x - k, y: r.y - k, width: r.width + 2 * k, height: r.height + 2 * k });

export function planArt(art: Art, book: FontBook, unit: number): Plan {
  const anims = Object.values(art.graphic.anim).filter((a): a is Anim => !!a);
  // Слово, которое звучит, рисуется отдельно от соседей.
  const fine = UNITS[Math.max(art.spell || art.byWord ? UNITS.indexOf('word') : 0, ...anims.map((a) => UNITS.indexOf(a.unit)))]!;
  if (!art.text) {
    const s = art.shape!;
    const p = shapePath(s, unit);
    const line = s.line && s.line.width > 0 ? { width: s.line.width * unit, paint: s.line.paint, dash: (s.line.dash ?? 0) * unit, cap: s.line.cap } : null;
    const inks: Ink[] = [{ path: new Path2D(p.d), fill: s.fill && (p.closed || s.kind === 'path') ? s.fill : null, ...(line ? { line } : {}) }];
    if (p.heads && line) inks.push({ path: new Path2D(p.heads), fill: line.paint });
    const grow = line ? line.width * (0.5 + (s.head?.size ?? 0) / 2) : 0;
    const place = { block: 0, line: 0, word: 0, letter: 0 };
    const own: Box = { ...p.box, em: 10 * unit };
    return { box: p.box, layout: null, unit: 'block', parts: [{ inks, box: inflate(p.box, grow), place }], boxes: { block: [own], line: [own], word: [own], letter: [own] }, counts: { block: 1, line: 1, word: 1, letter: 1 } };
  }
  const layout = layoutText(art.text, book, unit);
  const ends = art.spell ? tokensOf(art.text.content).map((t) => t.to) : null;
  const styles = runsOf(art.text).map((r) => r.style);
  const parts = new Map<number, Part & { byRun: Map<number, Ink> }>();
  const partOf = (g: { letter: number; word: number; line: number }) => {
    const i = fine === 'block' ? 0 : g[fine];
    return parts.get(i) ?? parts.set(i, { inks: [], byRun: new Map(), box: NOWHERE, place: { block: 0, line: g.line, word: g.word, letter: g.letter } }).get(i)!;
  };
  const inkOf = (p: ReturnType<typeof partOf>, run: number) => {
    let ink = p.byRun.get(run);
    if (!ink) { p.byRun.set(run, (ink = { path: new Path2D(), fill: styles[run]!.fill })); p.inks.push(ink); }
    return ink;
  };
  for (const g of layout.glyphs) {
    const e = g.cut.extents(g.glyph);
    if (!e) continue;
    const p = partOf(g);
    const s = g.size / g.cut.upem;
    const lean = g.slant ? 0.21 : 0;
    inkOf(p, g.run).path.addPath(new Path2D(g.cut.outline(g.glyph)), { a: s, b: 0, c: s * lean, d: -s, e: g.x, f: g.y });
    const [x0, x1] = [g.x + s * (e.x0 + lean * Math.min(0, e.y0)), g.x + s * (e.x1 + lean * Math.max(0, e.y1))];
    p.box = union(p.box, { x: x0, y: g.y - s * e.y1, width: x1 - x0, height: s * (e.y1 - e.y0) });
  }
  for (const r of layout.rules) {
    const p = partOf(r);
    inkOf(p, r.run).path.rect(r.x, r.y, r.width, r.height);
    p.box = union(p.box, r);
  }
  return {
    box: { x: layout.left, y: layout.top, width: layout.width, height: layout.height }, layout, ...(ends ? { tokens: layout.starts.map((at) => ends.findIndex((to) => at < to)) } : {}), unit: fine, parts: [...parts.values()], boxes: layout.boxes,
    counts: { block: 1, line: Math.max(1, layout.lines.length), word: Math.max(1, layout.words), letter: Math.max(1, layout.letters) },
  };
}

// ---------- рисование ----------

const rgba = (hex: string, a = 1) => { const v = parseInt(hex.slice(1), 16); return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`; };
/** Градиент идёт через весь блок, а не через каждую букву. */
function paintOf(g: OffscreenCanvasRenderingContext2D, p: Paint, box: Rect): string | CanvasGradient {
  if (p.type === 'solid') return rgba(p.color);
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const a = (p.angle * Math.PI) / 180;
  const reach = Math.max(0.01, (Math.abs(Math.cos(a)) * box.width + Math.abs(Math.sin(a)) * box.height) / 2);
  const grad = p.type === 'linear'
    ? g.createLinearGradient(cx - Math.cos(a) * reach, cy - Math.sin(a) * reach, cx + Math.cos(a) * reach, cy + Math.sin(a) * reach)
    : g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(0.01, Math.hypot(box.width, box.height) / 2));
  for (const s of [...p.stops].sort((x, y) => x.at - y.at)) grad.addColorStop(s.at, rgba(s.color, s.opacity ?? 1));
  return grad;
}

/** Силуэт части, раздутый на grow. */
function silhouette(g: OffscreenCanvasRenderingContext2D, inks: Ink[], grow: number, style: string | CanvasGradient) {
  g.fillStyle = g.strokeStyle = style;
  g.lineJoin = 'round';
  for (const i of inks) {
    if (i.fill) g.fill(i.path);
    const width = (i.line?.width ?? 0) + 2 * grow;
    if (!i.fill && !i.line) continue;
    if (width <= 0) continue;
    g.lineWidth = width;
    g.lineCap = i.line?.cap ?? 'round';
    g.setLineDash(i.line?.dash ? [i.line.dash, i.line.dash] : []);
    g.stroke(i.path);
  }
}

type Paintable = { shadows: { d: Extract<Decor, { type: 'shadow' }>; grow: number }[]; strokes: { d: Extract<Decor, { type: 'stroke' }>; grow: number }[]; reach: number };
function decorOf(g: Graphic, unit: number): Paintable {
  let total = 0;
  const strokes = g.decor.flatMap((d) => (d.type === 'stroke' && d.width > 0 ? [{ d, grow: (total += d.width * unit) }] : []));
  const shadows = g.decor.flatMap((d) => (d.type === 'shadow' && d.opacity > 0 ? [{ d, grow: total + d.spread * unit }] : []));
  return { strokes: strokes.reverse(), shadows: shadows.reverse(), reach: Math.max(total, 0, ...shadows.map(({ d, grow }) => grow + (Math.abs(d.distance) + d.blur * 1.5) * unit)) };
}

const plateRects = (p: Plan, plate: Plate, unit: number): Rect[] => {
  const at = plate.mode === 'lines' && p.layout ? p.boxes.line.filter((l) => l.width > 0) : [p.box];
  const rects = at.map((b) => ({ x: b.x - plate.padX * unit, y: b.y - plate.padY * unit, width: b.width + 2 * plate.padX * unit, height: b.height + 2 * plate.padY * unit }));
  // Полупрозрачные подложки соседних строк не должны темнеть там, где заходят друг на друга.
  for (let i = 1; i < rects.length; i++) {
    const [a, b] = [rects[i - 1]!, rects[i]!];
    const over = a.y + a.height - b.y;
    if (over <= 0) continue;
    a.height -= over / 2;
    b.y += over / 2;
    b.height -= over / 2;
  }
  return rects;
};

const MAX = 8192;
/** Рисует части в один лист. px: сколько точек листа в одной точке кадра. */
export function rasterArt(art: Art, plan: Plan, unit: number, px: number, phase: { x: number; y: number }): Sheet | null {
  const { graphic } = art;
  const decor = decorOf(graphic, unit);
  type Job = { rect: Rect; place: Part['place']; draw: (g: OffscreenCanvasRenderingContext2D, cell: { w: number; h: number; x: number; y: number }) => void };
  const jobs: Job[] = [];
  const { plate } = graphic;
  if (plate && plate.opacity > 0) {
    plateRects(plan, plate, unit).forEach((r, i) => jobs.push({
      rect: r, place: { block: 0, line: i, word: -1, letter: -1 },
      draw: (g) => {
        g.globalAlpha = plate.opacity;
        g.fillStyle = paintOf(g, plate.paint, r);
        g.beginPath();
        g.roundRect(r.x, r.y, r.width, r.height, Math.min(plate.radius * unit, r.width / 2, r.height / 2));
        g.fill();
      },
    }));
  }
  const { chip } = art;
  if (chip) {
    for (const [i, b] of plan.boxes.word.entries()) {
      const r = { x: b.x - chip.padX * unit, y: b.y - chip.padY * unit, width: b.width + 2 * chip.padX * unit, height: b.height + 2 * chip.padY * unit };
      jobs.push({ rect: r, place: { block: 0, line: 0, word: i, letter: -1 }, draw: (g) => { g.fillStyle = rgba(chip.color); g.beginPath(); g.roundRect(r.x, r.y, r.width, r.height, Math.min(chip.radius * unit, r.width / 2, r.height / 2)); g.fill(); } });
    }
  }
  const shadow = (part: Part): Job['draw'] => (g, cell) => {
    for (const { d, grow } of decor.shadows) {
      const flat = new OffscreenCanvas(cell.w, cell.h);
      const s = flat.getContext('2d', { willReadFrequently: true })!;
      s.setTransform(cell_px, 0, 0, cell_px, -cell.x, -cell.y);
      silhouette(s, part.inks, grow, '#000');
      const a = (d.angle * Math.PI) / 180;
      const away = cell.w + cell.h + 1000;
      g.save();
      const m = g.getTransform();
      g.setTransform(1, 0, 0, 1, m.e + cell.x, m.f + cell.y);
      g.shadowColor = rgba(d.color, d.opacity);
      g.shadowBlur = d.blur * unit * cell_px;
      // Сама фигура уезжает за край, остаётся только её тень.
      g.shadowOffsetX = away + Math.cos(a) * d.distance * unit * cell_px;
      g.shadowOffsetY = Math.sin(a) * d.distance * unit * cell_px;
      g.drawImage(flat, -away, 0);
      g.restore();
    }
  };
  const stroke = (part: Part): Job['draw'] => (g) => {
    for (const { d, grow } of decor.strokes) {
      g.globalAlpha = d.opacity;
      silhouette(g, part.inks, grow, paintOf(g, d.paint, inflate(plan.box, grow)));
    }
    g.globalAlpha = 1;
  };
  const fill = (part: Part): Job['draw'] => (g) => {
    for (const i of part.inks) {
      if (i.fill) { g.fillStyle = paintOf(g, i.fill, plan.box); g.fill(i.path); }
      if (i.line) silhouette(g, [{ ...i, fill: null }], 0, paintOf(g, i.line.paint, plan.box));
    }
  };
  const inked = plan.parts.filter((p) => p.box.width || p.box.height);
  // Три слоя: тень и обводка одной буквы не ложатся поверх соседней, а края смешиваются на видеокарте, в линейном свете.
  if (decor.shadows.length) for (const p of inked) jobs.push({ rect: inflate(p.box, decor.reach), place: p.place, draw: shadow(p) });
  if (decor.strokes.length) for (const p of inked) jobs.push({ rect: inflate(p.box, decor.strokes[0]!.grow), place: p.place, draw: stroke(p) });
  for (const p of inked) jobs.push({ rect: p.box, place: p.place, draw: fill(p) });
  if (!jobs.length) return null;

  let cell_px = px;
  const biggest = Math.max(...jobs.map((j) => Math.max(j.rect.width, j.rect.height)));
  cell_px = Math.min(cell_px, (MAX - 8) / biggest);
  let packed: { cells: (Cell & { x: number; y: number })[]; width: number; height: number };
  while ((packed = pack(jobs, cell_px, phase)).height > MAX) cell_px *= 0.7;
  const canvas = new OffscreenCanvas(packed.width, packed.height);
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  packed.cells.forEach((c, i) => {
    g.save();
    g.beginPath();
    g.rect(c.u, c.v, c.w, c.h);
    g.clip();
    g.setTransform(cell_px, 0, 0, cell_px, c.u - c.x, c.v - c.y);
    jobs[i]!.draw(g, c);
    g.restore();
  });
  return { canvas, cells: packed.cells, reach: jobs.map((j) => j.rect).reduce(union) };
}

/** Раскладывает куски рядами. Углы стоят на целых точках кадра, иначе неподвижный титр мылится. */
function pack(jobs: { rect: Rect; place: Part['place'] }[], px: number, phase: { x: number; y: number }) {
  const cells = jobs.map(({ rect: r, place }) => {
    const x = Math.floor(r.x * px + phase.x) - phase.x - 1;
    const y = Math.floor(r.y * px + phase.y) - phase.y - 1;
    const w = Math.ceil((r.x + r.width) * px - x) + 1;
    const h = Math.ceil((r.y + r.height) * px - y) + 1;
    return { x, y, w, h, u: 0, v: 0, place, box: { x: x / px, y: y / px, width: w / px, height: h / px } };
  });
  const area = cells.reduce((s, c) => s + (c.w + 2) * (c.h + 2), 0);
  const width = Math.min(MAX, Math.max(...cells.map((c) => c.w + 2), Math.ceil(Math.sqrt(area) * 1.15)));
  let [u, v, row] = [0, 0, 0];
  for (const c of [...cells].sort((a, b) => b.h - a.h)) {
    if (u + c.w + 2 > width) { v += row; u = 0; row = 0; }
    c.u = u + 1; c.v = v + 1;
    u += c.w + 2;
    row = Math.max(row, c.h + 2);
  }
  return { cells, width, height: v + row };
}
