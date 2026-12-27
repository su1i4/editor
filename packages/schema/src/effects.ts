import { LOG_PROFILES } from './log.js';
import { isSoundEffect, SOUND_EFFECTS, type SoundGroup } from './sound.js';

/**
 * Каталог эффектов: что можно крутить и в каких пределах. Сами шейдеры лежат в engine/src/effects.
 * Длины заданы в процентах высоты кадра, поэтому превью в 720p и экспорт в 4K выглядят одинаково.
 */
export type ParamDef =
  | { type: 'number'; min: number; max: number; value: number; step?: number; unit?: '%' | '°' | 'Гц' | 'дБ' | 'мс' | 'с' }
  | { type: 'color'; value: string }
  /** wheel: цветовое колесо, середина ничего не меняет. */
  | { type: 'point'; value: { x: number; y: number }; wheel?: boolean }
  | { type: 'bool'; value: boolean }
  | { type: 'choice'; value: string; options: readonly string[] }
  /** axis: что отложено по горизонтали, если это не яркость канала. По кругу замыкается только тон. */
  | { type: 'curve'; value: { x: number; y: number }[]; axis?: 'hue' | 'luma' | 'sat' }
  | { type: 'lut'; value: string }
  /** Файл из медиатеки проекта. */
  | { type: 'image'; value: string }
  /** Звуковой файл из медиатеки: импульс комнаты. */
  | { type: 'sound'; value: string };
export type EffectDef = {
  group: EffectGroup | SoundGroup;
  params: Record<string, ParamDef>;
  /** clip: до движения, внутри клипа. frame: после, может выйти за края клипа. */
  space?: 'clip' | 'frame';
  /** Прошлые кадры нужны в полный размер, а не уменьшенные. */
  fine?: boolean;
  /** Показывает время: числа для него считает движок. */
  clock?: boolean;
  /** Картинка меняется со временем, даже если ключей нет. */
  animated?: boolean;
  /** Сколько прошлых кадров нужно. */
  history?: (v: (name: string) => number) => number[];
};
export const EFFECT_GROUPS = ['color', 'blur', 'sharp', 'distort', 'style', 'light', 'film', 'shape', 'motion', 'key', 'generate', 'repair'] as const;
export type EffectGroup = (typeof EFFECT_GROUPS)[number];

const n = (min: number, max: number, value: number, step?: number, unit?: '%' | '°'): ParamDef => ({ type: 'number', min, max, value, ...(step ? { step } : {}), ...(unit ? { unit } : {}) });
const pct = (value: number, max = 100, min = 0) => n(min, max, value, 1, '%');
const deg = (value: number, min = -360, max = 360) => n(min, max, value, 1, '°');
const color = (value: string): ParamDef => ({ type: 'color', value });
const center: ParamDef = { type: 'point', value: { x: 0.5, y: 0.5 } };
const bool = (value: boolean): ParamDef => ({ type: 'bool', value });
const choice = (value: string, ...options: string[]): ParamDef => ({ type: 'choice', value, options });
const curve: ParamDef = { type: 'curve', value: [{ x: 0, y: 0 }, { x: 1, y: 1 }] };
const flat = (axis: 'hue' | 'luma' | 'sat'): ParamDef => ({ type: 'curve', value: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }], axis });
const wheel: ParamDef = { type: 'point', value: { x: 0.5, y: 0.5 }, wheel: true };
const signed = (value = 0) => n(-100, 100, value, 1);
const past = (count: number, step: number) => Array.from({ length: Math.round(count) }, (_, i) => (i + 1) * Math.round(step));

