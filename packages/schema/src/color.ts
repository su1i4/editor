import type { AssetMeta } from './media.js';

/** Чем можно заменить цветовую метку файла (CC-02). HDR и log появятся позже. */
export const COLOR_TAGS = ['bt709', 'bt709-full', 'bt601', 'bt601-full', 'bt2020'] as const;
export type ColorTag = (typeof COLOR_TAGS)[number];

const KR: Record<string, [number, number]> = { bt709: [0.2126, 0.0722], bt601: [0.299, 0.114], bt2020: [0.2627, 0.0593] };
type M = number[]; // 3×4 по строкам: множители и сдвиг

/** Из Y'CbCr, записанного в файле (0..1), в R'G'B'. */
function decode(tag: string): M {
  const [name, range] = tag.split('-');
  const [kr, kb] = KR[name!]!;
  const kg = 1 - kr - kb;
  const full = range === 'full';
  const [ys, y0, cs] = full ? [1, 0, 1] : [255 / 219, 16 / 255, 255 / 224];
  const [r, g1, g2, b] = [2 * (1 - kr) * cs, (-2 * kb * (1 - kb) * cs) / kg, (-2 * kr * (1 - kr) * cs) / kg, 2 * (1 - kb) * cs];
  const c0 = 128 / 255;
  return [ys, 0, r, -ys * y0 - r * c0, ys, g1, g2, -ys * y0 - (g1 + g2) * c0, ys, b, 0, -ys * y0 - b * c0];
}
function invert(m: M): M {
  const [a, b, c, x, d, e, f, y, g, h, i, z] = m as [number, number, number, number, number, number, number, number, number, number, number, number];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const n = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((v) => v / det) as [number, number, number, number, number, number, number, number, number];
  return [n[0], n[1], n[2], -(n[0] * x + n[1] * y + n[2] * z), n[3], n[4], n[5], -(n[3] * x + n[4] * y + n[5] * z), n[6], n[7], n[8], -(n[6] * x + n[7] * y + n[8] * z)];
}
const multiply = (a: M, b: M): M => [0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((c) => a[r * 4]! * b[c]! + a[r * 4 + 1]! * b[4 + c]! + a[r * 4 + 2]! * b[8 + c]! + (c === 3 ? a[r * 4 + 3]! : 0)));

type VideoMeta = NonNullable<AssetMeta['video']>;
/** Как читают файл, у которого меток нет: мелкое видео как SD, остальное как HD. Так же делают браузеры, и так же строится прокси. */
export const guessTag = (v: Pick<VideoMeta, 'width' | 'height'>): ColorTag => (Math.min(v.width, v.height) < 720 && Math.max(v.width, v.height) < 1280 ? 'bt601' : 'bt709');
/** Какая метка действует сейчас. */
export function tagOf(v: Pick<VideoMeta, 'width' | 'height' | 'matrix' | 'range'>): ColorTag {
  const m = v.matrix ?? '';
  const name = m === 'bt709' ? 'bt709' : m.startsWith('bt2020') ? 'bt2020' : ['smpte170m', 'bt470bg', 'smpte240m', 'fcc'].includes(m) ? 'bt601' : guessTag(v);
  return (v.range === 'full' && name !== 'bt2020' ? `${name}-full` : name) as ColorTag;
}
export const isColorTag = (x: unknown): x is ColorTag => COLOR_TAGS.includes(x as ColorTag);

/** Поправка, которая перечитывает уже готовые R'G'B' так, будто у файла стояла другая метка. null: менять нечего. */
export function colorFix(v: VideoMeta | undefined, wanted: string | undefined): number[] | null {
  if (!v || v.hdr || !isColorTag(wanted)) return null;
  const now = tagOf(v);
  return now === wanted ? null : multiply(decode(wanted), invert(decode(now)));
}
