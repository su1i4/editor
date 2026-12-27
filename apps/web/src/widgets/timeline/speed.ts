import { valueAt, type Item, type Sequence, type Tick, type Transition } from '@editor/schema';
import type { Row } from './geometry';

/** Скорость на клипе рисуем в логарифме: 100% посередине, 1000% сверху, 10% снизу, стоп у самого дна. */
const pad = 6;
const label = (h: number) => (h >= 40 ? 17 : 0);
export const speedY = (row: Row, v: number): number => {
  const [top, h] = [row.top + label(row.height) + pad, row.height - label(row.height) - pad * 2];
  const x = v <= 0.05 ? 1 : 0.5 - Math.log10(v) / 2;
  return top + Math.min(1, Math.max(0, x)) * h;
};
export function speedAtY(row: Row, y: number): number {
  const [top, h] = [row.top + label(row.height) + pad, row.height - label(row.height) - pad * 2];
  const x = (y - top) / h;
  if (x >= 0.98) return 0;
  const v = 10 ** ((0.5 - Math.max(0, x)) * 2);
  // Ровная скорость попадается сама.
  return Math.abs(v - 1) < 0.06 ? 1 : Math.round(v * 100) / 100;
}
export const speedNow = (i: Item, t: Tick): number => valueAt(i.time.curve, t);
/** Показывать ли кривую: у клипа должно быть своё время. */
export const hasSpeed = (i: Item): boolean => i.kind === 'media' && !!i.mediaRefId;

/** Переходы лежат в нижней половине дорожки, чтобы верхняя осталась краям клипов. */
export const crossBox = (row: Row): { top: number; height: number } => ({ top: row.top + Math.round(row.height * 0.42), height: Math.floor(row.height * 0.58) });
export function transitionAt(s: Sequence, row: Row, at: Tick, y: number): Transition | null {
  const b = crossBox(row);
  if (y < b.top || y > b.top + b.height) return null;
  return Object.values(s.transitions).find((t) => t.trackId === row.track.id && at >= t.start && at <= t.start + t.duration) ?? null;
}
