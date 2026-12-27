import type { Item, ProjectDoc, Sequence } from './document.js';
import { usedTicks } from './time-map.js';
import { frameDuration } from './time.js';

export type Violation = { code: string; path: string };

/** Правила раздела 20 ТЗ, которые нельзя выразить схемой. Пустой массив: документ цел. */
export function checkInvariants(doc: ProjectDoc): Violation[] {
  const out: Violation[] = [];
  const bad = (code: string, path: string) => out.push({ code, path });

  const order = new Set(doc.sequenceOrder);
  if (order.size !== doc.sequenceOrder.length || order.size !== Object.keys(doc.sequences).length) {
    bad('SEQUENCE_ORDER', 'sequenceOrder');
  }
  for (const s of order) if (!has(doc.sequences, s)) bad('MISSING_REF', `sequenceOrder.${s}`);

  for (const group of ['sequences', 'bins', 'mediaRefs', 'styles'] as const) {
    for (const [key, value] of Object.entries(doc[group])) {
      if (value.id !== key) bad('ID_MISMATCH', `${group}.${key}`);
    }
  }
  for (const [key, bin] of Object.entries(doc.bins)) {
    if (bin.parentId && !has(doc.bins, bin.parentId)) bad('MISSING_REF', `bins.${key}.parentId`);
  }
  if (hasCycle(Object.keys(doc.bins), (b) => [doc.bins[b]?.parentId])) bad('CYCLE', 'bins');
  for (const [key, ref] of Object.entries(doc.mediaRefs)) {
    if (ref.binId && !has(doc.bins, ref.binId)) bad('MISSING_REF', `mediaRefs.${key}.binId`);
  }

  for (const [key, seq] of Object.entries(doc.sequences)) checkSequence(doc, seq, `sequences.${key}`, bad);

  const children = (s: string) => Object.values(doc.sequences[s]?.items ?? {}).map((i) => i.sequenceId);
  if (hasCycle(Object.keys(doc.sequences), children)) bad('CYCLE', 'sequences');
  return out;
}

const has = (record: object, key: string) => Object.hasOwn(record, key);

