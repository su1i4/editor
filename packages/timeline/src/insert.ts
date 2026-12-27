import { analysisSchema, mediaRefSchema, sequenceSchema, type MediaRef, type ProjectDoc, type Sequence } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';

const id = z.string().min(1).max(64);

/** Поля, где лежат слова человека: похожее на id слово в титре трогать нельзя. */
const WORDS = new Set(['content', 'name', 'note', 'text', 'type', 'kind', 'speaker', 'language']);

/** Меняет все ссылки на переименованные id: в значениях и в ключах записей. */
function repoint<T>(value: T, ids: ReadonlyMap<string, string>): T {
  if (typeof value === 'string') return (ids.get(value) ?? value) as T;
  if (Array.isArray(value)) return value.map((v) => repoint(v, ids)) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [ids.get(k) ?? k, WORDS.has(k) && typeof v === 'string' ? v : repoint(v, ids)])) as T;
}

/** Всё, у чего внутри секвенции есть свой id. */
function* ownIds(s: Sequence): Generator<string> {
  for (const group of [s.tracks, s.items, s.transitions, s.markers, s.buses ?? {}]) yield* Object.keys(group);
  for (const strip of [...Object.values(s.tracks).map((t) => t.mix), ...Object.values(s.buses ?? {}), s.master]) for (const e of strip?.effects ?? []) yield e.id;
  for (const i of Object.values(s.items)) {
    if (i.linkId) yield i.linkId;
    if (i.groupId) yield i.groupId;
    for (const g of [i, ...(i.grades?.list ?? [])]) { for (const e of g.effects ?? []) yield e.id; for (const m of g.masks ?? []) yield m.id; }
    for (const g of i.grades?.list ?? []) yield g.id;
    for (const t of i.trackers ?? []) yield t.id;
  }
}

/** PR-11. Копия своей секвенции, секвенция из другого проекта или черновик: один шаг отмены, все id новые. */
export const insertSequence = defineCommand({
  id: 'project.insertSequence',
  args: z.object({
    id, name: z.string().trim().min(1).max(200), sequence: sequenceSchema,
    mediaRefs: z.array(mediaRefSchema).max(20_000).default([]), analyses: z.array(analysisSchema).max(5000).default([]), after: id.optional(),
  }),
  run(doc, a, ctx): ProjectDoc {
    if (Object.hasOwn(doc.sequences, a.id)) refuse('BLOCKED');
    const ids = new Map<string, string>();
    for (const x of ownIds(a.sequence)) if (!ids.has(x)) ids.set(x, ctx.newId());

    // Файлы: тот же файл пространства уже в проекте, значит берём его, иначе добавляем.
    const mediaRefs = { ...doc.mediaRefs };
    const byAsset = new Map(Object.values(doc.mediaRefs).map((r) => [r.assetId, r.id]));
    const brought = new Map(a.mediaRefs.map((r) => [r.id, r]));
    const wanted = new Set(Object.values(a.sequence.items).flatMap((i) => i.mediaRefId ?? []));
    // Картинки и звуки могут стоять и в настройках эффектов, а силуэт ссылается на свой файл.
    for (const r of a.mediaRefs) if (wanted.has(r.id) || JSON.stringify(a.sequence.items).includes(r.id)) wanted.add(r.id);
    for (const r of a.mediaRefs) if (r.matteOf && wanted.has(r.matteOf)) wanted.add(r.id);
    const add = (ref: MediaRef): string => {
      const known = byAsset.get(ref.assetId);
      if (known) return known;
      const fresh = Object.hasOwn(mediaRefs, ref.id) ? ctx.newId() : ref.id;
      const { binId, matteOf, ...rest } = ref;
      mediaRefs[fresh] = { ...rest, id: fresh, ...(binId && Object.hasOwn(doc.bins, binId) ? { binId } : {}), ...(matteOf ? { matteOf: ids.get(matteOf) ?? matteOf } : {}) };
      byAsset.set(ref.assetId, fresh);
      return fresh;
    };
    for (const m of [...wanted].sort((p, q) => Number(!!brought.get(p)?.matteOf) - Number(!!brought.get(q)?.matteOf))) {
      const ref = brought.get(m);
      // Своя секвенция файлов с собой не приносит: они уже здесь.
      if (!ref) { if (!Object.hasOwn(doc.mediaRefs, m)) refuse('NOT_FOUND'); continue; }
      ids.set(m, add(ref));
    }

    const analyses = { ...doc.analyses };
    let studied = false;
    for (const x of a.analyses) {
      if (Object.hasOwn(analyses, x.id) && analyses[x.id]!.mediaRefId === (ids.get(x.mediaRefId) ?? x.mediaRefId)) continue;
      const fresh = Object.hasOwn(analyses, x.id) ? ctx.newId() : x.id;
      ids.set(x.id, fresh);
      analyses[fresh] = { ...x, id: fresh, mediaRefId: ids.get(x.mediaRefId) ?? x.mediaRefId };
      studied = true;
    }

    const made: Sequence = { ...repoint(a.sequence, ids), id: a.id, name: a.name };
    delete made.linkedTo;
    for (const [k, i] of Object.entries(made.items)) {
      if (i.sequenceId && !Object.hasOwn(doc.sequences, i.sequenceId)) refuse('NOT_FOUND');
      if (i.stabilize && !Object.hasOwn(analyses, i.stabilize.analysis)) { const { stabilize: _lost, ...rest } = i; made.items[k] = rest; }
      const style = made.items[k]!.text?.styleId;
      if (style && !Object.hasOwn(doc.styles, style)) { const { styleId: _lost, ...text } = made.items[k]!.text!; made.items[k] = { ...made.items[k]!, text }; }
    }
    const order = [...doc.sequenceOrder];
    order.splice(a.after && order.includes(a.after) ? order.indexOf(a.after) + 1 : order.length, 0, a.id);
    return { ...doc, sequenceOrder: order, sequences: { ...doc.sequences, [a.id]: made }, mediaRefs, ...(studied ? { analyses } : {}) };
  },
});

export type SequencePack = Pick<z.input<typeof insertSequence.args>, 'sequence' | 'mediaRefs' | 'analyses'>;
/** Секвенция вместе со всем, на что она ссылается: для буфера и для другого проекта. */
export function packSequence(doc: ProjectDoc, sequenceId: string): SequencePack {
  const sequence = doc.sequences[sequenceId] ?? refuse('NOT_FOUND');
  const items = Object.values(sequence.items);
  const used = new Set(items.flatMap((i) => i.mediaRefId ?? []));
  const text = JSON.stringify(items.map((i) => [i.effects, i.grades])) + JSON.stringify([sequence.tracks, sequence.buses, sequence.master]);
  const mediaRefs = Object.values(doc.mediaRefs).filter((r) => used.has(r.id) || (r.matteOf && used.has(r.matteOf)) || text.includes(r.id));
  const studied = new Set(items.flatMap((i) => i.stabilize?.analysis ?? []));
  return { sequence, mediaRefs, analyses: Object.values(doc.analyses ?? {}).filter((x) => studied.has(x.id)) };
}
