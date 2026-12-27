import { type ParamDef } from './effects.js';

/** Каталог переходов, раздел 10.3 ТЗ. Шейдеры лежат в engine/src/effects/transitions.ts. */
export const TRANSITION_GROUPS = ['dissolve', 'move', 'wipe', 'look', 'sound'] as const;
export type TransitionGroup = (typeof TRANSITION_GROUPS)[number];
export type TransitionDef = { group: TransitionGroup; params: Record<string, ParamDef> };

const n = (min: number, max: number, value: number, step = 1, unit?: '%' | '°'): ParamDef => ({ type: 'number', min, max, value, step, ...(unit ? { unit } : {}) });
const choice = (value: string, ...options: string[]): ParamDef => ({ type: 'choice', value, options });
const color = (value: string): ParamDef => ({ type: 'color', value });
const center: ParamDef = { type: 'point', value: { x: 0.5, y: 0.5 } };
const side = choice('left', 'left', 'right', 'up', 'down');
const turn = choice('cw', 'cw', 'ccw');
const soft = (v: number) => n(0, 100, v, 1, '%');

const defs = {
  cross: { group: 'dissolve', params: {} },
  film: { group: 'dissolve', params: {} },
  dipBlack: { group: 'dissolve', params: {} },
  dipWhite: { group: 'dissolve', params: {} },
  additive: { group: 'dissolve', params: {} },

  push: { group: 'move', params: { side } },
  slide: { group: 'move', params: { side } },
  whip: { group: 'move', params: { side, blur: n(0, 100, 60, 1, '%') } },
  zoomIn: { group: 'move', params: { center, blur: n(0, 100, 40, 1, '%') } },
  zoomOut: { group: 'move', params: { center, blur: n(0, 100, 40, 1, '%') } },
  spin: { group: 'move', params: { turn, blur: n(0, 100, 40, 1, '%') } },

  wipe: { group: 'wipe', params: { angle: n(-180, 180, 0, 1, '°'), softness: soft(5) } },
  radialWipe: { group: 'wipe', params: { corner: choice('topLeft', 'topLeft', 'topRight', 'bottomRight', 'bottomLeft'), softness: soft(3) } },
  clock: { group: 'wipe', params: { turn, center, softness: soft(2) } },
  blinds: { group: 'wipe', params: { count: n(1, 60, 12), angle: n(-180, 180, 0, 1, '°'), softness: soft(5) } },
  iris: { group: 'wipe', params: { shape: choice('circle', 'circle', 'diamond', 'box', 'star'), center, softness: soft(3) } },
  gradient: { group: 'wipe', params: { pattern: choice('clouds', 'clouds', 'diagonal', 'rings', 'spots', 'image'), image: { type: 'image', value: '' }, softness: soft(20) } },

  glitch: { group: 'look', params: { strength: n(0, 100, 60, 1, '%') } },
  filmBurn: { group: 'look', params: { color: color('#ff7a1a'), strength: n(0, 200, 100, 1, '%') } },
  blur: { group: 'look', params: { radius: n(0, 20, 6, 0.1, '%') } },
  pixels: { group: 'look', params: { size: n(1, 40, 12, 0.5, '%') } },
  warp: { group: 'look', params: { strength: n(0, 100, 40, 1, '%'), size: n(5, 100, 35, 1, '%') } },
  ink: { group: 'look', params: { size: n(5, 100, 45, 1, '%'), softness: soft(6) } },
  page: { group: 'look', params: { side, radius: n(3, 40, 12, 1, '%') } },

  constantPower: { group: 'sound', params: {} },
  constantGain: { group: 'sound', params: {} },
  exponential: { group: 'sound', params: {} },
} as const satisfies Record<string, TransitionDef>;

export type TransitionType = keyof typeof defs;
export const TRANSITIONS: Record<TransitionType, TransitionDef> = defs;
export const TRANSITION_TYPES = Object.keys(defs) as TransitionType[];
export const VIDEO_TRANSITIONS = TRANSITION_TYPES.filter((t) => TRANSITIONS[t].group !== 'sound');
export const SOUND_TRANSITIONS = TRANSITION_TYPES.filter((t) => TRANSITIONS[t].group === 'sound');
export const transitionDef = (type: string): TransitionDef | null => (Object.hasOwn(defs, type) ? TRANSITIONS[type as TransitionType] : null);
/** center: склейка посередине. start: переход начинается на склейке. end: на ней кончается. */
export const TRANSITION_ALIGNS = ['center', 'start', 'end'] as const;
export type TransitionAlign = (typeof TRANSITION_ALIGNS)[number];

/** Громкость уходящего (gone) и приходящего звука. x: ход перехода 0..1. */
export function crossfade(type: string, x: number, incoming: boolean): number {
  const p = incoming ? x : 1 - x;
  if (type === 'constantGain') return p;
  if (type === 'exponential') return p <= 0 ? 0 : p >= 1 ? 1 : 10 ** ((p - 1) * 2) * (1 - (1 - p) ** 8);
  return Math.sin((p * Math.PI) / 2);
}