function checkSequence(doc: ProjectDoc, seq: Sequence, path: string, bad: (code: string, path: string) => void) {
  const step = frameDuration(seq.fps);
  if (!Number.isInteger(step)) bad('FRAME_RATE', `${path}.fps`);

  const tracks = new Set(seq.trackOrder);
  if (tracks.size !== seq.trackOrder.length || tracks.size !== Object.keys(seq.tracks).length) {
    bad('TRACK_ORDER', `${path}.trackOrder`);
  }
  for (const t of tracks) if (!has(seq.tracks, t)) bad('MISSING_REF', `${path}.trackOrder.${t}`);
  for (const group of ['tracks', 'items', 'transitions', 'markers'] as const) {
    for (const [key, value] of Object.entries(seq[group])) {
      if (value.id !== key) bad('ID_MISMATCH', `${path}.${group}.${key}`);
    }
  }

  const byTrack = new Map<string, Item[]>();
  for (const [key, item] of Object.entries(seq.items)) {
    const p = `${path}.items.${key}`;
    if (item.start < 0) bad('NEGATIVE_START', p);
    if (item.duration <= 0) bad('EMPTY_DURATION', p);

    const track = has(seq.tracks, item.trackId) ? seq.tracks[item.trackId] : undefined;
    if (!track) bad('MISSING_REF', `${p}.trackId`);
    else {
      if (track.kind !== 'audio' && (item.start % step !== 0 || item.duration % step !== 0)) bad('OFF_FRAME', p);
      byTrack.set(item.trackId, [...(byTrack.get(item.trackId) ?? []), item]);
    }

    if (item.kind === 'media' && !item.mediaRefId) bad('MISSING_REF', `${p}.mediaRefId`);
    if (item.kind === 'sequence' && !item.sequenceId) bad('MISSING_REF', `${p}.sequenceId`);
    if (item.kind === 'text' && !(item.text && item.graphic)) bad('NO_CONTENT', p);
    if (item.kind === 'shape' && !(item.shape && item.graphic)) bad('NO_CONTENT', p);
    if ((item.kind === 'caption') !== (track?.kind === 'caption') || (item.kind === 'caption' && !item.caption)) bad('NO_CONTENT', p);
    if (item.sequenceId && !has(doc.sequences, item.sequenceId)) bad('MISSING_REF', `${p}.sequenceId`);
    if (item.text?.styleId && !has(doc.styles, item.text.styleId)) bad('MISSING_REF', `${p}.text.styleId`);
    if (item.mediaRefId) {
      const ref = has(doc.mediaRefs, item.mediaRefId) ? doc.mediaRefs[item.mediaRefId] : undefined;
      if (!ref) bad('MISSING_REF', `${p}.mediaRefId`);
      else if (ref.duration !== undefined) {
        const used = usedTicks(item);
        if (item.sourceIn < 0 || item.sourceIn + used > ref.duration) bad('OUT_OF_SOURCE', p);
      }
    }
    const masks = new Set(item.masks.map((m) => m.id));
    for (const e of item.effects) {
      if (e.maskIds.some((m) => !masks.has(m))) bad('MISSING_REF', `${p}.effects.${e.id}.maskIds`);
    }
  }

  for (const [key, t] of Object.entries(seq.transitions)) {
    const p = `${path}.transitions.${key}`;
    if (t.duration <= 0) bad('EMPTY_DURATION', p);
    if (!has(seq.tracks, t.trackId)) bad('MISSING_REF', `${p}.trackId`);
    for (const ref of [t.fromItemId, t.toItemId]) if (ref && !has(seq.items, ref)) bad('MISSING_REF', p);
    const [a, b] = [t.fromItemId, t.toItemId].map((i) => (i && has(seq.items, i) ? seq.items[i]! : null));
    if (!a && !b) bad('LOST_TRANSITION', p);
    // Склейка внутри перехода, сам переход не длиннее своих клипов.
    if (a && b && a.start + a.duration !== b.start) bad('LOST_TRANSITION', p);
    if (a && (a.trackId !== t.trackId || t.start < a.start || a.start + a.duration > t.start + t.duration)) bad('LOST_TRANSITION', p);
    if (b && (b.trackId !== t.trackId || t.start + t.duration > b.start + b.duration || b.start < t.start)) bad('LOST_TRANSITION', p);
  }
  const lanes = new Map<string, number>();
  for (const t of Object.values(seq.transitions).sort((x, y) => x.start - y.start)) {
    if (t.start < (lanes.get(t.trackId) ?? 0)) bad('OVERLAP', `${path}.transitions.${t.id}`);
    lanes.set(t.trackId, t.start + t.duration);
  }

  for (const items of byTrack.values()) {
    items.sort((a, b) => a.start - b.start);
    // Держим клип, который кончается позже всех: наложиться можно не только на соседа.
    let previous: Item | undefined;
    for (const item of items) {
      if (previous) {
        // Переход берёт материал за краями клипов, сами клипы остаются встык.
        if (previous.start + previous.duration > item.start) bad('OVERLAP', `${path}.items.${item.id}`);
      }
      if (!previous || item.start + item.duration > previous.start + previous.duration) previous = item;
    }
  }
}

/** Обход без рекурсии: вложенность приходит от клиента и может быть любой глубины. */
function hasCycle(nodes: string[], next: (node: string) => (string | undefined)[]): boolean {
  const incoming = new Map(nodes.map((n) => [n, 0]));
  for (const n of nodes) {
    for (const to of next(n)) if (to && incoming.has(to)) incoming.set(to, incoming.get(to)! + 1);
  }
  const queue = nodes.filter((n) => incoming.get(n) === 0);
  let seen = 0;
  for (let n = queue.pop(); n !== undefined; n = queue.pop()) {
    seen++;
    for (const to of next(n)) {
      if (!to || !incoming.has(to)) continue;
      incoming.set(to, incoming.get(to)! - 1);
      if (incoming.get(to) === 0) queue.push(to);
    }
  }
  return seen !== nodes.length;
}
