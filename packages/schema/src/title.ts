import { z } from 'zod';
import { DEFAULT_FONT, EMOJI_FONT, pickFont } from './fonts.js';

/** Титры и фигуры, раздел 11.1 ТЗ. Длины в процентах высоты кадра, чтобы титр выглядел одинаково в 720p и 4K. */

const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
const size = z.number().min(0).max(1000);
const share = z.number().min(0).max(1);

export const paintSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('solid'), color: hex }),
  z.object({ type: z.enum(['linear', 'radial']), angle: z.number(), stops: z.array(z.object({ at: share, color: hex, opacity: share.optional() })).min(2).max(8) }),
]);
export type Paint = z.infer<typeof paintSchema>;
export const solid = (color: string): Paint => ({ type: 'solid', color });

export const TEXT_CASES = ['none', 'upper', 'lower', 'title'] as const;
export const textStyleSchema = z.object({
  font: z.string().min(1).max(64),
  weight: z.int().min(1).max(1000),
  italic: z.boolean(),
  /** Остальные оси variable-шрифта: ширина, оптический размер и так далее. */
  axes: z.record(z.string().max(4), z.number()).optional(),
  size,
  /** В тысячных кегля. */
  tracking: z.number().min(-500).max(5000),
  case: z.enum(TEXT_CASES),
  kerning: z.boolean(),
  ligatures: z.boolean(),
  fill: paintSchema,
  underline: z.boolean().optional(),
});
export type TextStyle = z.infer<typeof textStyleSchema>;

/** Обводка растёт наружу от прошлой. Тень повторяет буквы вместе с обводками. */
export const decorSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('stroke'), width: size, paint: paintSchema, opacity: share }),
  z.object({ type: z.literal('shadow'), color: hex, opacity: share, distance: z.number().min(-200).max(200), angle: z.number(), blur: size, spread: size }),
]);
export type Decor = z.infer<typeof decorSchema>;
export const MAX_DECOR = 10;

export const plateSchema = z.object({ paint: paintSchema, opacity: share, padX: size, padY: size, radius: size, /** lines: своя подложка у каждой строки. */ mode: z.enum(['block', 'lines']) });
export type Plate = z.infer<typeof plateSchema>;

export const ANIM_UNITS = ['block', 'line', 'word', 'letter'] as const;
export type AnimUnit = (typeof ANIM_UNITS)[number];
export const ANIM_ORDERS = ['forward', 'backward', 'center', 'edges', 'random'] as const;
const animSchema = z.object({
  preset: z.string().min(1).max(40),
  unit: z.enum(ANIM_UNITS),
  order: z.enum(ANIM_ORDERS),
  /** Тики: сколько длится появление целиком. У повтора это один оборот. */
  duration: z.int().positive(),
  /** 0: все части вместе, 1: следующая начинается, когда кончила прошлая. */
  delay: share,
  easing: z.string().max(20),
  strength: z.number().min(0).max(5),
});
export type Anim = z.infer<typeof animSchema>;

export const textRunSchema = textStyleSchema.partial();
export const textSchema = z.object({
  content: z.string().max(20_000),
  styleId: z.string().max(64).optional(),
  style: textStyleSchema,
  /** Куски со своим стилем: до какого знака (в единицах UTF-16) и чем отличаются. */
  runs: z.array(z.object({ to: z.int().positive(), style: textRunSchema })).max(2000).optional(),
  align: z.enum(['left', 'center', 'right', 'justify']),
  leading: z.number().min(0.3).max(5),
  /** Отступ между абзацами, в долях строки. */
  gap: z.number().min(0).max(5).optional(),
  /** Ширина блока в процентах высоты кадра. null: по самому тексту. */
  width: z.number().min(1).max(1000).nullable(),
});
export type TextBlock = z.infer<typeof textSchema>;

