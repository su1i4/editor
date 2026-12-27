import type { Steady } from './vision/steady.ts';
import type { Mix } from './dsp/mix.ts';
import type { Work } from './dsp/chain.ts';
import { sourceOffset, ticksToSeconds, type Animatable, type Effect, type FadeShape, type Item, type Mask, type Motion, type Rational, type SpeedCurve, type Tick, type Graphic, type Shape, type TextBlock } from '@editor/schema';

export type ColorSettings = {
  exposure: number; // ступени, -3..3
  contrast: number; // 0..2, 1 = без изменений
  saturation: number; // 0..2, 1 = без изменений
  temperature: number; // -1..1
};

/** Отрезок исходника на таймлайне. */
export type Span = {
  id: string;
  /** Какой файл. По умолчанию совпадает с id. */
  sourceId?: string;
  start: Tick;
  duration: Tick;
  sourceIn: Tick;
  speed?: number;
  reverse?: boolean;
  /** Скорость с ключами. Есть она, значит speed не нужен. */
  curve?: SpeedCurve;
  /** Длина исходника. За ней повторяется крайний кадр. */
  limit?: Tick;
  /** Сколько клип виден до своего начала и после конца: это нужно переходам. */
  pad?: { head: Tick; tail: Tick };
};

/** Переход на краю клипа. Один и тот же объект стоит у обоих соседей. */
export type Crossing = {
  id: string;
  type: string;
  start: Tick;
  duration: Tick;
  seed: number;
  params: Record<string, Animatable>;
  /** С обеих сторон есть клипы. Иначе картинка появляется из пустоты или уходит в неё. */
  both: boolean;
  /** Файл с картой для шторки по картинке. */
  map?: string;
};
/** in: клип появляется, out: клип уходит. */
export type Crossings = { in?: Crossing; out?: Crossing };

/** Всё, что с клипом сделали в панели «Свойства». Ключи считаются от начала клипа. */
export type Look = {
  kind: 'media' | 'adjustment' | 'graphic';
  motion: Motion;
  opacity: Animatable<number>;
  blend: Item['blend'];
  effects: Effect[];
  masks: Mask[];
  /** Форму задаёт дорожка с этим номером (CL-09). */
  matte?: { lane: number; by: 'alpha' | 'luma'; inverted: boolean };
};

/** Титр, фигура или субтитр: рисуем сами, файла нет. */
export type Art = {
  text?: TextBlock;
  shape?: Shape;
  graphic: Graphic;
  /** Субтитр прижат к краю кадра. margin в процентах высоты. */
  dock?: { side: 'top' | 'center' | 'bottom'; margin: number };
  /** Караоке (TX-23): слово, которое звучит, рисуется из lit. words: время слов от начала слоя, scale: насколько оно крупнее. */
  spell?: { words: readonly (readonly [Tick, Tick])[]; lit: Art; scale: number };
  /** Слова рисуются по отдельности: у lit, чтобы показать одно из них. */
  byWord?: boolean;
  /** Плашка под каждым словом. Её видно только в lit. */
  chip?: { color: string; padX: number; padY: number; radius: number };
};

export type Layer = Span & {
  art?: Art;
  /** Есть у клипов проекта. Без него действуют простые x, y, scale ниже. */
  look?: Look;
  cross?: Crossings;
  /** Поправки стабилизации по кадрам файла (CL-07). */
  steady?: Steady;
  /** Силуэт к слою, чей номер в id до решётки: сам в кадр не рисуется (MK-10). */
  helper?: boolean;
  /** Дорожка скрыта и нужна только как форма для другой. */
  veiled?: boolean;
  /** Что показывать между кадрами исходника: смесь соседних или дорисованный кадр (CL-06). */
  smooth?: 'blend' | 'flow';
  name: string;
  /** Номер видеодорожки снизу вверх. На одной дорожке слои не пересекаются. */
  lane?: number;
  /** Центр в долях кадра: 0.5, 0.5 = середина. */
  x: number;
  y: number;
  /** 1 = вписан в кадр целиком. */
  scale: number;
  opacity: number;
  volume: number;
  color: ColorSettings;
};

export type AudioClip = Span & {
  /** Дорожка: по ней микшер находит свою полосу. */
  track?: string;
  gain: number; fadeIn: Tick; fadeOut: Tick; cross?: Crossings; keepPitch?: boolean;
  fadeInShape?: FadeShape; fadeOutShape?: FadeShape;
  /** Полутоны, 0 или нет: как в файле. */
  pitch?: number;
  /** Эффекты, каналы, панорама и громкость по ключам. Нет: клип играет как есть. */
  work?: Work;
};

export type Scene = {
  width: number;
  height: number;
  fps: Rational;
  duration: Tick;
  /** Снизу вверх. */
  layers: Layer[];
  /** Звук секвенции. Без него играет звук самих слоёв. */
  audio?: AudioClip[];
  /** Есть, если звуку нужен микшер: ручки, эффекты дорожек, субмиксы, 5.1. */
  mix?: Mix;
};

export const NEUTRAL_COLOR: ColorSettings = { exposure: 0, contrast: 1, saturation: 1, temperature: 0 };

