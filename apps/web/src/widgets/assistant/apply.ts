import type { Dropped, OpBatch, ProjectDoc, Run } from '@editor/schema';
import { CommandError, COMMANDS, endOf, execute, insertSequence, packSequence, placeClips, printOf, usedOf } from '@editor/timeline';
import { ApiError } from '@/shared/api/client';
import { acceptRun, resumeRun } from '@/entities/assistant';
import type { BatchOp } from '@/entities/document';
import type { EditorSession } from '@/features/editor';

/** Просьбы, которые задала эта вкладка: мелкую правку применяет она, а не все открытые разом. */
export const mine = new Set<string>();

const stepsOf = (b: OpBatch): BatchOp[] => b.ops.map((o) => ({ command: COMMANDS.get(o.id)!, args: o.args, seed: o.seed }));
/** Документ после правки, ничего не меняя. null: проект изменился, и правка больше не ложится. */
export function docAfter(s: EditorSession, b: OpBatch): ProjectDoc | null {
  const now = s.doc.document;
  try { const after = stepsOf(b).reduce((d, o) => execute(d, o.command, o.args as never, o.seed), now); return printOf(now, after, b.sequenceId) === b.print ? after : null; } catch (e) { if (e instanceof CommandError) return null; throw e; }
}

export type Applied = 'done' | 'again' | 'taken' | 'refused';
/**
 * Применяет пачку помощника как свою правку: один шаг отмены, обычное сохранение (33.2).
 * Проект успели изменить так, что она не ложится: помощник один раз пересчитывает её по свежей версии.
 */
export async function applyRun(s: EditorSession, projectId: string, run: Run, how: 'here' | 'version', texts: { label: string; name: string }): Promise<Applied> {
  const b = run.result!.batch!;
  try { await acceptRun(projectId, run.id, how); } catch (e) { if (e instanceof ApiError && e.code === 'RUN_BUSY') return 'taken'; throw e; }
  const after = docAfter(s, b);
  if (!after) {
    await s.doc.settled().catch(() => {});
    try { await resumeRun(projectId, run.id, s.doc.version); mine.add(run.id); return 'again'; } catch (e) { if (e instanceof ApiError && e.code === 'RUN_BUSY') return 'refused'; throw e; }
  }
  if (how === 'version') {
    // AS-16. Каждый вариант это своя секвенция, переключаются они в списке секвенций.
    const id = crypto.randomUUID();
    void s.doc.run(insertSequence, { id, name: texts.name.slice(0, 200), ...packSequence(after, b.sequenceId), after: b.sequenceId });
    s.openSequence(id);
    return 'done';
  }
  if (s.state.sequenceId !== b.sequenceId) s.openSequence(b.sequenceId);
  if (!s.batch(stepsOf(b), texts.label)) return 'refused';
  if (b.changes.at !== null) s.seek(b.changes.at);
  return 'done';
}

/** AS-15. Возвращает выброшенный кусок туда, где он стоял: рядом с соседом из того же файла, а нет соседа, у прежнего места. */
export function restore(s: EditorSession, d: Dropped, label: string): boolean {
  const ref = s.doc.document.mediaRefs[d.mediaRefId];
  if (!ref) { s.inform('reason.NOT_FOUND'); return false; }
  const own = Object.values(s.sequence.items).filter((i) => i.mediaRefId === d.mediaRefId && i.kind === 'media');
  const left = own.filter((i) => Math.abs(i.sourceIn + usedOf(i) - d.from) < 3 * s.step).sort((a, b) => Math.abs(endOf(a) - d.at) - Math.abs(endOf(b) - d.at))[0];
  const right = own.filter((i) => Math.abs(i.sourceIn - d.to) < 3 * s.step).sort((a, b) => Math.abs(a.start - d.at) - Math.abs(b.start - d.at))[0];
  const at = left ? endOf(left) : right ? right.start : s.snapFrame(d.at);
  const lane = (kind: 'video' | 'audio') => own.find((i) => s.sequence.tracks[i.trackId]?.kind === kind)?.trackId ?? s.patched()[kind];
  const [from, to] = [Math.floor(d.from / s.step) * s.step, Math.ceil(d.to / s.step) * s.step];
  const clips = s.clipsFor(ref, from, Math.min(to, ref.duration ?? to) - from, { video: d.picture ? lane('video') : null, audio: d.sound ? lane('audio') : null });
  if (!clips.length) { s.inform('noTargets'); return false; }
  if (!s.batch([{ command: placeClips as unknown as BatchOp['command'], args: { sequenceId: s.sequence.id, at, mode: 'insert', clips } }], label)) return false;
  s.seek(at);
  return true;
}
