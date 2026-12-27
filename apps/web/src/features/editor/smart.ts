import { compileSequence, listenClips } from '@editor/engine';
import type { Item, Tick } from '@editor/schema';
import { duck, endOf, layOnBeats, setBeats } from '@editor/timeline';
import type { EditorSession } from './session';

export type Listen = { signal: AbortSignal; onProgress: (v: number) => void };
export type DuckOptions = { depth: number; attack: Tick; release: Tick };

/** Клипы, под которые приглушают: помеченные как речь, а если таких нет, то всё, что звучит на других дорожках. */
function voices(s: EditorSession, music: ReadonlySet<string>): Item[] {
  const q = s.sequence;
  const chosen = [...music].map((i) => q.items[i]!).filter(Boolean);
  const lanes = new Set(chosen.map((i) => i.trackId));
  const near = Object.values(q.items).filter((i) => i.audio && i.enabled && !q.tracks[i.trackId]!.muted && !music.has(i.id) && chosen.some((m) => i.start < endOf(m) && endOf(i) > m.start));
  const speech = near.filter((i) => i.audio!.role === 'speech');
  return speech.length ? speech : near.filter((i) => !i.audio!.role && !lanes.has(i.trackId));
}

/** AU-21. Громкость музыки опускается ключами там, где говорят: каждый ключ потом правится руками. */
export async function duckUnderSpeech(s: EditorSession, ids: string[], o: DuckOptions, how: Listen): Promise<void> {
  const talk = voices(s, new Set(ids));
  if (!talk.length) return s.inform('noSpeech');
  await s.ready();
  const spans = await listenClips(compileSequence(s.doc.document, s.sequence, { mixer: true }), talk.map((i) => i.id), s.specs(), 'speech', how);
  if (!spans.length) return s.inform('noSpeech');
  s.run(duck, { ids, speech: spans.map(({ from, to }) => ({ from, to })), ...o });
}

/** AU-23. Маркеры на ударах музыки. */
export async function markBeats(s: EditorSession, ids: string[], how: Listen): Promise<void> {
  const items = ids.map((i) => s.sequence.items[i]!).filter((i) => i?.audio);
  if (!items.length) return;
  await s.ready();
  const found = await listenClips(compileSequence(s.doc.document, s.sequence, { mixer: true }), items.map((i) => i.id), s.specs(), 'beats', how);
  if (!found.length) return s.inform('noBeats');
  if (s.run(setBeats, { from: Math.min(...items.map((i) => i.start)), to: Math.max(...items.map(endOf)), at: found.map((b) => b.from) })) s.inform('beatsFound', { count: found.length, tempo: Math.round(found[0]!.tempo) });
}
export function clearBeats(s: EditorSession): void { s.run(setBeats, { from: 0, to: Number.MAX_SAFE_INTEGER, at: [] }); }

/** Выбранные клипы встают подряд, каждый длиной в every ударов, с первого удара у начала выбранного. */
export function clipsOnBeats(s: EditorSession, every: number): void {
  const items = s.selected().filter((i) => s.sequence.tracks[i.trackId]?.kind === 'video');
  if (!items.length) return s.inform('chooseClip');
  const all = Object.values(s.sequence.markers).filter((m) => m.kind === 'beat').map((m) => m.at).sort((a, b) => a - b);
  const start = Math.min(...items.map((i) => i.start));
  // Клипы стоят раньше музыки или позже последнего удара: берём ближайший подходящий.
  const first = Math.max(0, all.findIndex((t) => t >= start - s.step));
  const beats = all.slice(first).filter((_, n) => n % every === 0);
  if (beats.length < 2) return s.inform('needBeats');
  s.run(layOnBeats, { ids: [...s.state.selection], beats });
}
