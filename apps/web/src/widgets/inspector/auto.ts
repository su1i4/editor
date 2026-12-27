import { compileSequence, runJob } from '@editor/engine';
import type { Item } from '@editor/schema';
import type { EditorSession } from '@/features/editor';
import { autoColor } from './auto-color.mjs';

/** Берёт текущий кадр клипа с эффектами, что стоят выше, и подбирает ползунки основной коррекции. */
export async function measureColor(s: EditorSession, item: Item, before: number): Promise<ReturnType<typeof autoColor> | null> {
  try {
    const scene = compileSequence(s.doc.document, s.sequence);
    const layer = scene.layers.find((l) => l.id === item.id);
    if (!layer?.look) return null;
    const plain = { ...layer, look: { ...layer.look, effects: layer.look.effects.slice(0, before), blend: 'normal' as const, opacity: { value: 1 } } };
    await s.ready();
    const tick = Math.min(item.start + item.duration - s.step, Math.max(item.start, s.frame));
    const [width, height] = [320, Math.max(2, Math.round((320 * scene.height) / scene.width / 2) * 2)];
    const r = await runJob({ type: 'still', scene: { ...scene, width, height, layers: [plain] }, tick, sources: s.specs(), luts: s.lutTables(), fonts: s.fontBytes(), forceCopy: s.program?.forceCopy ?? false });
    const bitmap = await createImageBitmap(new Blob([r.buffer], { type: r.mime }));
    const g = new OffscreenCanvas(width, height).getContext('2d')!;
    g.drawImage(bitmap, 0, 0);
    bitmap.close();
    return autoColor(g.getImageData(0, 0, width, height).data);
  } catch (e) {
    console.error(e);
    return null;
  }
}
