import { defaultGraphic, defaultStyle, defaultText, loopAnim, presetAnim, solid, type Graphic, type TextBlock, type TextStyle } from '@editor/schema';

/** Готовые титры (TX-01). Текст берётся из перевода, место считается от кадра. */
export type TitlePreset = { text: (content: string) => TextBlock; graphic: Graphic; x?: number; y?: number };
const make = (style: Partial<TextStyle>, graphic: Partial<Graphic> = {}, place: { x?: number; y?: number } = {}, block: Partial<TextBlock> = {}): TitlePreset => ({
  text: (content) => defaultText(content, { style: defaultStyle(style), ...block }), graphic: defaultGraphic(graphic), ...place,
});
const soft = { type: 'shadow', color: '#000000', opacity: 0.55, distance: 0.4, angle: 45, blur: 1.4, spread: 0 } as const;
const stroke = (color: string, width: number) => ({ type: 'stroke' as const, width, paint: solid(color), opacity: 1 });

export const TITLES = {
  plain: make({ size: 8, weight: 600 }, { decor: [soft] }),
  heading: make({ size: 15, weight: 900, tracking: -10 }, { decor: [soft], anim: { in: presetAnim('riseWords'), out: presetAnim('fade') } }),
  lower: make({ size: 5, weight: 600 }, { plate: { paint: solid('#101010'), opacity: 0.85, padX: 2.2, padY: 1.1, radius: 0.6, mode: 'lines' }, anim: { in: presetAnim('wipeRight'), out: presetAnim('wipeRight') } }, { x: 0.27, y: 0.82 }, { align: 'left', leading: 1.45 }),
  bright: make({ size: 6.5, weight: 800, fill: solid('#101010') }, { plate: { paint: solid('#f0c23c'), opacity: 1, padX: 2, padY: 0.9, radius: 0.8, mode: 'lines' }, anim: { in: presetAnim('popWords') } }, { y: 0.75 }, { leading: 1.45 }),
  outline: make({ font: 'g:oswald', size: 13, weight: 700, case: 'upper' }, { decor: [stroke('#101010', 0.7), stroke('#e2574c', 0.6)], anim: { in: presetAnim('slam') } }),
  gradient: make({ size: 16, weight: 900, fill: { type: 'linear', angle: 90, stops: [{ at: 0, color: '#ffffff' }, { at: 1, color: '#7fb2ff' }] } }, { decor: [soft], anim: { in: presetAnim('blurWords'), out: presetAnim('blurIn') } }),
  neon: make({ font: 'g:comfortaa', size: 12, weight: 500, fill: solid('#fff3fb') }, { decor: [{ type: 'shadow', color: '#ff3fa4', opacity: 0.9, distance: 0, angle: 0, blur: 1.2, spread: 0.15 }, { type: 'shadow', color: '#ff3fa4', opacity: 0.6, distance: 0, angle: 0, blur: 5, spread: 0.4 }], anim: { in: presetAnim('fadeLetters'), loop: { ...loopAnim('breathe'), strength: 0.35 } } }),
  typed: make({ font: 'g:firacode', size: 6, weight: 500, fill: solid('#b8f5c0') }, { plate: { paint: solid('#0d1410'), opacity: 0.9, padX: 2.5, padY: 1.8, radius: 0.8, mode: 'block' }, anim: { in: { ...presetAnim('typewriter'), duration: 480_000 } } }, {}, { align: 'left', leading: 1.3 }),
  quote: make({ font: 'g:lora', size: 7.5, weight: 500, italic: true }, { decor: [soft], anim: { in: presetAnim('fadeLines'), out: presetAnim('fade') } }, {}, { leading: 1.35 }),
  hand: make({ font: 'g:caveat', size: 14, weight: 700 }, { decor: [soft], anim: { in: presetAnim('riseLetters') } }),
  cutout: make({ size: 40, weight: 900, case: 'upper', tracking: -15 }, { knockout: true, anim: { in: presetAnim('zoomOut') } }),
  wave: make({ size: 11, weight: 800, fill: solid('#ffe08a') }, { decor: [stroke('#5a2a10', 0.6)], anim: { in: presetAnim('popLetters'), loop: loopAnim('waveLetters') } }),
} as const satisfies Record<string, TitlePreset>;
export type TitleKey = keyof typeof TITLES;
export const TITLE_KEYS = Object.keys(TITLES) as TitleKey[];
