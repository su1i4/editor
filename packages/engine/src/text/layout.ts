import { runsOf, type TextBlock, type TextStyle } from '@editor/schema';
import type { Cut, FontBook } from './fonts';

/** Знак на своём месте. x, y: точка на базовой линии от середины блока, в точках кадра. */
export type Glyph = { cut: Cut; glyph: number; size: number; slant: boolean; x: number; y: number; run: number; letter: number; word: number; line: number };
export type Line = { x: number; width: number; top: number; height: number; baseline: number; /** Знаки исходного текста. */ from: number; to: number };
export type Box = { x: number; y: number; width: number; height: number; /** Кегль: в нём считаются сдвиги анимации. */ em: number };
export type Layout = {
  width: number; height: number; left: number; top: number;
  glyphs: Glyph[]; lines: Line[]; letters: number; words: number;
  /** Места букв, слов и строк: вокруг их середин идёт анимация. */
  boxes: { letter: Box[]; word: Box[]; line: Box[]; block: Box[] };
  /** Черта под текстом. */
  rules: { x: number; y: number; width: number; height: number; run: number; letter: number; word: number; line: number }[];
  /** Где стоит курсор перед каждым знаком и после последнего. */
  carets: { x: number; line: number }[];
  /** С какого знака начинается каждое слово. «Кое-что», разбитое на две строки, это два слова раскладки и одно слово текста. */
  starts: number[];
};

/** Буква с тем, что к ней прилипло: лигатура, ударение, эмодзи из нескольких знаков. */
type Cell = { from: number; to: number; width: number; space: boolean; breakAfter: boolean; run: number; ascent: number; descent: number; size: number; slant: boolean; cut: Cut; glyphs: { glyph: number; x: number; y: number }[] };

const segmenter = new Intl.Segmenter('ru', { granularity: 'grapheme' });
const IGNORABLE = /^[\u200b-\u200f\ufe00-\ufe0f\u2060\ufeff]$/u;
const BREAKS = /[-‐–—/\u200b]$/u;
const WIDE = /[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/u;

/** Регистр меняем по одному знаку: так место каждого знака в исходном тексте не теряется. */
function cased(ch: string, how: TextStyle['case'], first: boolean): string {
  if (how === 'upper' || (how === 'title' && first)) return ch.toLocaleUpperCase('ru');
  if (how === 'lower') return ch.toLocaleLowerCase('ru');
  return ch;
}

/** Раскладка текста: сборка букв, перенос строк, выравнивание (TX-02). unit: сколько точек кадра в одном проценте. */
export function layoutText(t: TextBlock, book: FontBook, unit: number): Layout {
  const runs = runsOf(t);
  const limit = t.width === null ? Infinity : t.width * unit;
  const out: Layout = { width: 0, height: 0, left: 0, top: 0, glyphs: [], lines: [], letters: 0, words: 0, rules: [], starts: [], boxes: { letter: [], word: [], line: [], block: [] }, carets: Array.from({ length: t.content.length + 1 }, () => ({ x: 0, line: 0 })) };
  const rows: { cells: Cell[]; from: number; to: number; last: boolean; ascent: number; descent: number; size: number }[] = [];

  let at = 0;
  for (const paragraph of t.content.split('\n')) {
    const cells = cellsOf(t, runs, book, unit, at, paragraph);
    const style = (runs.find((r) => at < r.to) ?? runs.at(-1)!).style;
    const [first] = book.chain(style);
    const size = style.size * unit;
    const empty = { ascent: (first?.cut.ascent ?? 0.9) * size, descent: (first?.cut.descent ?? 0.2) * size, size };
    let start = 0;
    let width = 0;
    let candidate = -1;
    const push = (end: number, last: boolean) => {
      const row = cells.slice(start, end);
      const tall = row.length ? row : [empty];
      const from = row[0]?.from ?? at;
      rows.push({ cells: row, from, to: last ? at + paragraph.length : row.at(-1)!.to, last, ascent: Math.max(...tall.map((c) => c.ascent)), descent: Math.max(...tall.map((c) => c.descent)), size: Math.max(...tall.map((c) => c.size)) });
      start = end;
    };
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]!;
      // Пробел в конце строки свисает за край и ширины не занимает.
      if (!c.space && i > start && width + c.width > limit + 0.01) {
        const end = candidate > start ? candidate : i;
        push(end, false);
        width = cells.slice(end, i).reduce((s, x) => s + x.width, 0);
        candidate = -1;
      }
      width += c.width;
      if (c.breakAfter) candidate = i + 1;
    }
    push(cells.length, true);
    at += paragraph.length + 1;
  }

  // Ширины строк без свисающих пробелов.
  const visible = rows.map((r) => {
    let n = r.cells.length;
    while (n && r.cells[n - 1]!.space) n--;
    const w = r.cells.slice(0, n).reduce((s, c) => s + c.width, 0);
    const track = n ? tracking(runs[r.cells[n - 1]!.run]!.style, r.cells[n - 1]!.size) : 0;
    return { n, w: Math.max(0, w - track) };
  });
  out.width = t.width === null ? Math.max(0, ...visible.map((v) => v.w)) : limit;
  out.left = -out.width / 2;
  let y = 0;
  let [letter, word] = [0, 0];
  rows.forEach((row, line) => {
    const v = visible[line]!;
    const height = row.size * t.leading;
    const baseline = y + height / 2 + (row.ascent - row.descent) / 2;
    const free = out.width - v.w;
    const spaces = row.cells.slice(0, v.n).filter((c) => c.space).length;
    const justify = t.align === 'justify' && !row.last && spaces > 0;
    let x = out.left + (t.align === 'center' ? free / 2 : t.align === 'right' ? free : 0);
    const shown: Line = { x, width: justify ? out.width : v.w, top: y, height, baseline, from: row.from, to: row.to };
    out.lines.push(shown);
    let wasSpace = true;
    row.cells.forEach((c, i) => {
      if (c.space !== wasSpace) { if (c.space) word++; wasSpace = c.space; }
      for (let k = c.from; k < c.to; k++) out.carets[k] = { x: x + (c.width * (k - c.from)) / (c.to - c.from), line };
      const place = { run: c.run, letter, word, line };
      if (!c.space) for (const g of c.glyphs) out.glyphs.push({ cut: c.cut, glyph: g.glyph, size: c.size, slant: c.slant, x: x + g.x, y: baseline + g.y, ...place });
      const step = c.width + (justify && c.space && i < v.n ? free / spaces : 0);
      if (runs[c.run]!.style.underline && i < v.n) out.rules.push({ x, y: baseline + c.cut.underline.y * c.size, width: step + 0.5, height: c.cut.underline.size * c.size, ...place });
      if (!c.space) {
        const tall = { y: baseline - c.ascent, height: c.ascent + c.descent, em: c.size };
        out.boxes.letter[letter] = { x, width: c.width, ...tall };
        const w = out.boxes.word[word];
        out.starts[word] ??= c.from;
        if (!w) out.boxes.word[word] = { x, width: c.width, ...tall };
        else { const y0 = Math.min(w.y, tall.y); out.boxes.word[word] = { x: w.x, width: x + c.width - w.x, y: y0, height: Math.max(w.y + w.height, tall.y + tall.height) - y0, em: Math.max(w.em, c.size) }; }
      }
      x += step;
      if (!c.space) letter++;
    });
    if (!wasSpace) word++;
    out.carets[row.to] = { x, line };
    out.boxes.line.push({ x: shown.x, width: shown.width, y: baseline - row.ascent, height: row.ascent + row.descent, em: row.size });
    y += height + (row.last && line < rows.length - 1 ? (t.gap ?? 0) * height : 0);
  });
  out.letters = letter;
  out.words = word;
  out.height = y;
  out.top = -y / 2;
  for (const g of out.glyphs) g.y += out.top;
  for (const r of out.rules) r.y += out.top;
  for (const l of out.lines) { l.top += out.top; l.baseline += out.top; }
  for (const b of [...out.boxes.letter, ...out.boxes.word, ...out.boxes.line]) b.y += out.top;
  out.boxes.block = [{ x: out.left, y: out.top, width: out.width, height: out.height, em: Math.max(...rows.map((r) => r.size)) }];
  return out;
}
const tracking = (s: TextStyle, size: number) => (s.tracking / 1000) * size;

