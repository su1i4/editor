import { fontKeys } from '@editor/schema';
import type { Art, Scene } from '../scene';
import { FontBook, type FontBytes } from './fonts';

/** Книга шрифтов для сцены. null: текста в ней нет. */
export async function bookFor(scene: Scene, fonts: FontBytes | undefined): Promise<FontBook | null> {
  if (!scene.layers.some((l) => l.art?.text)) return null;
  const book = await FontBook.open();
  for (const [key, bytes] of Object.entries(fonts ?? {})) book.add(key, bytes);
  return book;
}

/** Картинка титра: не меньше кадра, чтобы сдвиги и точка опоры считались от кадра, и не меньше самого текста. */
export const artSize = (box: { x: number; y: number; width: number; height: number }, scene: { width: number; height: number }) => {
  const room = scene.height / 5;
  return { width: Math.max(scene.width, 2 * Math.max(-box.x, box.x + box.width) + room), height: Math.max(scene.height, 2 * Math.max(-box.y, box.y + box.height) + room) };
};
/** Где стоит титр внутри своей картинки, от её середины: для рамки на экране. */
export function artBox(art: Pick<Art, 'text' | 'shape'>, book: FontBook | null, scene: { height: number }): { box: { x: number; y: number; width: number; height: number }; layout: Layout | null } | null {
  const unit = scene.height / 100;
  if (art.shape) return { box: shapePath(art.shape, unit).box, layout: null };
  if (!art.text || !book) return null;
  const layout = layoutText(art.text, book, unit);
  return { box: { x: layout.left, y: layout.top, width: layout.width, height: layout.height }, layout };
}

export { FontBook, type FontBytes } from './fonts';
import { layoutText, type Layout } from './layout';
export { layoutText, type Layout };
import { shapePath } from './shape';
export { shapePath };

/** Файлы шрифтов, без которых сцену правильно не нарисовать. */
export const fontsOf = (scene: Scene): string[] => [...new Set(scene.layers.flatMap((l) => (l.art?.text ? fontKeys(l.art.text) : [])))];
/** Каких шрифтов не дали. */
export const missingFonts = (scene: Scene, fonts: FontBytes | undefined): string[] => fontsOf(scene).filter((k) => !fonts?.[k]);
