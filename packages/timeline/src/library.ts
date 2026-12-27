import { COLOR_TAGS, mediaRefSchema, usedTicks, type Bin, type MediaRef, type ProjectDoc } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';

const id = z.string().min(1).max(64);
const name = z.string().trim().min(1).max(200);
const has = (record: object, key: string) => Object.hasOwn(record, key);

const needBin = (doc: ProjectDoc, bin: string | null) => {
  if (bin && !has(doc.bins, bin)) refuse('NOT_FOUND');
};
const without = <T extends object, K extends keyof T>(o: T, key: K): Omit<T, K> => {
  const { [key]: _gone, ...rest } = o;
  return rest;
};
const remap = <T>(map: Record<string, T>, f: (v: T) => T): Record<string, T> =>
  Object.fromEntries(Object.entries(map).map(([k, v]) => [k, f(v)]));
const inBin = (ref: MediaRef, bin: string | null | undefined): MediaRef => (bin ? { ...ref, binId: bin } : without(ref, 'binId'));
const under = (bin: Bin, parent: string | null | undefined): Bin => (parent ? { ...bin, parentId: parent } : without(bin, 'parentId'));

const updateRef = (doc: ProjectDoc, refId: string, f: (r: MediaRef) => MediaRef): ProjectDoc =>
  has(doc.mediaRefs, refId) ? { ...doc, mediaRefs: { ...doc.mediaRefs, [refId]: f(doc.mediaRefs[refId]!) } } : refuse('NOT_FOUND');

/** Сколько исходника уже занято клипами. Короче этого файл в проекте стать не может. */
function usedUntil(doc: ProjectDoc, refId: string): number {
  let end = 0;
  for (const s of Object.values(doc.sequences)) {
    for (const i of Object.values(s.items)) {
      if (i.mediaRefId === refId) end = Math.max(end, i.sourceIn + usedTicks(i));
    }
  }
  return end;
}

/** Папка могла исчезнуть, пока файл добавлялся: тогда он ложится в корень. */
export const addMedia = defineCommand({
  id: 'library.addMedia',
  args: mediaRefSchema,
  run: (doc, ref) => ({
    ...doc,
    mediaRefs: { ...doc.mediaRefs, [ref.id]: ref.binId && !has(doc.bins, ref.binId) ? inBin(ref, null) : ref },
  }),
});

export const removeMedia = defineCommand({
  id: 'library.removeMedia',
  args: z.object({ ids: z.array(id) }),
  run(doc, { ids }) {
    const gone = new Set(ids);
    for (const s of Object.values(doc.sequences)) {
      for (const i of Object.values(s.items)) if (i.mediaRefId && gone.has(i.mediaRefId)) refuse('IN_USE', i.id);
    }
    return { ...doc, mediaRefs: Object.fromEntries(Object.entries(doc.mediaRefs).filter(([k]) => !gone.has(k))) };
  },
});

export const renameMedia = defineCommand({
  id: 'library.renameMedia',
  args: z.object({ id, name: name.max(500) }),
  run: (doc, a) => updateRef(doc, a.id, (r) => ({ ...r, name: a.name })),
});

export const moveMedia = defineCommand({
  id: 'library.moveMedia',
  args: z.object({ ids: z.array(id), binId: id.nullable() }),
  run(doc, { ids, binId }) {
    needBin(doc, binId);
    return ids.filter((i) => has(doc.mediaRefs, i)).reduce((d, i) => updateRef(d, i, (r) => inBin(r, binId)), doc);
  },
});

const factsSchema = { kind: mediaRefSchema.shape.kind, duration: z.int().positive().optional(), hasAudio: z.boolean().optional() };

/** Длина, вид и звук становятся точно известны после разбора файла. */
export const describeMedia = defineCommand({
  id: 'library.describeMedia',
  args: z.object({ id, ...factsSchema }),
  run(doc, a) {
    if (!has(doc.mediaRefs, a.id)) return doc;
    const used = usedUntil(doc, a.id);
    const old = doc.mediaRefs[a.id]!;
    const duration = a.duration && Math.max(a.duration, used);
    if (old.duration === duration && (!a.kind || old.kind === a.kind) && (a.hasAudio === undefined || old.hasAudio === a.hasAudio)) return doc;
    return updateRef(doc, a.id, (r) => ({
      ...without(r, 'duration'),
      ...(a.kind ? { kind: a.kind } : {}),
      ...(a.hasAudio === undefined ? {} : { hasAudio: a.hasAudio }),
      ...(duration ? { duration } : {}),
    }));
  },
});

