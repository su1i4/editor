import { formatTimecode, sourceOffset, ticksToSeconds, type Item, type Sequence, type Tick } from '@editor/schema';
import { endOf, isFrozen, speedOf, usedOf } from './sequence-edit.js';

export const sequenceEnd = (s: Sequence): Tick => Object.values(s.items).reduce((m, i) => Math.max(m, endOf(i)), 0);

/** Вместе с клипом выбираются связанный звук и вся группа. */
export function expand(s: Sequence, ids: Iterable<string>): string[] {
  const chosen = [...ids].map((i) => s.items[i]).filter((i) => i !== undefined);
  const links = new Set(chosen.map((i) => i.linkId).filter(Boolean));
  const groups = new Set(chosen.map((i) => i.groupId).filter(Boolean));
  const out = new Set(chosen.map((i) => i.id));
  if (links.size || groups.size) {
    for (const i of Object.values(s.items)) if (links.has(i.linkId) || groups.has(i.groupId)) out.add(i.id);
  }
  return [...out];
}

/** Точки монтажа на выбранных дорожках: начала и концы клипов. */
export function editPoints(s: Sequence, trackIds?: ReadonlySet<string>): Tick[] {
  const out = new Set<Tick>([0]);
  for (const i of Object.values(s.items)) {
    if (trackIds && !trackIds.has(i.trackId)) continue;
    out.add(i.start);
    out.add(endOf(i));
  }
  return [...out].sort((a, b) => a - b);
}

/** Тик исходника под тиком секвенции. */
export function sourceAt(i: Item, at: Tick): Tick {
  const inside = Math.round(sourceOffset(i.time.curve, at - i.start));
  return i.time.reverse ? i.sourceIn + usedOf(i) - inside : i.sourceIn + inside;
}

/** TL-32. На сколько тиков звук разошёлся с картинкой. */
export function syncOffsets(s: Sequence): Map<string, Tick> {
  const out = new Map<string, Tick>();
  const video = new Map<string, Item>();
  for (const i of Object.values(s.items)) if (i.linkId && s.tracks[i.trackId]?.kind === 'video') video.set(i.linkId, i);
  for (const i of Object.values(s.items)) {
    const v = i.linkId && s.tracks[i.trackId]?.kind === 'audio' ? video.get(i.linkId) : undefined;
    if (!v || v.mediaRefId !== i.mediaRefId || isFrozen(v) || isFrozen(i) || v.time.reverse !== i.time.reverse) continue;
    const curved = !!(v.time.curve.keys?.length || i.time.curve.keys?.length);
    if (!curved && speedOf(v) !== speedOf(i)) continue;
    // Что слышно в начале звука и что видно в этот же миг.
    const off = curved ? (i.start >= v.start && i.start < endOf(v) ? Math.round(sourceAt(v, i.start) - sourceAt(i, i.start)) : 0)
      : Math.round((i.time.reverse ? -1 : 1) * (sourceAt(v, i.start) - sourceAt(i, i.start)) / speedOf(v));
    if (Math.abs(off) > 2) out.set(i.id, off);
  }
  return out;
}

/** MN-03. По трём точкам вычисляется четвёртая. Все отрезки в тиках, концы не включаются. */
export type EditPoints = { sourceIn: Tick | null; sourceOut: Tick | null; sequenceIn: Tick | null; sequenceOut: Tick | null; playhead: Tick; sourceLength: Tick };
export type EditPlan =
  | { kind: 'ready'; sourceIn: Tick; duration: Tick; at: Tick; speed: number }
  | { kind: 'mismatch'; source: Tick; sequence: Tick }
  | { kind: 'empty' };

export function planEdit(p: EditPoints, resolve?: 'speed' | 'trimEnd' | 'trimStart'): EditPlan {
  const { sequenceIn: si, sequenceOut: so } = p;
  const room = si !== null && so !== null && so > si ? so - si : null;
  const both = p.sourceIn !== null && p.sourceOut !== null;
  const from = p.sourceIn ?? (p.sourceOut !== null && room !== null ? Math.max(0, p.sourceOut - room) : 0);
  const to = p.sourceOut ?? (room !== null ? Math.min(p.sourceLength, from + room) : p.sourceLength);
  const length = to - from;
  if (length <= 0) return { kind: 'empty' };
  if (room !== null && both && length !== room) {
    if (!resolve) return { kind: 'mismatch', source: length, sequence: room };
    if (resolve === 'speed') return { kind: 'ready', sourceIn: from, duration: room, at: si!, speed: length / room };
    const duration = Math.min(length, room);
    const at = resolve === 'trimStart' ? so! - duration : si!;
    return { kind: 'ready', sourceIn: resolve === 'trimStart' ? to - duration : from, duration, at, speed: 1 };
  }
  // Задан только конец на таймлайне: клип кончается в нём.
  if (si === null && so !== null) {
    const duration = Math.min(length, so);
    return { kind: 'ready', sourceIn: to - duration, duration, at: so - duration, speed: 1 };
  }
  return { kind: 'ready', sourceIn: from, duration: length, at: si ?? p.playhead, speed: 1 };
}

// ---------- маркеры наружу (TL-35) ----------

const byTime = (s: Sequence) => Object.values(s.markers).sort((a, b) => a.at - b.at);

export function markersToCsv(s: Sequence): string {
  // Ячейка, которая начинается со знака формулы, в Excel выполнилась бы.
  const cell = (t: string) => `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
  const rows = byTime(s).map((m) => [formatTimecode(m.at, s.fps), formatTimecode(m.duration, s.fps), m.kind, m.name, m.note].map(cell).join(','));
  return ['timecode,duration,kind,name,note', ...rows].join('\r\n');
}

/** YouTube требует главу в 0:00, поэтому при необходимости добавляем её. */
export function markersToChapters(s: Sequence, intro: string): string {
  const chapters = byTime(s).filter((m) => m.kind === 'chapter').map((m) => [Math.floor(ticksToSeconds(m.at)), m.name || '…'] as const);
  if (!chapters.length) return '';
  if (chapters[0]![0] > 0) chapters.unshift([0, intro]);
  const long = chapters.at(-1)![0] >= 3600;
  const p = (n: number) => String(n).padStart(2, '0');
  return chapters.map(([t, n]) => `${long ? `${Math.floor(t / 3600)}:${p(Math.floor(t / 60) % 60)}` : Math.floor(t / 60)}:${p(t % 60)} ${n}`).join('\n');
}

/** Время всех ключей клипа от его начала: движение, эффекты, маски, громкость. Ключи трекинга стоят почти на каждом кадре, по ним не ходят. */
export function keyTimes(i: Item): Tick[] {
  const out: Tick[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if ('value' in node) {
      const { keys } = node as { keys?: { t: Tick }[] };
      if (keys) for (const k of keys) out.push(k.t);
      return;
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk([i.time, i.motion, i.opacity, i.effects, i.masks.map(({ track: _found, ...m }) => m), i.audio]);
  return out;
}
