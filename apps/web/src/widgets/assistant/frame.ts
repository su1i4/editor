import type { MediaRef, Shots } from '@editor/schema';
import { insertSequence, packSequence, reframe, splitAt, subjectsFor, expand, type SubjectShot } from '@editor/timeline';
import { placeOf } from '@editor/checks';
import { op } from '@/entities/document';
import type { EditorSession } from '@/features/editor';

export const FRAMES = { '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '16:9': [1920, 1080] } as const;
export type FrameFormat = keyof typeof FRAMES;

const shotsOf = (shots: Shots, assetId: string): SubjectShot[] => shots.filter((x) => x.assetId === assetId).map((x) => ({ from: x.from, to: x.to, points: x.faces.map(([t, a, b, w, h]) => ({ t, x: a + w / 2, y: b + h / 2 })) }));

/** CL-30. Копия секвенции в других сторонах, кадр идёт за лицом. Исходная секвенция не меняется. */
export function frameVersion(s: EditorSession, shots: Shots, format: FrameFormat, name: string, label: string): boolean {
  const [width, height] = FRAMES[format];
  const { document } = s.doc;
  const id = crypto.randomUUID();
  const subjects = (seq: typeof s.sequence) => subjectsFor(seq, width / height, (m) => {
    const ref = document.mediaRefs[m] as MediaRef | undefined;
    const size = s.assetOf(ref)?.meta?.video;
    if (!ref || !size) return null;
    const own = shotsOf(shots, ref.assetId);
    // Файл не разобран: ведём середину.
    return { aspect: size.width / size.height, shots: own.length ? own : [{ from: 0, to: ref.duration ?? Number.MAX_SAFE_INTEGER, points: [] }] };
  });
  // У копии новые id клипов, поэтому путь считаем по ней самой. seed общий: пробная копия и настоящая одинаковы.
  const seed = crypto.randomUUID();
  const insert = op(insertSequence, { id, name: name.slice(0, 200), ...packSequence(document, s.state.sequenceId), after: s.state.sequenceId }, seed);
  const copy = insertSequence.run(document, insertSequence.args.parse(insert.args), counter(seed)).sequences[id]!;
  if (!s.batch([insert, op(reframe, { sequenceId: id, width, height, subjects: subjects(copy) })], label)) return false;
  s.openSequence(id);
  return true;
}
const counter = (seed: string) => { let n = 0; return { newId: () => `${seed}.${n++}` }; };

/** TL-24. Режет выбранные клипы там, где в файле меняется план. Возвращает, сколько склеек нашлось. */
export function cutAtShots(s: EditorSession, shots: Shots, label: string): number {
  const items = expand(s.sequence, s.state.selection).map((i) => s.sequence.items[i]!).filter((i) => i.mediaRefId);
  const at = new Set<number>();
  for (const i of items) {
    const place = placeOf(i);
    const own = shots.filter((x) => x.cut && x.from > 0 && x.assetId === s.doc.document.mediaRefs[i.mediaRefId!]?.assetId);
    if (place) for (const x of own) if (x.from > place.source.from && x.from < place.source.to) at.add(Math.round(place.at(x.from)));
  }
  if (!at.size) return 0;
  return s.batch([op(splitAt, { sequenceId: s.sequence.id, ids: items.map((i) => i.id), at: [...at] })], label) ? at.size : 0;
}