/** Нужен ли слою файл: у титров и слоёв коррекции его нет. */
export const hasSource = (l: Layer): boolean => !l.look || l.look.kind === 'media';
export const matteId = (id: string): string => `${id}#matte`;
/** Слой коррекции берёт картинку снизу. */
export const isAdjustment = (l: Layer): boolean => l.look?.kind === 'adjustment';

export const sourceOfSpan = (s: Span): string => s.sourceId ?? s.id;

export const shownFrom = (s: Span): Tick => s.start - (s.pad?.head ?? 0);
export const shownTo = (s: Span): Tick => s.start + s.duration + (s.pad?.tail ?? 0);
/** Место в исходнике относительно sourceIn. */
export const offsetOf = (s: Span, t: number): number => (s.curve ? sourceOffset(s.curve, t) : t * (s.speed ?? 1));
/** Переход, который идёт на этом клипе прямо сейчас. */
export function crossingAt(l: { cross?: Crossings }, tick: Tick): { c: Crossing; role: 'in' | 'out' } | null {
  for (const role of ['in', 'out'] as const) {
    const c = l.cross?.[role];
    if (c && tick >= c.start && tick < c.start + c.duration) return { c, role };
  }
  return null;
}

/** Время внутри исходника для тика секвенции или null, если отрезка в этот момент нет. */
export function sourceTickAt(s: Span, tick: Tick): Tick | null {
  if (tick < shownFrom(s) || tick >= shownTo(s)) return null;
  const inside = offsetOf(s, tick - s.start);
  const at = s.reverse ? s.sourceIn + offsetOf(s, s.duration) - inside - 1 : s.sourceIn + inside;
  return s.limit === undefined ? at : Math.min(s.limit - 1, Math.max(0, at));
}

/** Второй кадр для смешивания. weight null: вес зависит от того, насколько далеко ушёл первый кадр. */
export function smoothAt(l: Layer, tick: Tick, frame: Tick, step: number): { seconds: number; weight: number | null; flow: boolean } | null {
  if (!l.smooth || !step) return null;
  const a = sourceTickAt(l, tick);
  if (a === null) return null;
  const moved = Math.abs(offsetOf(l, tick - l.start + frame) - offsetOf(l, tick - l.start));
  if (moved < 1) return null;
  // Ускорение: кадр накрывает кусок исходника, берём его начало и середину. Замедление: этот кадр и следующий.
  const [seconds, weight] = moved > frame * 1.01 ? [ticksToSeconds(a + moved / 2), 0.5] : [ticksToSeconds(a) + step, null];
  return l.limit !== undefined && seconds > ticksToSeconds(l.limit) ? null : { seconds, weight, flow: l.smooth === 'flow' && weight === null };
}

/** Какие файлы нужны звуку: сами клипы и импульсы комнат. */
export const impulsesOf = (clips: readonly AudioClip[]): string[] =>
  [...new Set(clips.flatMap((c) => c.work?.effects.flatMap((e) => (e.type === 'impulse' && e.params.space?.value === 'file' && e.params.file?.value ? [String(e.params.file.value)] : [])) ?? []))];

/** То же вместе с эффектами на полосах микшера. */
export const impulsesOfScene = (scene: Scene): string[] => {
  const m = scene.mix;
  const strips = m ? [...m.tracks, ...m.buses, m.master].map((s) => ({ work: { effects: s.effects, pan: { value: 0 } } }) as unknown as AudioClip) : [];
  return impulsesOf([...audioOf(scene), ...strips]);
};

export const audioOf = (scene: Scene): AudioClip[] =>
  scene.audio ?? scene.layers.map((l) => ({ ...l, gain: l.volume, fadeIn: 0, fadeOut: 0 }));

/** Находит видимые слои, не перебирая тысячи клипов на каждом кадре. */
export class LayerIndex {
  private readonly lanes: Layer[][];
  constructor(scene: Scene) {
    const lanes = new Map<number, Layer[]>();
    scene.layers.forEach((l, i) => {
      const lane = l.lane ?? i;
      const list = lanes.get(lane);
      if (list) list.push(l);
      else lanes.set(lane, [l]);
    });
    this.lanes = [...lanes.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list.sort((a, b) => shownFrom(a) - shownFrom(b)));
  }

  private static last(list: Layer[], tick: Tick): number {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (shownFrom(list[mid]) <= tick) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  at(tick: Tick): Layer[] {
    const out: Layer[] = [];
    for (const list of this.lanes) {
      // Под переходом на одной дорожке видны два клипа: уходящий и приходящий.
      const i = LayerIndex.last(list, tick);
      for (const l of [list[i - 1], list[i]]) if (l && tick < shownTo(l)) out.push(l);
    }
    return out;
  }

  /** Слои, которые начнутся в ближайшее время: их декодеры запускаем заранее. */
  soon(tick: Tick, within: Tick): Layer[] {
    const out: Layer[] = [];
    for (const list of this.lanes) {
      const l = list[LayerIndex.last(list, tick) + 1];
      if (l && shownFrom(l) <= tick + within) out.push(l);
    }
    return out;
  }
}
