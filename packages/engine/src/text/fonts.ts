import { DEFAULT_FONT, EMOJI_FONT, pickFont, type TextStyle } from '@editor/schema';
import type * as Hb from 'harfbuzzjs';

export type FontBytes = Record<string, ArrayBuffer | Uint8Array>;

/** Одно начертание: файл и положение его осей. */
export class Cut {
  readonly upem: number;
  readonly ascent: number;
  readonly descent: number;
  readonly underline: { y: number; size: number };
  private readonly outlines = new Map<number, string>();
  private readonly glyphs = new Map<number, number>();
  constructor(private readonly hb: typeof Hb, readonly id: string, private readonly font: Hb.Font) {
    this.upem = font.face.upem;
    const e = font.hExtents();
    this.ascent = e.ascender / this.upem;
    this.descent = -e.descender / this.upem;
    this.underline = { y: 0.12, size: 0.07 };
  }
  has(code: number): boolean {
    let g = this.glyphs.get(code);
    if (g === undefined) this.glyphs.set(code, (g = this.font.nominalGlyph(code) ?? 0));
    return g > 0;
  }
  /** Прямоугольник, в который помещается знак, в единицах шрифта, ось Y вверх. */
  extents(glyph: number): { x0: number; x1: number; y0: number; y1: number } | null {
    const e = this.font.glyphExtents(glyph);
    return e && e.width ? { x0: e.xBearing, x1: e.xBearing + e.width, y0: e.yBearing + e.height, y1: e.yBearing } : null;
  }
  /** Контур в единицах шрифта, ось Y вверх. */
  outline(glyph: number): string {
    let p = this.outlines.get(glyph);
    if (p === undefined) this.outlines.set(glyph, (p = this.font.glyphToPath(glyph) ?? ''));
    return p;
  }
  shape(text: string, o: { kerning: boolean; ligatures: boolean }): { glyph: number; cluster: number; advance: number; x: number; y: number }[] {
    const { hb } = this;
    const b = new hb.Buffer();
    b.addText(text);
    b.guessSegmentProperties();
    const off = [...(o.kerning ? [] : ['kern']), ...(o.ligatures ? [] : ['liga', 'clig'])].map((tag) => new hb.Feature(tag, 0));
    hb.shape(this.font, b, off);
    const infos = b.getGlyphInfos();
    return b.getGlyphPositions().map((p, i) => ({ glyph: infos[i]!.codepoint, cluster: infos[i]!.cluster, advance: p.xAdvance / this.upem, x: p.xOffset / this.upem, y: -p.yOffset / this.upem }));
  }
}

/** Открытые шрифты. Буквы собирает HarfBuzz, поэтому строки одинаковы в браузере и на сервере (TX-02). */
export class FontBook {
  private readonly faces = new Map<string, Hb.Face>();
  private readonly cuts = new Map<string, Cut>();
  /** Растёт с каждым новым файлом: по нему видно, что раскладку пора пересчитать. */
  version = 0;
  private constructor(private readonly hb: typeof Hb) {}

  static async open(): Promise<FontBook> {
    return new FontBook(await import('harfbuzzjs'));
  }
  has(key: string): boolean {
    return this.faces.has(key);
  }
  add(key: string, bytes: ArrayBuffer | Uint8Array): void {
    if (this.faces.has(key)) return;
    // Копия: HarfBuzz забирает байты в свою память, а исходные могут понадобиться другому потоку.
    this.faces.set(key, new this.hb.Face(new this.hb.Blob(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))));
    this.version++;
  }
  private cut(id: string, s: Pick<TextStyle, 'weight' | 'italic' | 'axes'>): { cut: Cut; slant: boolean } | null {
    const pick = pickFont(id, s);
    const face = this.faces.get(pick.key);
    if (!face) return null;
    const name = pick.key + JSON.stringify(pick.axes);
    let cut = this.cuts.get(name);
    if (!cut) {
      const font = new this.hb.Font(face);
      // Наклон своего variable-шрифта берём из него самого, если такая ось есть.
      const own = Object.keys(face.getAxisInfos());
      const axes = Object.entries(pick.axes).filter(([tag]) => own.includes(tag));
      if (axes.length) font.setVariations(axes.map(([tag, v]) => new this.hb.Variation(tag, v)));
      this.cuts.set(name, (cut = new Cut(this.hb, name, font)));
    }
    return { cut, slant: pick.slant };
  }
  /** Каких букв в самом шрифте нет: на их месте встанет запасной. Шрифт ещё не приехал: пусто. */
  lacks(id: string, text: string): string[] {
    const own = this.cut(id, { weight: 400, italic: false });
    return own ? [...new Set(text)].filter((c) => !/\s/.test(c) && !own.cut.has(c.codePointAt(0)!)) : [];
  }
  /** Шрифт стиля, за ним запасные: сначала тот, где точно есть ң, ө, ү, потом эмодзи. */
  chain(s: TextStyle): { cut: Cut; slant: boolean }[] {
    return [s.font, DEFAULT_FONT, EMOJI_FONT].flatMap((id) => this.cut(id, s) ?? []);
  }
}