/** Другой файл на том же месте: клипы на таймлайне и папка сохраняются. */
export const relinkMedia = defineCommand({
  id: 'library.relinkMedia',
  args: z.object({ id, assetId: id, name: name.max(500), ...factsSchema }),
  run(doc, a) {
    const used = usedUntil(doc, a.id);
    // Новый файл короче уже смонтированного: клипам не хватило бы материала.
    if (a.duration && a.duration < used) refuse('SHORT_SOURCE');
    return updateRef(doc, a.id, (r) => ({
      ...without(without(without(r, 'duration'), 'kind'), 'hasAudio'),
      assetId: a.assetId,
      name: a.name,
      ...(a.kind ? { kind: a.kind } : {}),
      ...(a.hasAudio === undefined ? {} : { hasAudio: a.hasAudio }),
      ...(a.duration ? { duration: a.duration } : {}),
    }));
  },
});

export const createBin = defineCommand({
  id: 'library.createBin',
  args: z.object({ id, name, parentId: id.nullable() }),
  run(doc, a) {
    needBin(doc, a.parentId);
    return { ...doc, bins: { ...doc.bins, [a.id]: under({ id: a.id, name: a.name }, a.parentId) } };
  },
});

export const renameBin = defineCommand({
  id: 'library.renameBin',
  args: z.object({ id, name }),
  run(doc, a) {
    needBin(doc, a.id);
    return { ...doc, bins: { ...doc.bins, [a.id]: { ...doc.bins[a.id]!, name: a.name } } };
  },
});

export const moveBin = defineCommand({
  id: 'library.moveBin',
  args: z.object({ id, parentId: id.nullable() }),
  run(doc, a) {
    needBin(doc, a.id);
    needBin(doc, a.parentId);
    for (let p: string | undefined = a.parentId ?? undefined; p; p = doc.bins[p]?.parentId) if (p === a.id) refuse('CYCLE');
    return { ...doc, bins: { ...doc.bins, [a.id]: under(doc.bins[a.id]!, a.parentId) } };
  },
});

/** Содержимое не удаляется, а поднимается на уровень выше. */
export const removeBin = defineCommand({
  id: 'library.removeBin',
  args: z.object({ id }),
  run(doc, a) {
    needBin(doc, a.id);
    const parent = doc.bins[a.id]!.parentId;
    const { [a.id]: _gone, ...bins } = doc.bins;
    return {
      ...doc,
      bins: remap(bins, (b) => (b.parentId === a.id ? under(b, parent) : b)),
      mediaRefs: remap(doc.mediaRefs, (r) => (r.binId === a.id ? inBin(r, parent) : r)),
    };
  },
});

/** AI-01. Имена говорящих. Расшифровка хранит только номера: кто это, знает человек. */
export const nameVoices = defineCommand({
  id: 'library.nameVoices',
  args: z.object({ id: z.string().min(1).max(64), names: z.array(z.string().trim().max(200)).max(100) }),
  run(doc, a) {
    const { voices: _old, ...ref } = Object.hasOwn(doc.mediaRefs, a.id) ? doc.mediaRefs[a.id]! : refuse('NOT_FOUND');
    return { ...doc, mediaRefs: { ...doc.mediaRefs, [a.id]: { ...ref, ...(a.names.some(Boolean) ? { voices: a.names } : {}) } } };
  },
});
/** CC-02. Метка цвета, которой нет в файле или которая врёт. null: верить файлу. */
export const interpretMedia = defineCommand({
  id: 'library.interpretMedia',
  args: z.object({ ids: z.array(z.string().min(1).max(64)).min(1), colorSpace: z.enum(COLOR_TAGS).nullable() }),
  run(doc, a) {
    const mediaRefs = { ...doc.mediaRefs };
    for (const i of a.ids) {
      const ref = Object.hasOwn(mediaRefs, i) ? mediaRefs[i]! : refuse('NOT_FOUND');
      const { colorSpace: _old, ...rest } = ref.interpretation;
      mediaRefs[i] = { ...ref, interpretation: a.colorSpace ? { ...rest, colorSpace: a.colorSpace } : rest };
    }
    return { ...doc, mediaRefs };
  },
});
