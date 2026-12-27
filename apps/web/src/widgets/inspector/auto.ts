import type { Item } from '@editor/schema';
import { pixelsOf, takeFrame, type EditorSession } from '@/features/editor';
import { autoColor } from './auto-color.mjs';

/** Берёт текущий кадр клипа с эффектами, что стоят выше, и подбирает ползунки основной коррекции. */
export async function measureColor(s: EditorSession, item: Item, before: number): Promise<ReturnType<typeof autoColor> | null> {
  try {
    return autoColor(pixelsOf(await takeFrame(s, { width: 320, only: { item, effects: (e) => e.slice(0, before) } })));
  } catch (e) {
    console.error(e);
    return null;
  }
}
