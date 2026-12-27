import { bezier, EASINGS, type Easing } from './animate.js';
import type { Anim, AnimUnit } from './title.js';

/** Состояние одной буквы, слова, строки или всего блока в этот момент. Сдвиги в кеглях. */
export type Pose = { x: number; y: number; sx: number; sy: number; rotate: number; skew: number; alpha: number; blur: number; /** Какая часть видна: слева, сверху, справа, снизу, 0..1. */ clip: [number, number, number, number] };
export const REST: Pose = { x: 0, y: 0, sx: 1, sy: 1, rotate: 0, skew: 0, alpha: 1, blur: 0, clip: [0, 0, 1, 1] };

type From = Partial<Omit<Pose, 'clip'>> & { clip?: Pose['clip'] };
export type InPreset = { unit: AnimUnit; from: From; delay?: number; easing?: Easing | 'back' | 'bounce' | 'elastic' | 'steps'; group: 'fade' | 'move' | 'scale' | 'turn' | 'reveal' | 'play' };
/** Появления (TX-06). from: откуда часть приходит. Уход играет то же самое задом наперёд. */
export const IN_PRESETS = {
  fade: { group: 'fade', unit: 'block', from: { alpha: 0 } },
  fadeLines: { group: 'fade', unit: 'line', from: { alpha: 0 } },
  fadeWords: { group: 'fade', unit: 'word', from: { alpha: 0 } },
  fadeLetters: { group: 'fade', unit: 'letter', from: { alpha: 0 } },
  blurIn: { group: 'fade', unit: 'block', from: { alpha: 0, blur: 0.5 } },
  blurWords: { group: 'fade', unit: 'word', from: { alpha: 0, blur: 0.4 } },
  blurLetters: { group: 'fade', unit: 'letter', from: { alpha: 0, blur: 0.35 } },
  focus: { group: 'fade', unit: 'block', from: { alpha: 0, blur: 0.7, sx: 1.15, sy: 1.15 } },

  riseUp: { group: 'move', unit: 'block', from: { alpha: 0, y: 0.8 }, easing: 'easeOut' },
  dropDown: { group: 'move', unit: 'block', from: { alpha: 0, y: -0.8 }, easing: 'easeOut' },
  slideLeft: { group: 'move', unit: 'block', from: { alpha: 0, x: 2 }, easing: 'easeOut' },
  slideRight: { group: 'move', unit: 'block', from: { alpha: 0, x: -2 }, easing: 'easeOut' },
  riseLines: { group: 'move', unit: 'line', from: { alpha: 0, y: 0.7 }, easing: 'easeOut', delay: 0.4 },
  slideLines: { group: 'move', unit: 'line', from: { alpha: 0, x: -1.5 }, easing: 'easeOut', delay: 0.35 },
  riseWords: { group: 'move', unit: 'word', from: { alpha: 0, y: 0.7 }, easing: 'easeOut' },
  dropWords: { group: 'move', unit: 'word', from: { alpha: 0, y: -0.7 }, easing: 'easeOut' },
  riseLetters: { group: 'move', unit: 'letter', from: { alpha: 0, y: 0.6 }, easing: 'easeOut' },
  dropLetters: { group: 'move', unit: 'letter', from: { alpha: 0, y: -0.9 }, easing: 'bounce' },
  flyLetters: { group: 'move', unit: 'letter', from: { alpha: 0, x: 1.5, y: -0.6, rotate: 25 }, easing: 'easeOut' },
  whoosh: { group: 'move', unit: 'word', from: { alpha: 0, x: 3, blur: 0.4, skew: -20 }, easing: 'easeOut' },

  zoomIn: { group: 'scale', unit: 'block', from: { alpha: 0, sx: 0.6, sy: 0.6 }, easing: 'easeOut' },
  zoomOut: { group: 'scale', unit: 'block', from: { alpha: 0, sx: 1.6, sy: 1.6 }, easing: 'easeOut' },
  pop: { group: 'scale', unit: 'block', from: { alpha: 0, sx: 0.3, sy: 0.3 }, easing: 'back' },
  popWords: { group: 'scale', unit: 'word', from: { alpha: 0, sx: 0.2, sy: 0.2 }, easing: 'back' },
  popLetters: { group: 'scale', unit: 'letter', from: { alpha: 0, sx: 0, sy: 0 }, easing: 'back' },
  slam: { group: 'scale', unit: 'word', from: { alpha: 0, sx: 2.5, sy: 2.5, blur: 0.15 }, easing: 'easeIn' },
  stretchUp: { group: 'scale', unit: 'letter', from: { alpha: 0, sy: 0 }, easing: 'back' },
  squeeze: { group: 'scale', unit: 'letter', from: { alpha: 0, sx: 0 }, easing: 'easeOut' },
  elastic: { group: 'scale', unit: 'letter', from: { alpha: 0, sx: 0.4, sy: 0.4 }, easing: 'elastic' },

  spinIn: { group: 'turn', unit: 'block', from: { alpha: 0, rotate: -90, sx: 0.5, sy: 0.5 }, easing: 'easeOut' },
  tiltWords: { group: 'turn', unit: 'word', from: { alpha: 0, rotate: 15, y: 0.6 }, easing: 'back' },
  rollLetters: { group: 'turn', unit: 'letter', from: { alpha: 0, rotate: -120, x: -0.5 }, easing: 'easeOut' },
  swing: { group: 'turn', unit: 'letter', from: { alpha: 0, rotate: 45 }, easing: 'elastic' },
  flipLetters: { group: 'turn', unit: 'letter', from: { alpha: 0, sx: -1 }, easing: 'easeOut' },
  skewIn: { group: 'turn', unit: 'block', from: { alpha: 0, skew: -35, x: 1 }, easing: 'easeOut' },

  wipeRight: { group: 'reveal', unit: 'block', from: { clip: [0, 0, 0, 1] }, easing: 'easeInOut' },
  wipeLeft: { group: 'reveal', unit: 'block', from: { clip: [1, 0, 1, 1] }, easing: 'easeInOut' },
  wipeLines: { group: 'reveal', unit: 'line', from: { clip: [0, 0, 0, 1] }, easing: 'easeInOut', delay: 0.5 },
  curtain: { group: 'reveal', unit: 'line', from: { clip: [0.5, 0, 0.5, 1] }, easing: 'easeInOut', delay: 0.3 },
  maskUp: { group: 'reveal', unit: 'line', from: { clip: [0, 0, 1, 0], y: 1 }, easing: 'easeOut', delay: 0.4 },
  maskWords: { group: 'reveal', unit: 'word', from: { clip: [0, 0, 1, 0], y: 1 }, easing: 'easeOut' },
  maskLetters: { group: 'reveal', unit: 'letter', from: { clip: [0, 0, 1, 0], y: 1 }, easing: 'easeOut' },

  typewriter: { group: 'play', unit: 'letter', from: { alpha: 0 }, easing: 'steps', delay: 1 },
  typeWords: { group: 'play', unit: 'word', from: { alpha: 0 }, easing: 'steps', delay: 1 },
  bounceIn: { group: 'play', unit: 'block', from: { alpha: 0, y: -1.5 }, easing: 'bounce' },
  confetti: { group: 'play', unit: 'letter', from: { alpha: 0, y: 1.2, x: -0.8, rotate: 180, sx: 0.3, sy: 0.3 }, easing: 'back' },
  glide: { group: 'play', unit: 'letter', from: { alpha: 0, x: 0.8, blur: 0.2 }, easing: 'easeOut' },
} as const satisfies Record<string, InPreset>;
export type InPresetKey = keyof typeof IN_PRESETS;
export const IN_PRESET_KEYS = Object.keys(IN_PRESETS) as InPresetKey[];

