import type { ParamDef } from './effects.js';

/** Обработка звука (12.2). Сами фильтры лежат в engine/src/dsp. Частоты в герцах, времена в миллисекундах, уровни в децибелах. */
export const SOUND_GROUPS = ['tone', 'dynamics', 'voice', 'space', 'design'] as const;
export type SoundGroup = (typeof SOUND_GROUPS)[number];
export type SoundDef = { group: SoundGroup; params: Record<string, ParamDef> };

const n = (min: number, max: number, value: number, step: number, unit?: 'Гц' | 'дБ' | 'мс' | '%' | 'с'): ParamDef => ({ type: 'number', min, max, value, step, ...(unit ? { unit } : {}) });
const hz = (value: number, min = 20, max = 20_000) => n(min, max, value, 1, 'Гц');
const db = (min: number, max: number, value: number) => n(min, max, value, 0.1, 'дБ');
const ms = (min: number, max: number, value: number) => n(min, max, value, 0.1, 'мс');
const pct = (value: number, max = 100, min = 0) => n(min, max, value, 1, '%');
const choice = (value: string, ...options: string[]): ParamDef => ({ type: 'choice', value, options });

export const EQ_BANDS = 8;
export const EQ_TYPES = ['off', 'bell', 'lowshelf', 'highshelf', 'highpass', 'lowpass', 'notch'] as const;
export type EqType = (typeof EQ_TYPES)[number];
const START: [EqType, number][] = [['highpass', 30], ['lowshelf', 100], ['bell', 250], ['bell', 600], ['bell', 1500], ['bell', 3500], ['highshelf', 9000], ['lowpass', 18_000]];
/** Полосы хранятся обычными параметрами, поэтому у каждой есть ключи: b1type, b1freq, b1gain, b1q. */
const bands: Record<string, ParamDef> = Object.fromEntries(START.flatMap(([type, freq], i) => [
  [`b${i + 1}type`, choice(type === 'highpass' || type === 'lowpass' ? 'off' : type, ...EQ_TYPES)], [`b${i + 1}freq`, hz(freq)], [`b${i + 1}gain`, db(-24, 24, 0)], [`b${i + 1}q`, n(0.1, 18, type === 'bell' ? 1 : 0.7, 0.05)],
]));

const defs = {
  // частоты
  eq: { group: 'tone', params: bands },
  highpass: { group: 'tone', params: { freq: hz(80), slope: choice('24', '12', '24', '48') } },
  lowpass: { group: 'tone', params: { freq: hz(12_000), slope: choice('24', '12', '24', '48') } },
  notch: { group: 'tone', params: { freq: hz(1000), q: n(0.5, 60, 10, 0.1) } },
  dehum: { group: 'tone', params: { base: choice('50', '50', '60'), harmonics: n(1, 10, 5, 1), strength: pct(100) } },
  // динамика
  compressor: { group: 'dynamics', params: { threshold: db(-60, 0, -20), ratio: n(1, 20, 3, 0.1), attack: ms(0.1, 200, 10), release: ms(5, 2000, 150), knee: db(0, 24, 6), makeup: db(-12, 24, 0) } },
  limiter: { group: 'dynamics', params: { ceiling: db(-24, 0, -1), gain: db(0, 24, 0), release: ms(5, 1000, 80) } },
  gate: { group: 'dynamics', params: { threshold: db(-90, 0, -45), attack: ms(0.1, 100, 2), hold: ms(0, 1000, 80), release: ms(5, 2000, 120), range: db(-90, 0, -60) } },
  expander: { group: 'dynamics', params: { threshold: db(-80, 0, -40), ratio: n(1, 10, 2, 0.1), attack: ms(0.1, 200, 5), release: ms(5, 2000, 150), range: db(-60, 0, -24) } },
  deesser: { group: 'dynamics', params: { freq: hz(6000, 2000, 14_000), threshold: db(-60, 0, -30), strength: pct(60) } },
  /** Три полосы сжимаются порознь: бас не давит на голос. */
  multiband: { group: 'dynamics', params: { low: hz(180, 40, 1000), high: hz(3500, 1000, 12_000),
    lowThreshold: db(-60, 0, -24), lowRatio: n(1, 20, 3, 0.1), lowGain: db(-24, 24, 0), midThreshold: db(-60, 0, -24), midRatio: n(1, 20, 2.5, 0.1), midGain: db(-24, 24, 0),
    highThreshold: db(-60, 0, -28), highRatio: n(1, 20, 2.5, 0.1), highGain: db(-24, 24, 0), attack: ms(0.1, 200, 12), release: ms(5, 2000, 140) } },
  // голос
  voiceClean: { group: 'voice', params: { strength: pct(70), floor: db(-60, 0, -24), smooth: pct(50) } },
  dereverb: { group: 'voice', params: { strength: pct(60), tail: n(0.1, 3, 0.6, 0.05, 'с') } },
  enhance: { group: 'voice', params: { clarity: pct(50), warmth: pct(30), level: pct(50), deess: pct(40) } },
  // пространство
  reverb: { group: 'space', params: { size: pct(60), decay: n(0.1, 10, 1.8, 0.1, 'с'), damping: pct(45), predelay: ms(0, 200, 15), width: pct(100), mix: pct(25) } },
  impulse: { group: 'space', params: { space: choice('hall', 'room', 'hall', 'church', 'plate', 'spring', 'file'), file: { type: 'sound', value: '' }, predelay: ms(0, 200, 0), mix: pct(30) } },
  repeat: { group: 'space', params: { time: ms(20, 2000, 350), feedback: pct(40, 95), tone: hz(6000, 500, 20_000), mix: pct(35) } },
  delay: { group: 'space', params: { left: ms(0, 1000, 0), right: ms(0, 1000, 20), mix: pct(100) } },
  widen: { group: 'space', params: { width: pct(140, 200), mono: hz(120, 0, 500) } },
  // дизайн
  drive: { group: 'design', params: { drive: db(0, 40, 12), tone: hz(12_000, 500, 20_000), mix: pct(100) } },
  robot: { group: 'design', params: { freq: hz(60, 10, 1000), comb: pct(50), mix: pct(100) } },
  wobble: { group: 'design', params: { rate: n(0.05, 15, 0.8, 0.05, 'Гц'), depth: ms(0, 20, 4), mix: pct(100) } },
  noise: { group: 'design', params: { level: db(-90, 0, -48), kind: choice('white', 'white', 'pink', 'crackle') } },
} as const satisfies Record<string, SoundDef>;
export type SoundEffectType = keyof typeof defs;
export const SOUND_EFFECTS: Record<SoundEffectType, SoundDef> = defs;
/** AU-20. Для каждого типа: к какой громкости вести и какие ручки показать. Ручка это параметр обычного эффекта. */
export const SOUND_ROLES = ['speech', 'music', 'sfx', 'ambience'] as const;
export type SoundRole = (typeof SOUND_ROLES)[number];
export const ROLE_TARGET: Record<SoundRole, number> = { speech: -16, music: -20, sfx: -18, ambience: -30 };
export const ROLE_KNOBS: Record<SoundRole, readonly { knob: string; type: SoundEffectType; param: string; from: number; to: number }[]> = {
  speech: [{ knob: 'clean', type: 'voiceClean', param: 'strength', from: 0, to: 100 }, { knob: 'dry', type: 'dereverb', param: 'strength', from: 0, to: 100 }, { knob: 'clear', type: 'enhance', param: 'clarity', from: 0, to: 100 }],
  music: [{ knob: 'even', type: 'multiband', param: 'midRatio', from: 1, to: 6 }, { knob: 'wide', type: 'widen', param: 'width', from: 100, to: 200 }],
  sfx: [{ knob: 'punch', type: 'compressor', param: 'ratio', from: 1, to: 8 }, { knob: 'room', type: 'reverb', param: 'mix', from: 0, to: 60 }],
  ambience: [{ knob: 'far', type: 'lowpass', param: 'freq', from: 16_000, to: 800 }, { knob: 'wide', type: 'widen', param: 'width', from: 100, to: 200 }],
};
export const SOUND_EFFECT_TYPES = Object.keys(defs) as SoundEffectType[];
export const isSoundEffect = (type: string): type is SoundEffectType => Object.hasOwn(SOUND_EFFECTS, type);