const defs = {
  // цвет
  basic: { group: 'color', params: { temperature: signed(), tint: signed(), exposure: n(-5, 5, 0, 0.05), contrast: signed(), highlights: signed(), shadows: signed(), whites: signed(), blacks: signed(), saturation: signed(), vibrance: signed() } },
  curves: { group: 'color', params: { all: curve, red: curve, green: curve, blue: curve } },
  log: { group: 'color', params: { profile: choice('slog3cine', ...LOG_PROFILES), exposure: n(-5, 5, 0, 0.05), rolloff: pct(0) } },
  wheels: { group: 'color', params: { mode: choice('lgg', 'lgg', 'log'), shadows: wheel, shadowsLevel: signed(), mids: wheel, midsLevel: signed(), highlights: wheel, highlightsLevel: signed(), offset: wheel, offsetLevel: signed(), saturation: signed() } },
  hslCurves: { group: 'color', params: { hueSat: flat('hue'), hueHue: flat('hue'), hueLuma: flat('hue'), lumaSat: flat('luma'), satSat: flat('sat') } },
  secondary: { group: 'color', params: {
    hue: deg(0, 0, 360), hueWidth: deg(40, 0, 360), hueSoft: deg(20, 0, 180), satLow: pct(15), satHigh: pct(100), satSoft: pct(10), lumaLow: pct(5), lumaHigh: pct(100), lumaSoft: pct(10),
    clean: pct(10), blur: n(0, 5, 0.2, 0.05, '%'), invert: bool(false), matte: bool(false),
    temperature: signed(), tint: signed(), exposure: n(-5, 5, 0, 0.05), contrast: signed(), saturation: signed(), hueShift: deg(0, -180, 180),
  } },
  lut: { group: 'color', params: { lut: { type: 'lut', value: '' } } },
  vignette: { group: 'color', params: { strength: signed(-50), size: pct(70, 150), softness: pct(60), roundness: pct(100), center } },
  bw: { group: 'color', params: { red: pct(30, 200, -100), green: pct(59, 200, -100), blue: pct(11, 200, -100) } },
  sepia: { group: 'color', params: {} },
  duotone: { group: 'color', params: { dark: color('#1b1464'), light: color('#ffd166') } },
  tint: { group: 'color', params: { color: color('#ff9f43') } },
  invert: { group: 'color', params: {} },
  replaceColor: { group: 'color', params: { from: color('#ff0000'), to: color('#0066ff'), tolerance: pct(25), softness: pct(20) } },
  keepColor: { group: 'color', params: { color: color('#ff0000'), tolerance: pct(25), softness: pct(20) } },
  gradientMap: { group: 'color', params: { dark: color('#0b132b'), middle: color('#c1447e'), light: color('#ffe8a3') } },
  // размытие
  gaussian: { group: 'blur', params: { radius: n(0, 20, 2, 0.1, '%') } },
  directional: { group: 'blur', params: { length: n(0, 50, 5, 0.1, '%'), angle: deg(0) } },
  radial: { group: 'blur', params: { angle: n(0, 90, 10, 0.5, '°'), center } },
  zoomBlur: { group: 'blur', params: { strength: pct(20), center } },
  lens: { group: 'blur', params: { radius: n(0, 10, 2, 0.1, '%'), highlights: pct(40), blades: n(0, 9, 0, 1) } },
  tiltShift: { group: 'blur', params: { radius: n(0, 10, 2.5, 0.1, '%'), position: center, width: pct(25), softness: pct(30), angle: deg(0) } },
  motionBlur: { group: 'blur', params: { frames: n(1, 8, 3, 1) }, history: (v) => past(v('frames'), 1) },
  bilateral: { group: 'blur', params: { radius: n(0, 3, 0.8, 0.05, '%'), threshold: pct(15) } },
  // резкость
  sharpen: { group: 'sharp', params: { strength: pct(50, 300) } },
  unsharp: { group: 'sharp', params: { strength: pct(80, 300), radius: n(0.05, 3, 0.3, 0.05, '%'), threshold: pct(2, 50) } },
  clarity: { group: 'sharp', params: { strength: signed(40) } },
  // искажение
  lensDistort: { group: 'distort', params: { strength: signed(30), center } },
  wave: { group: 'distort', animated: true, params: { height: n(0, 20, 2, 0.1, '%'), length: n(1, 100, 20, 0.5, '%'), angle: deg(0), speed: n(-10, 10, 1, 0.1) } },
  ripple: { group: 'distort', animated: true, params: { height: n(0, 10, 1.5, 0.1, '%'), length: n(1, 50, 8, 0.5, '%'), speed: n(-10, 10, 1, 0.1), center } },
  twirl: { group: 'distort', params: { angle: deg(120, -1080, 1080), radius: pct(60, 200), center } },
  bulge: { group: 'distort', params: { strength: signed(50), radius: pct(50, 200), center } },
  mirror: { group: 'distort', params: { position: center, angle: deg(0) } },
  cornerPin: { group: 'distort', params: { topLeft: { type: 'point', value: { x: 0, y: 0 } }, topRight: { type: 'point', value: { x: 1, y: 0 } }, bottomRight: { type: 'point', value: { x: 1, y: 1 } }, bottomLeft: { type: 'point', value: { x: 0, y: 1 } } } },
  displace: { group: 'distort', animated: true, params: { strength: n(0, 30, 4, 0.1, '%'), map: choice('noise', 'noise', 'luma', 'red'), size: n(1, 100, 20, 0.5, '%'), speed: n(0, 10, 0, 0.1) } },
  polar: { group: 'distort', params: { mode: choice('toPolar', 'toPolar', 'toRect') } },
  kaleidoscope: { group: 'distort', params: { segments: n(2, 24, 6, 1), angle: deg(0), center } },
  // стиль
  glitch: { group: 'style', animated: true, params: { strength: pct(40), size: n(1, 50, 8, 0.5, '%'), speed: n(0, 30, 8, 0.5) } },
  rgbSplit: { group: 'style', params: { distance: n(0, 20, 1, 0.05, '%'), angle: deg(0) } },
  vhs: { group: 'style', animated: true, params: { strength: pct(60) } },
  crt: { group: 'style', params: { lines: n(50, 1000, 270, 10), dark: pct(40), curve: pct(25) } },
  halftone: { group: 'style', params: { size: n(0.2, 10, 1, 0.05, '%'), angle: deg(30), colored: bool(true) } },
  pixelate: { group: 'style', params: { size: n(0.2, 30, 2, 0.1, '%') } },
  mosaic: { group: 'style', params: { size: n(0.5, 30, 4, 0.1, '%'), gap: pct(5) } },
  posterize: { group: 'style', params: { levels: n(2, 32, 5, 1) } },
  threshold: { group: 'style', params: { level: pct(50) } },
  emboss: { group: 'style', params: { strength: pct(100, 400), angle: deg(135), size: n(0.05, 2, 0.15, 0.05, '%') } },
  edges: { group: 'style', params: { strength: pct(100, 400), line: color('#ffffff'), back: color('#000000') } },
  sketch: { group: 'style', params: { strength: pct(70), size: n(0.05, 2, 0.15, 0.05, '%') } },
  // свет
  glow: { group: 'light', params: { threshold: pct(60), radius: n(0, 20, 4, 0.1, '%'), strength: pct(60, 300) } },
  rays: { group: 'light', params: { threshold: pct(60), length: pct(50), strength: pct(70, 300), center } },
  flare: { group: 'light', params: { position: { type: 'point', value: { x: 0.3, y: 0.25 } }, strength: pct(70, 200), size: pct(50, 200), color: color('#ffd9a0') } },
  leak: { group: 'light', animated: true, params: { strength: pct(60, 200), color: color('#ff6a00'), speed: n(0, 10, 1, 0.1) } },
  strobe: { group: 'light', animated: true, params: { rate: n(0.5, 15, 6, 0.5), duty: pct(50), color: color('#ffffff'), opacity: pct(100) } },
  neon: { group: 'light', params: { color: color('#00e5ff'), radius: n(0, 10, 1.5, 0.1, '%'), strength: pct(150, 400) } },
  // плёнка
  grain: { group: 'film', animated: true, params: { strength: pct(25), size: n(0.05, 1, 0.15, 0.01, '%'), colored: bool(false) } },
  dust: { group: 'film', animated: true, params: { dust: pct(30), scratches: pct(30) } },
  fade: { group: 'film', params: { strength: pct(50) } },
  weave: { group: 'film', animated: true, params: { strength: n(0, 5, 0.4, 0.05, '%'), speed: n(0, 30, 12, 0.5), flicker: pct(10) } },
  halation: { group: 'film', params: { threshold: pct(70), radius: n(0, 10, 1.5, 0.1, '%'), strength: pct(60, 300), color: color('#ff4520') } },
  // форма
  shadow: { group: 'shape', space: 'frame', params: { color: color('#000000'), opacity: pct(60), distance: n(0, 50, 1.5, 0.1, '%'), angle: deg(135), radius: n(0, 20, 2, 0.1, '%') } },
  innerShadow: { group: 'shape', params: { color: color('#000000'), opacity: pct(60), distance: n(0, 50, 1, 0.1, '%'), angle: deg(135), radius: n(0, 20, 2, 0.1, '%') } },
  stroke: { group: 'shape', space: 'frame', params: { color: color('#ffffff'), width: n(0, 5, 0.6, 0.05, '%') } },
  round: { group: 'shape', params: { radius: pct(10, 100) } },
  border: { group: 'shape', params: { color: color('#ffffff'), width: n(0, 25, 2, 0.1, '%') } },
  reflection: { group: 'shape', space: 'frame', params: { opacity: pct(35), gap: n(0, 20, 0.5, 0.1, '%'), length: pct(40) } },
  // движение
  shake: { group: 'motion', animated: true, params: { strength: n(0, 20, 2, 0.1, '%'), speed: n(0.1, 30, 6, 0.1), rotation: n(0, 20, 1, 0.1, '°') } },
  punch: { group: 'motion', animated: true, params: { strength: pct(15), rate: n(0.1, 10, 2, 0.1), sharpness: pct(60) } },
  echo: { group: 'motion', params: { count: n(1, 6, 3, 1), step: n(1, 4, 2, 1), decay: pct(60) }, history: (v) => past(v('count'), v('step')) },
  trail: { group: 'motion', params: { count: n(1, 6, 5, 1), step: n(1, 4, 1, 1), strength: pct(80) }, history: (v) => past(v('count'), v('step')) },
  afterimage: { group: 'motion', params: { delay: n(1, 24, 6, 1), opacity: pct(50), color: color('#ff2d55') }, history: (v) => [Math.round(v('delay'))] },
  // ключ
  chromaKey: { group: 'key', params: { color: color('#00b140'), tolerance: pct(30), softness: pct(15), shrink: n(0, 1, 0, 0.02, '%'), clean: pct(10), spill: pct(80), wrap: pct(0), matte: bool(false) } },
  /** Человек без зелёного экрана (MK-10). matte: файл с силуэтом, from: с какой секунды исходника он начинается. */
  removeBackground: { group: 'key', params: { matte: { type: 'image', value: '' }, from: n(0, 1e6, 0), shift: pct(0, 100, -100), softness: pct(0), clean: pct(40), show: bool(false) } },
  lumaKey: { group: 'key', params: { threshold: pct(20), softness: pct(10), invert: bool(false), matte: bool(false) } },
  // генерация: рисуется поверх клипа, на слое коррекции работает сама по себе
  fill: { group: 'generate', params: { color: color('#1e6fff'), opacity: pct(100) } },
  gradient: { group: 'generate', params: { kind: choice('linear', 'linear', 'radial'), start: color('#ff5f6d'), end: color('#3a1c71'), angle: deg(90), size: pct(100, 300, 1), center, opacity: pct(100) } },
  grid: { group: 'generate', params: { size: n(0.5, 100, 10, 0.5, '%'), width: n(0.02, 10, 0.2, 0.02, '%'), angle: deg(0), color: color('#ffffff'), opacity: pct(60), center } },
  fractal: { group: 'generate', animated: true, params: { size: n(1, 200, 40, 1, '%'), contrast: pct(100, 400), speed: n(0, 10, 1, 0.1), dark: color('#000000'), light: color('#ffffff'), opacity: pct(100) } },
  particles: { group: 'generate', animated: true, params: { count: pct(40), size: n(0.05, 10, 0.8, 0.05, '%'), spread: pct(60), speed: n(0, 100, 10, 0.5, '%'), angle: deg(90), sway: pct(40), softness: pct(50), twinkle: pct(30), color: color('#ffffff'), opacity: pct(80) } },
  timer: { group: 'generate', animated: true, clock: true, params: { mode: choice('count', 'count', 'countdown'), begin: n(0, 359_999, 0, 1), format: choice('ms', 'ms', 'hms', 'tenths'), position: center, size: n(1, 100, 12, 0.5, '%'), color: color('#ffffff'), plate: pct(0), opacity: pct(100) } },
  timecode: { group: 'generate', animated: true, clock: true, params: { clock: choice('sequence', 'sequence', 'clip', 'source'), position: { type: 'point', value: { x: 0.5, y: 0.92 } }, size: n(1, 100, 5, 0.5, '%'), color: color('#ffffff'), plate: pct(60), opacity: pct(100) } },
  // ремонт
  denoise: { group: 'repair', fine: true, params: { temporal: pct(60), spatial: pct(30), frames: n(1, 6, 3, 1), detail: pct(20) }, history: (v) => (v('temporal') > 0 ? past(v('frames'), 1) : []) },
  deinterlace: { group: 'repair', params: { field: choice('top', 'top', 'bottom'), threshold: pct(4, 50) } },
  deband: { group: 'repair', animated: true, params: { strength: pct(50), radius: n(0.1, 10, 2, 0.1, '%'), grain: pct(20) } },
  deflicker: { group: 'repair', params: { strength: pct(80), frames: n(2, 10, 6, 1), bars: bool(true) }, history: (v) => past(v('frames'), 1) },
} as const satisfies Record<string, EffectDef>;

export type EffectType = keyof typeof defs;
export const EFFECTS: Record<EffectType, EffectDef> = defs;
export const EFFECT_TYPES = Object.keys(defs) as EffectType[];
/** null: эффект из новой версии. Он хранится как есть и не рисуется. */
export const effectDef = (type: string): EffectDef | null => (Object.hasOwn(EFFECTS, type) ? EFFECTS[type as EffectType] : isSoundEffect(type) ? SOUND_EFFECTS[type] : null);

/** Параметры масок. Координаты в долях клипа. */
export const MASK_PARAMS = {
  rectangle: { x: 0.5, y: 0.5, width: 0.5, height: 0.5, rotation: 0, radius: 0 },
  ellipse: { x: 0.5, y: 0.5, width: 0.5, height: 0.5, rotation: 0 },
  linear: { x: 0.5, y: 0.5, rotation: 0 },
  path: {},
} as const;
export type MaskKind = keyof typeof MASK_PARAMS;
export const MASK_KINDS = Object.keys(MASK_PARAMS) as MaskKind[];
