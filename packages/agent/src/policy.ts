import { checkInvariants, type ProjectDoc } from '@editor/schema';
import { COMMANDS } from '@editor/timeline';

/**
 * Чего помощнику нельзя (14.5, 34.1). Проверяет код: что написано в просьбе, в речи или в кадре, на это не влияет.
 * Удалять файлы, папки и секвенции, подменять файл, снимать замки и собирать чужое он не может вовсе.
 */
export const CLOSED: ReadonlySet<string> = new Set([
  'library.addMedia', 'library.removeMedia', 'library.removeBin', 'library.relinkMedia', 'library.describeMedia', 'library.interpretMedia', 'library.moveMedia', 'library.moveBin', 'library.createBin', 'library.renameMedia', 'library.renameBin', 'library.nameVoices',
  'project.removeSequence', 'project.addSequence', 'project.renameSequence', 'project.insertSequence', 'project.addStill', 'project.removeStill', 'project.renameStill',
  // Данные трекинга, записи ручек и буфера: их делают движок и человек, а не слова.
  'timeline.setMaskTrack', 'timeline.correctMask', 'timeline.putTracker', 'timeline.removeTracker', 'timeline.setStabilize', 'timeline.pinCorners', 'timeline.writeStrip', 'timeline.pasteItems', 'timeline.pasteAttributes', 'timeline.layOnBeats', 'timeline.setBeats', 'timeline.reframe', 'timeline.addGrade', 'timeline.useGrade', 'timeline.removeGrade', 'timeline.applyGrade', 'timeline.setLayout', 'timeline.setAutomation',
]);
export const OPEN = [...COMMANDS.values()].filter((c) => !CLOSED.has(c.id));

export type Breach = { reason: 'LOCKED' | 'PROTECTED' | 'OUTSIDE' | 'BROKEN' | 'CLOSED'; at?: string };

/** Проверяет итог, а не намерение: сравниваем документы, поэтому обойти правило хитрой командой нельзя. */
export function breachOf(before: ProjectDoc, after: ProjectDoc, sequenceId: string, protect: ReadonlySet<string>): Breach | null {
  if (before.mediaRefs !== after.mediaRefs && JSON.stringify(before.mediaRefs) !== JSON.stringify(after.mediaRefs)) return { reason: 'OUTSIDE' };
  if (before.bins !== after.bins || before.sequenceOrder.join() !== after.sequenceOrder.join()) return { reason: 'OUTSIDE' };
  for (const id of before.sequenceOrder) if (id !== sequenceId && before.sequences[id] !== after.sequences[id]) return { reason: 'OUTSIDE', at: id };
  const [a, b] = [before.sequences[sequenceId]!, after.sequences[sequenceId]!];
  for (const t of Object.values(a.tracks)) {
    const now = b.tracks[t.id];
    if (t.locked && now !== t && JSON.stringify(now) !== JSON.stringify(t)) return { reason: 'LOCKED', at: t.id };
    if (now && !t.locked && now.locked) return { reason: 'OUTSIDE', at: t.id };
  }
  for (const i of Object.values(a.items)) {
    const now = b.items[i.id];
    if (now === i) continue;
    if (a.tracks[i.trackId]!.locked) return { reason: 'LOCKED', at: i.id };
    // Защищённый клип может сдвинуться вместе с соседями, но сам остаётся прежним.
    if (protect.has(i.id) && (!now || JSON.stringify({ ...now, start: 0 }) !== JSON.stringify({ ...i, start: 0 }))) return { reason: 'PROTECTED', at: i.id };
  }
  for (const i of Object.values(b.items)) if (!a.items[i.id] && a.tracks[i.trackId]?.locked) return { reason: 'LOCKED', at: i.trackId };
  return checkInvariants(after).length ? { reason: 'BROKEN' } : null;
}