type Loop = { unit: AnimUnit; delay?: number; at: (x: number, i: number) => From };
const TAU = Math.PI * 2;
const wave = (x: number) => Math.sin(x * TAU);
/** Повторы: x это доля оборота, начало и конец совпадают. */
export const LOOP_PRESETS = {
  float: { unit: 'block', at: (x) => ({ y: wave(x) * 0.12 }) },
  sway: { unit: 'block', at: (x) => ({ rotate: wave(x) * 4 }) },
  pulse: { unit: 'block', at: (x) => ({ sx: 1 + 0.05 * wave(x), sy: 1 + 0.05 * wave(x) }) },
  heartbeat: { unit: 'block', at: (x) => { const k = 1 + 0.12 * (Math.exp(-(((x - 0.12) * 14) ** 2)) + 0.7 * Math.exp(-(((x - 0.32) * 14) ** 2))); return { sx: k, sy: k }; } },
  blink: { unit: 'block', at: (x) => ({ alpha: x < 0.5 ? 1 : 0 }) },
  breathe: { unit: 'block', at: (x) => ({ alpha: 0.65 + 0.35 * Math.cos(x * TAU) }) },
  shakeLoop: { unit: 'block', at: (x) => ({ x: 0.05 * Math.sin(x * TAU * 7), y: 0.04 * Math.sin(x * TAU * 9 + 1) }) },
  waveLetters: { unit: 'letter', delay: 1, at: (x) => ({ y: wave(x) * 0.18 }) },
  waveWords: { unit: 'word', delay: 1, at: (x) => ({ y: wave(x) * 0.18 }) },
  jumpLetters: { unit: 'letter', delay: 1, at: (x) => ({ y: -0.35 * Math.max(0, Math.sin(x * TAU)) ** 2 }) },
  ripple: { unit: 'letter', delay: 1, at: (x) => ({ sx: 1 + 0.18 * wave(x), sy: 1 + 0.18 * wave(x) }) },
  dance: { unit: 'letter', delay: 0.5, at: (x, i) => ({ rotate: (i % 2 ? 1 : -1) * wave(x) * 9, y: Math.abs(wave(x)) * -0.08 }) },
  jelly: { unit: 'letter', delay: 0.6, at: (x) => ({ sx: 1 + 0.12 * wave(x), sy: 1 - 0.12 * wave(x) }) },
  flicker: { unit: 'letter', at: (x, i) => ({ alpha: Math.sin((x * 11 + i * 1.7) * TAU) > -0.75 ? 1 : 0.25 }) },
  spinLetters: { unit: 'letter', delay: 1, at: (x) => ({ sx: Math.cos(x * TAU) }) },
  rock: { unit: 'word', delay: 0.5, at: (x) => ({ rotate: wave(x) * 6 }) },
} as const satisfies Record<string, Loop>;
export type LoopPresetKey = keyof typeof LOOP_PRESETS;
export const LOOP_PRESET_KEYS = Object.keys(LOOP_PRESETS) as LoopPresetKey[];

