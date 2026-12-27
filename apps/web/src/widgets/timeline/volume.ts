import { valueAt, type Item, type Tick } from '@editor/schema';
import type { Row } from './geometry';

/** Громкость на клипе: сверху +12 дБ, посередине без изменений, снизу тишина. */
const pad = 4;
const label = (h: number) => (h >= 40 ? 17 : 0);
const box = (row: Row) => ({ top: row.top + label(row.height) + pad, height: row.height - label(row.height) - pad * 2 });
export const gainY = (row: Row, gain: number): number => { const b = box(row); return b.top + (1 - Math.min(1, Math.sqrt(gain / 4))) * b.height; };
export function gainAtY(row: Row, y: number): number {
  const b = box(row);
  const x = Math.min(1, Math.max(0, 1 - (y - b.top) / b.height));
  const g = x * x * 4;
  return Math.abs(20 * Math.log10(Math.max(1e-6, g))) < 0.6 ? 1 : g;
}
export const gainNow = (i: Item, t: Tick): number => valueAt(i.audio!.gain, t);
/** Ручка затухания: точка на верхнем крае звука. */
export const fadeY = (row: Row): number => box(row).top;
