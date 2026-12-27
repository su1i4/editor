import { compileSequence, runJob } from '@editor/engine';
import type { Effect, Item, Tick } from '@editor/schema';
import type { EditorSession } from './session';

/**
 * Кадр программы или одного клипа в маленьком размере. Рисует его тот же движок, что и экспорт.
 * only: клип и какие его эффекты оставить.
 */
export async function takeFrame(s: EditorSession, o: { width: number; only?: { item: Item; effects: (e: Effect[]) => Effect[] } }): Promise<OffscreenCanvas> {
  const scene = compileSequence(s.doc.document, s.sequence, { captions: false });
  let { layers } = scene;
  let tick: Tick = s.frame;
  if (o.only) {
    const { item, effects } = o.only;
    const layer = scene.layers.find((l) => l.id === item.id);
    if (!layer?.look) throw new Error('клипа нет в кадре');
    layers = [{ ...layer, look: { ...layer.look, effects: effects(layer.look.effects), blend: 'normal', opacity: { value: 1 } } }];
    tick = Math.min(item.start + item.duration - s.step, Math.max(item.start, tick));
  }
  await s.ready();
  const width = Math.min(o.width, scene.width);
  const height = Math.max(2, Math.round((width * scene.height) / scene.width / 2) * 2);
  const r = await runJob({ type: 'still', scene: { ...scene, width, height, layers }, tick, sources: s.specs(), luts: s.lutTables(), fonts: s.fontBytes(), forceCopy: s.program?.forceCopy ?? false });
  const bitmap = await createImageBitmap(new Blob([r.buffer], { type: r.mime }));
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}
export const pixelsOf = (c: OffscreenCanvas): Uint8ClampedArray => c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
