import { compileSequence, measureClips } from '@editor/engine';
import { fromDb } from '@editor/schema';
import { scaleGains } from '@editor/timeline';
import type { EditorSession } from './session';

export const NORMALIZE = { peak: [-1, -3, -6], lufs: [-14, -16, -23] } as const;

/** Подгоняет громкость клипов: по пику или по LUFS (AU-01). Меряет каждый клип вместе с его эффектами. */
export async function normalize(s: EditorSession, ids: string[], how: 'peak' | 'lufs', target: number): Promise<void> {
  await s.ready();
  const got = await measureClips(compileSequence(s.doc.document, s.sequence), ids, s.specs());
  const items = got.flatMap(({ id, lufs, peakDb }) => {
    const now = how === 'peak' ? peakDb : lufs;
    return now === null || !Number.isFinite(now) || now < -100 ? [] : [{ id, by: fromDb(target - now) }];
  });
  if (!items.length) return s.inform('silentClip');
  s.run(scaleGains, { items });
}