/** Кривые, у которых мало одного Безье. */
export const ANIM_EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'strong', 'back', 'bounce', 'elastic', 'steps'] as const;
export function ease(name: string, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (name === 'back') { const c = 1.70158; return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2; }
  if (name === 'elastic') return 1 + 2 ** (-10 * x) * Math.sin(((x * 10 - 0.75) * TAU) / 3);
  if (name === 'bounce') {
    const [n, d] = [7.5625, 2.75];
    if (x < 1 / d) return n * x * x;
    if (x < 2 / d) return n * (x - 1.5 / d) ** 2 + 0.75;
    if (x < 2.5 / d) return n * (x - 2.25 / d) ** 2 + 0.9375;
    return n * (x - 2.625 / d) ** 2 + 0.984375;
  }
  if (name === 'steps') return x < 0.5 ? 0 : 1;
  const e: { interp: string; out?: { x: number; y: number }; in?: { x: number; y: number } } = EASINGS[name as Easing] ?? EASINGS.easeOut;
  return e.out && e.in ? bezier(e.out, e.in, x) : x;
}

/** Место части в очереди, 0..1. */
function queue(a: Pick<Anim, 'order'>, i: number, n: number): number {
  if (n <= 1) return 0;
  const x = i / (n - 1);
  switch (a.order) {
    case 'backward': return 1 - x;
    case 'center': return Math.abs(x - 0.5) * 2;
    case 'edges': return 1 - Math.abs(x - 0.5) * 2;
    case 'random': { const v = Math.sin(i * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); }
    default: return x;
  }
}
/** Насколько часть i уже появилась в момент t, 0..1 без кривой. */
export function progress(a: Anim, i: number, n: number, t: number): number {
  // Вся очередь укладывается в duration: чем больше задержка, тем короче ход каждой части.
  const own = a.duration / (1 + a.delay * Math.max(0, n - 1));
  const start = queue(a, i, n) * (a.duration - own);
  return Math.min(1, Math.max(0, (t - start) / own));
}

