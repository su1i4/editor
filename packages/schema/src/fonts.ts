import { z } from 'zod';
import { FONT_FAMILIES, type FontFamily, type FontFile } from './font-catalog.js';

/** g:<семейство> из витрины или u:<id> свой шрифт пространства. */
export type FontId = string;
export const DEFAULT_FONT: FontId = 'g:golostext';
/** Одноцветные эмодзи: берутся, когда в выбранном шрифте знака нет. */
export const EMOJI_FONT: FontId = 'g:notoemoji';
export const FONT_GROUPS = ['sans', 'serif', 'display', 'hand', 'mono'] as const;
const families = new Map(FONT_FAMILIES.map((f) => [f.id, f]));
export const familyOf = (id: FontId): FontFamily | undefined => (id.startsWith('g:') ? families.get(id.slice(2)) : undefined);

/** key: какой файл открыть. synthetic: чего в шрифте нет и что рисуем сами. */
export type FontPick = { key: string; axes: Record<string, number>; slant: boolean };
/** Ближайший файл семейства и положение его осей. */
export function pickFont(id: FontId, o: { weight: number; italic: boolean; axes?: Record<string, number> | undefined }): FontPick {
  const family = familyOf(id);
  if (!family) return id.startsWith('u:') ? { key: id, axes: { wght: o.weight, ...o.axes }, slant: o.italic } : pickFont(DEFAULT_FONT, o);
  const same = family.files.filter((f) => !!f.italic === o.italic);
  const pool = same.length ? same : family.files;
  const file = pool.reduce((a, b) => (Math.abs((b.weight ?? o.weight) - o.weight) < Math.abs((a.weight ?? o.weight) - o.weight) ? b : a));
  const axes = Object.fromEntries(Object.entries(file.axes ?? {}).map(([tag, [lo, normal, hi]]) => [tag, Math.min(hi, Math.max(lo, tag === 'wght' ? o.weight : (o.axes?.[tag] ?? normal)))]));
  return { key: `${id}/${family.files.indexOf(file)}`, axes, slant: o.italic && !same.length };
}
export function catalogFile(key: string): FontFile | null {
  const m = /^g:([a-z0-9]+)\/(\d+)$/.exec(key);
  return (m && families.get(m[1]!)?.files[Number(m[2])]) || null;
}
/** Какие толщины есть у семейства. Пусто: любая от lo до hi. */
export function weightsOf(id: FontId): number[] {
  const f = familyOf(id);
  if (!f) return [100, 200, 300, 400, 500, 600, 700, 800, 900];
  const fixed = [...new Set(f.files.map((x) => x.weight).filter((x) => x !== undefined))].sort((a, b) => a - b);
  const axis = f.files[0]!.axes?.wght;
  return fixed.length ? fixed : axis ? [100, 200, 300, 400, 500, 600, 700, 800, 900].filter((w) => w >= axis[0] && w <= axis[2]) : [400];
}

// ---------- свои шрифты пространства ----------

export const MAX_FONT_BYTES = 12 * 1024 * 1024;
export const fontInfoSchema = z.object({
  id: z.string(), name: z.string(), style: z.string(), size: z.int(),
  /** Есть ли русские буквы и ң, ө, ү. Нет: в этих местах возьмётся запасной шрифт, об этом предупреждаем. */
  cyrillic: z.boolean(), kyrgyz: z.boolean(),
  axes: z.record(z.string(), z.tuple([z.number(), z.number(), z.number()])),
});
export type FontInfo = z.infer<typeof fontInfoSchema>;
