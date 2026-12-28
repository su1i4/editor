import type { Changes, Dropped, Item, ProjectDoc, Sequence, Tick } from '@editor/schema';
import { heardItems, placeOf, shownItems, type Span } from '@editor/checks';
import { subtract, union, type Transcripts } from '@editor/speech';
import { endOf, sequenceEnd, usedOf } from '@editor/timeline';


/** До 20 клипов и до 25% длины: мелкая правка, применяется сразу (AS-12). */
export const SMALL_CLIPS = 20;
export const SMALL_SHARE = 0.25;
const SECOND = 240_000;

/** Тот же клип, только сдвинулся: при вырезании сдвигается всё, что правее, и правкой это не считается. */
const same = (a: Item, b: Item) => a === b || JSON.stringify({ ...a, start: 0 }) === JSON.stringify({ ...b, start: 0 });

/** Где кончается ролик для зрителя: по картинке. Музыка, которая играет дальше, длины не добавляет. */
export const filmEnd = (s: Sequence): Tick => shownItems(s).reduce((m, i) => Math.max(m, endOf(i)), 0) || sequenceEnd(s);

export type Difference = Changes & { size: 'small' | 'big'; touched: string[] };
export function compare(before: ProjectDoc, after: ProjectDoc, sequenceId: string): Difference {
  const [a, b] = [before.sequences[sequenceId], after.sequences[sequenceId]];
  if (!a || !b) return { added: 0, removed: 0, changed: 0, length: 0, at: null, size: 'big', touched: [] };
  const [added, removed, changed]: [Item[], Item[], [Item, Item][]] = [[], [], []];
  for (const i of Object.values(b.items)) { const old = a.items[i.id]; if (!old) added.push(i); else if (!same(old, i)) changed.push([old, i]); }
  for (const i of Object.values(a.items)) if (!b.items[i.id]) removed.push(i);
  // Субтитры не монтаж: сотня реплик это одна новая дорожка.
  // Картинка и её звук для человека один клип.
  const clips = (list: Item[]) => new Set(list.filter((i) => i.kind !== 'caption').map((i) => i.linkId ?? i.id)).size + new Set(list.filter((i) => i.kind === 'caption').map((i) => i.trackId)).size;
  const spans = (list: { start: Tick; duration: Tick }[]): number => union(list.map((i) => ({ from: i.start, to: i.start + i.duration }))).reduce((n, s) => n + s.to - s.from, 0);
  const real = (list: Item[]) => list.filter((i) => i.kind !== 'caption');
  const length = filmEnd(b) - filmEnd(a);
  const whole = Math.max(1, filmEnd(a));
  // Разрез клипа надвое ничего не выбросил: считаем то, что пропало и появилось, а не то, что поменяло границы.
  const lost = droppedSpans(a, b).reduce((n, d) => n + (d.span.to - d.span.from), 0);
  const restyled = spans(real(changed.filter(([o, i]) => o.duration === i.duration).map(([, i]) => i)));
  const count = clips(added) + clips(removed) + clips(changed.map(([, i]) => i));
  const share = Math.max(lost, Math.abs(length), restyled) / whole;
  const resized = a.width !== b.width || a.height !== b.height;
  const at = [...added.map((i) => i.start), ...changed.map(([, i]) => i.start), ...removed.map((i) => i.start)];
  return {
    added: added.length, removed: removed.length, changed: changed.length, length, at: at.length ? Math.min(...at) : null,
    size: resized || count > SMALL_CLIPS || share > SMALL_SHARE ? 'big' : 'small', touched: [...added, ...changed.map(([, i]) => i)].map((i) => i.id),
  };
}

type Kind = 'picture' | 'sound';
function sources(seq: Sequence, kind: Kind): Map<string, Span[]> {
  const out = new Map<string, Span[]>();
  for (const i of kind === 'picture' ? shownItems(seq) : heardItems(seq)) {
    if (!i.mediaRefId || i.kind !== 'media') continue;
    (out.get(i.mediaRefId) ?? out.set(i.mediaRefId, []).get(i.mediaRefId)!).push({ from: i.sourceIn, to: i.sourceIn + usedOf(i) });
  }
  return new Map([...out].map(([k, v]) => [k, union(v)]));
}
function droppedSpans(a: Sequence, b: Sequence): { mediaRefId: string; span: Span; kind: Kind }[] {
  return (['picture', 'sound'] as const).flatMap((kind) => {
    const [was, now] = [sources(a, kind), sources(b, kind)];
    return [...was].flatMap(([mediaRefId, list]) => subtract(list, now.get(mediaRefId) ?? []).map((span) => ({ mediaRefId, span, kind })));
  });
}

/** AS-15. Что было в ролике и пропало. Считается по секвенции, модель об этом не спрашивают. */
export function droppedOf(before: ProjectDoc, after: ProjectDoc, sequenceId: string, transcripts: Transcripts): Dropped[] {
  const [a, b] = [before.sequences[sequenceId], after.sequences[sequenceId]];
  if (!a || !b) return [];
  const byRef = new Map<string, { picture: Span[]; sound: Span[] }>();
  for (const d of droppedSpans(a, b)) (byRef.get(d.mediaRefId) ?? byRef.set(d.mediaRefId, { picture: [], sound: [] }).get(d.mediaRefId)!)[d.kind].push(d.span);
  const items = Object.values(a.items).filter((i) => i.kind === 'media').sort((p, q) => p.start - q.start);
  const hits = (list: Span[], s: Span) => list.some((x) => x.from < s.to && x.to > s.from);
  const out: Dropped[] = [];
  for (const [mediaRefId, d] of byRef) {
    // Картинка и звук одного места показываются одной строкой.
    for (const s of union([...d.picture, ...d.sound])) {
      if (s.to - s.from < SECOND / 10) continue;
      const home = items.find((i) => i.mediaRefId === mediaRefId && i.sourceIn < s.to && i.sourceIn + usedOf(i) > s.from);
      if (!home) continue;
      const at = placeOf(home)?.at(Math.max(s.from, home.sourceIn)) ?? home.start;
      const words = transcripts[mediaRefId]?.words.filter((w) => (w.from + w.to) / 2 > s.from && (w.from + w.to) / 2 < s.to) ?? [];
      const text = words.map((w) => w.text).join(' ');
      out.push({ mediaRefId, from: s.from, to: s.to, at: Math.round(Math.min(endOf(home), at)), text: text.length > 300 ? `${text.slice(0, 299)}…` : text, picture: hits(d.picture, s), sound: hits(d.sound, s) });
    }
  }
  return out.sort((p, q) => p.at - q.at).slice(0, 500);
}