export const SHAPE_KINDS = ['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'path'] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];
const point = z.object({ x: z.number(), y: z.number() });
/** Точка контура. in и out: ручки, сдвиг от самой точки. */
export const pathNodeSchema = point.extend({ in: point.optional(), out: point.optional() });
export type PathNode = z.infer<typeof pathNodeSchema>;
export const shapeSchema = z.object({
  kind: z.enum(SHAPE_KINDS),
  width: size, height: size,
  radius: size.optional(),
  sides: z.int().min(3).max(60).optional(),
  /** Глубина звезды: доля внутреннего радиуса. */
  inner: share.optional(),
  /** Контур пера. Точки от середины фигуры. */
  nodes: z.array(pathNodeSchema).max(500).optional(),
  closed: z.boolean().optional(),
  /** null: без заливки. */
  fill: paintSchema.nullable(),
  /** Линия по контуру: у линии, стрелки и открытого контура только она и видна. */
  line: z.object({ width: size, paint: paintSchema, dash: size.optional(), cap: z.enum(['butt', 'round']) }).nullable(),
  /** Наконечники, в толщинах линии. */
  head: z.object({ start: z.boolean(), end: z.boolean(), size: z.number().min(1).max(20) }).optional(),
});
export type Shape = z.infer<typeof shapeSchema>;

/** Общее для титров и фигур. */
export const graphicSchema = z.object({
  decor: z.array(decorSchema).max(MAX_DECOR),
  plate: plateSchema.nullable(),
  /** Вырезает по себе всё, что лежит ниже: видно только внутри букв. */
  knockout: z.boolean(),
  anim: z.object({ in: animSchema.optional(), out: animSchema.optional(), loop: animSchema.optional() }),
});
export type Graphic = z.infer<typeof graphicSchema>;

export const defaultStyle = (patch: Partial<TextStyle> = {}): TextStyle => ({
  font: DEFAULT_FONT, weight: 700, italic: false, size: 8, tracking: 0, case: 'none', kerning: true, ligatures: true, fill: solid('#ffffff'), ...patch,
});
export const defaultText = (content: string, patch: Partial<TextBlock> = {}): TextBlock => ({ content, style: defaultStyle(), align: 'center', leading: 1.15, width: null, ...patch });
export const defaultGraphic = (patch: Partial<Graphic> = {}): Graphic => ({ decor: [], plate: null, knockout: false, anim: {}, ...patch });
export const defaultShape = (kind: ShapeKind): Shape => {
  const drawn = kind === 'line' || kind === 'arrow' || kind === 'path';
  return {
    kind, width: drawn ? 40 : 30, height: drawn ? 0 : kind === 'rectangle' ? 20 : 30, fill: drawn ? null : solid('#f0a83c'),
    line: drawn ? { width: 1, paint: solid('#f0a83c'), cap: 'round' } : null,
    ...(kind === 'rectangle' ? { radius: 0 } : {}), ...(kind === 'polygon' ? { sides: 6 } : {}), ...(kind === 'star' ? { sides: 5, inner: 0.5 } : {}),
    ...(kind === 'arrow' ? { head: { start: false, end: true, size: 4 } } : {}),
    ...(kind === 'path' ? { height: 20, closed: false, nodes: [{ x: -20, y: 10 }, { x: 0, y: -10 }, { x: 20, y: 10 }] } : {}),
  };
};

/** Стиль каждого куска по порядку: общий, поверх него свой. */
export function runsOf(t: TextBlock): { from: number; to: number; style: TextStyle }[] {
  const out: { from: number; to: number; style: TextStyle }[] = [];
  let from = 0;
  for (const r of t.runs ?? []) {
    const to = Math.min(r.to, t.content.length);
    if (to > from) out.push({ from, to, style: { ...t.style, ...r.style } as TextStyle });
    from = Math.max(from, to);
  }
  if (from < t.content.length || !out.length) out.push({ from, to: t.content.length, style: t.style });
  return out;
}

const EMOJI = /\p{Extended_Pictographic}/u;
/** Какие файлы шрифтов нужны этому тексту. Запасной нужен всегда: в нём есть русские и кыргызские буквы. */
export function fontKeys(t: TextBlock): string[] {
  const keys = new Set(runsOf(t).map(({ style }) => pickFont(style.font, style).key));
  keys.add(pickFont(DEFAULT_FONT, t.style).key);
  if (EMOJI.test(t.content)) keys.add(pickFont(EMOJI_FONT, t.style).key);
  return [...keys];
}

// ---------- субтитры ----------

/** Вид субтитров один на всю дорожку. */
export const captionStyleSchema = z.object({
  style: textStyleSchema, decor: z.array(decorSchema).max(MAX_DECOR), plate: plateSchema.nullable(), align: z.enum(['left', 'center', 'right']), leading: z.number().min(0.3).max(5),
  /** Ширина строки в процентах ширины кадра. */
  width: z.number().min(10).max(100),
  dock: z.enum(['top', 'center', 'bottom']),
  /** Отступ от края, в процентах высоты кадра. */
  margin: z.number().min(0).max(50),
  /** TX-23. Слово, которое звучит сейчас: цвет, плашка под ним, насколько оно крупнее. */
  active: z.object({ color: hex, box: hex.nullable(), scale: z.number().min(1).max(2) }).optional(),
  /** Как выглядят выделенные слова. */
  keywords: z.object({ color: hex, weight: z.int().min(1).max(1000).optional() }).optional(),
  /** Цвет текста по говорящему. */
  speakers: z.record(z.string().max(200), hex).optional(),
  /** TX-22. Свои правила читаемости. Без них действуют правила по форме кадра. gap в кадрах. */
  rules: z.object({ chars: z.int().min(5).max(200), lines: z.int().min(1).max(6), minSeconds: z.number().min(0).max(10), speed: z.number().min(5).max(60), gap: z.int().min(0).max(50) }).optional(),
});
export type CaptionStyle = z.infer<typeof captionStyleSchema>;
export const defaultCaptionStyle = (): CaptionStyle => ({
  style: defaultStyle({ size: 5, weight: 600 }), decor: [{ type: 'stroke', width: 0.35, paint: solid('#000000'), opacity: 0.9 }], plate: null, align: 'center', leading: 1.15, width: 80, dock: 'bottom', margin: 7,
});
