/** Время хранится целыми тиками (ТЗ, 19.1). Секунды появляются только на границе с Web API. */
export type Tick = number;
export type Rational = { num: number; den: number };

export const TICKS_PER_SECOND = 240_000;

export const secondsToTicks = (s: number): Tick => Math.round(s * TICKS_PER_SECOND);
export const ticksToSeconds = (t: Tick): number => t / TICKS_PER_SECOND;
export const frameDuration = (fps: Rational): Tick => (TICKS_PER_SECOND * fps.den) / fps.num;
export const tickToFrame = (t: Tick, fps: Rational): number => Math.floor(t / frameDuration(fps));
export const frameToTick = (f: number, fps: Rational): Tick => f * frameDuration(fps);

/**
 * Контейнеры округляют метки кадров до своей шкалы, поэтому кадр может «начаться»
 * на доли миллисекунды позже границы. Допуск один и тот же в превью и экспорте.
 */
export const SOURCE_EPSILON = 0.0005;

export function formatTimecode(t: Tick, fps: Rational): string {
  const total = tickToFrame(t, fps);
  const base = Math.round(fps.num / fps.den);
  const p = (n: number) => String(n).padStart(2, '0');
  const s = Math.floor(total / base);
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(total % base)}`;
}