function cellsOf(t: TextBlock, runs: ReturnType<typeof runsOf>, book: FontBook, unit: number, offset: number, paragraph: string): Cell[] {
  type Piece = { from: number; to: number; text: string; cut: Cut; slant: boolean; run: number };
  const pieces: Piece[] = [];
  let first = true;
  for (const { segment, index } of segmenter.segment(paragraph)) {
    const from = offset + index;
    const run = Math.max(0, runs.findIndex((r) => from < r.to));
    const { style } = runs[run]!;
    const text = segment === '\t' ? '    ' : cased(segment, style.case, first);
    first = /\s/u.test(segment);
    const chain = book.chain(style);
    const codes = [...text].filter((c) => !IGNORABLE.test(c)).map((c) => c.codePointAt(0)!);
    const font = chain.find((f) => codes.every((c) => f.cut.has(c))) ?? chain[0];
    if (font) pieces.push({ from, to: from + segment.length, text, run, ...font });
  }
  const cells: Cell[] = [];
  for (let i = 0; i < pieces.length;) {
    // Соседние буквы одного шрифта собираются вместе: так работают кернинг и лигатуры.
    const { cut, run, slant } = pieces[i]!;
    const { style } = runs[run]!;
    const group: Piece[] = [];
    while (i < pieces.length && pieces[i]!.cut === cut && pieces[i]!.run === run) group.push(pieces[i++]!);
    const starts: number[] = [];
    let text = '';
    for (const p of group) { starts.push(text.length); text += p.text; }
    const size = style.size * unit;
    const shaped = cut.shape(text, style);
    const track = tracking(style, size);
    const byPiece = new Map<number, typeof shaped>();
    let n = 0;
    for (const g of [...shaped].sort((a, b) => a.cluster - b.cluster)) {
      while (n + 1 < starts.length && starts[n + 1]! <= g.cluster) n++;
      (byPiece.get(n) ?? byPiece.set(n, []).get(n)!).push(g);
    }
    for (let p = 0; p < group.length;) {
      // Без своих знаков буква вошла в лигатуру прошлой.
      let end = p + 1;
      while (end < group.length && !byPiece.has(end)) end++;
      const glyphs: Cell['glyphs'] = [];
      let width = 0;
      for (const g of byPiece.get(p) ?? []) {
        glyphs.push({ glyph: g.glyph, x: width + g.x * size, y: g.y * size });
        width += g.advance * size;
      }
      const source = t.content.slice(group[p]!.from, group[end - 1]!.to);
      const space = /^[\s]+$/u.test(source) && source !== '\u00a0';
      cells.push({ from: group[p]!.from, to: group[end - 1]!.to, width: width + track, space, breakAfter: space || BREAKS.test(source) || WIDE.test(source), run, ascent: cut.ascent * size, descent: cut.descent * size, size, slant, cut, glyphs });
      p = end;
    }
  }
  return cells;
}