/** Готовое звучание: набор обычных эффектов, каждый потом правится сам (раздел 12.2, «Дизайн»). */
export const SOUND_PRESETS = {
  phone: [['highpass', { freq: 400, slope: '48' }], ['lowpass', { freq: 3200, slope: '48' }], ['drive', { drive: 14, tone: 5000, mix: 50 }], ['compressor', { threshold: -24, ratio: 6, makeup: 6 }]],
  radio: [['highpass', { freq: 250, slope: '24' }], ['lowpass', { freq: 4800, slope: '24' }], ['drive', { drive: 9, tone: 6000, mix: 60 }], ['noise', { level: -46, kind: 'crackle' }], ['compressor', { threshold: -26, ratio: 5, makeup: 5 }]],
  underwater: [['lowpass', { freq: 550, slope: '24' }], ['wobble', { rate: 0.6, depth: 6, mix: 70 }], ['reverb', { size: 80, decay: 2.2, damping: 90, mix: 30 }]],
  robot: [['robot', { freq: 55, comb: 65, mix: 100 }], ['compressor', { threshold: -24, ratio: 4, makeup: 4 }]],
  nextRoom: [['lowpass', { freq: 900, slope: '24' }], ['reverb', { size: 35, decay: 0.6, damping: 70, mix: 35 }], ['widen', { width: 30, mono: 0 }]],
  voice: [['highpass', { freq: 80, slope: '24' }], ['deesser', {}], ['compressor', { threshold: -22, ratio: 3, makeup: 4 }], ['limiter', { ceiling: -1 }]],
} as const satisfies Record<string, readonly (readonly [SoundEffectType, Record<string, number | string>])[]>;
export type SoundPresetKey = keyof typeof SOUND_PRESETS;
export const SOUND_PRESET_KEYS = Object.keys(SOUND_PRESETS) as SoundPresetKey[];

// ---------- клип ----------

/** AU-02. Как нарастает звук: ровно, с постоянной мощностью, плавно с обеих сторон. */
export const FADE_SHAPES = ['linear', 'power', 'smooth'] as const;
export type FadeShape = (typeof FADE_SHAPES)[number];
export function fadeAt(shape: FadeShape | undefined, x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return shape === 'power' ? Math.sin((t * Math.PI) / 2) : shape === 'smooth' ? t * t * (3 - 2 * t) : t;
}
/** AU-03. Что взять из файла: как есть, один канал в оба уха, сумма, каналы местами. */
export const CHANNEL_MODES = ['stereo', 'mono', 'left', 'right', 'swap'] as const;
export type ChannelMode = (typeof CHANNEL_MODES)[number];
/** +24 дБ: тихую запись надо уметь дотянуть до нормы. */
export const MAX_GAIN = 16;
export const toDb = (gain: number): number => 20 * Math.log10(Math.max(1e-9, gain));
export const fromDb = (db: number): number => 10 ** (db / 20);