function towards(from: From, k: number, strength: number): Pose {
  const left = (1 - k) * strength;
  const mix = (v: number | undefined, rest: number) => (v === undefined ? rest : rest + (v - rest) * left);
  const c = from.clip;
  return {
    x: mix(from.x, 0), y: mix(from.y, 0), sx: mix(from.sx, 1), sy: mix(from.sy, 1), rotate: mix(from.rotate, 0), skew: mix(from.skew, 0),
    alpha: from.alpha === undefined ? 1 : Math.min(1, Math.max(0, from.alpha + (1 - from.alpha) * Math.min(1, k * 1.5))), blur: Math.max(0, mix(from.blur, 0)),
    clip: c ? (REST.clip.map((r, j) => r + (c[j]! - r) * Math.max(0, 1 - k)) as Pose['clip']) : REST.clip,
  };
}
const join = (a: Pose, b: Pose): Pose => ({
  x: a.x + b.x, y: a.y + b.y, sx: a.sx * b.sx, sy: a.sy * b.sy, rotate: a.rotate + b.rotate, skew: a.skew + b.skew, alpha: a.alpha * b.alpha, blur: Math.max(a.blur, b.blur),
  clip: [Math.max(a.clip[0], b.clip[0]), Math.max(a.clip[1], b.clip[1]), Math.min(a.clip[2], b.clip[2]), Math.min(a.clip[3], b.clip[3])],
});

/** Счётчик частей: какая это по счёту буква, слово и строка и сколько их всего. */
export type Place = Record<AnimUnit, { i: number; n: number }>;
export function poseAt(anim: { in?: Anim | undefined; out?: Anim | undefined; loop?: Anim | undefined }, at: Place, t: number, duration: number): Pose {
  let pose = REST;
  const one = (a: Anim, time: number) => {
    const p = Object.hasOwn(IN_PRESETS, a.preset) ? IN_PRESETS[a.preset as InPresetKey] : IN_PRESETS.fade;
    const { i, n } = at[a.unit];
    const x = progress(a, i, n, time);
    pose = join(pose, towards(p.from, ease(a.easing, x), a.strength));
  };
  if (anim.loop && Object.hasOwn(LOOP_PRESETS, anim.loop.preset)) {
    const a = anim.loop;
    const { i, n } = at[a.unit];
    const x = (((t / a.duration - (a.delay * queue(a, i, n))) % 1) + 1) % 1;
    const now: From = (LOOP_PRESETS[a.preset as LoopPresetKey] as Loop).at(x, i);
    const { alpha } = now;
    pose = join(pose, { ...towards(now, 0, a.strength), alpha: alpha === undefined ? 1 : Math.min(1, Math.max(0, 1 + (alpha - 1) * a.strength)) });
  }
  if (anim.in && t < anim.in.duration) one(anim.in, t);
  if (anim.out && t > duration - anim.out.duration) one(anim.out, duration - t);
  return pose;
}
export const presetAnim = (preset: InPresetKey): Anim => {
  const p: InPreset = IN_PRESETS[preset];
  return { preset, unit: p.unit, order: 'forward', duration: p.unit === 'block' ? 144_000 : 240_000, delay: p.delay ?? (p.unit === 'block' ? 0 : 0.25), easing: p.easing ?? 'easeInOut', strength: 1 };
};
export const loopAnim = (preset: LoopPresetKey): Anim => {
  const p: Loop = LOOP_PRESETS[preset];
  return { preset, unit: p.unit, order: 'forward', duration: 480_000, delay: p.delay ?? 0, easing: 'linear', strength: 1 };
};
