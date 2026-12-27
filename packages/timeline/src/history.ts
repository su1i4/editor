import type { ProjectDoc } from '@editor/schema';

/** Что стало с одной записью документа: клипом, дорожкой, файлом. undefined: записи нет. */
export type Change = { path: string[]; before: unknown; after: unknown };

const MAPS = ['bins', 'mediaRefs', 'styles'] as const;
const LATE = ['stills', 'analyses'] as const;
const SEQUENCE_MAPS = ['tracks', 'items', 'transitions', 'markers'] as const;

type Rec = Record<string, unknown>;

function diffMap(a: Rec, b: Rec, path: string[], out: Change[]): void {
  if (a === b) return;
  for (const k of Object.keys(a)) if (a[k] !== b[k]) out.push({ path: [...path, k], before: a[k], after: b[k] });
  for (const k of Object.keys(b)) if (!Object.hasOwn(a, k)) out.push({ path: [...path, k], before: undefined, after: b[k] });
}

/** Сравнивает по ссылкам, поэтому работает быстро даже на тысячах клипов. */
export function diff(a: ProjectDoc, b: ProjectDoc): Change[] {
  const out: Change[] = [];
  if (a.sequenceOrder !== b.sequenceOrder) out.push({ path: ['sequenceOrder'], before: a.sequenceOrder, after: b.sequenceOrder });
  for (const m of MAPS) diffMap(a[m], b[m], [m], out);
  // В старых проектах этих разделов нет: раздел появился или пропал целиком.
  for (const m of LATE) {
    const [x, y] = [a[m], b[m]];
    if (x && y) diffMap(x, y, [m], out);
    else if (x !== y) out.push({ path: [m], before: x, after: y });
  }
  if (a.sequences === b.sequences) return out;
  for (const id of new Set([...Object.keys(a.sequences), ...Object.keys(b.sequences)])) {
    const x = a.sequences[id];
    const y = b.sequences[id];
    if (x === y) continue;
    if (!x || !y) {
      out.push({ path: ['sequences', id], before: x, after: y });
      continue;
    }
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const [p, q] = [(x as Rec)[k], (y as Rec)[k]];
      if (p === q) continue;
      const path = ['sequences', id, k];
      if ((SEQUENCE_MAPS as readonly string[]).includes(k)) diffMap(p as Rec, q as Rec, path, out);
      else out.push({ path, before: p, after: q });
    }
  }
  return out;
}

export const invert = (changes: Change[]): Change[] =>
  changes.map((c) => ({ path: c.path, before: c.after, after: c.before })).reverse();

export function apply(doc: ProjectDoc, changes: Change[]): ProjectDoc {
  // Каждый объект на пути копируем один раз за вызов.
  const fresh = new Set<object>();
  const own = (o: Rec): Rec => {
    if (fresh.has(o)) return o;
    const copy = { ...o };
    fresh.add(copy);
    return copy;
  };
  const root = own(doc as unknown as Rec);
  for (const { path, after } of changes) {
    let at = root;
    for (const key of path.slice(0, -1)) {
      const next = at[key];
      // Запись, внутри которой меняли поле, удалил кто-то другой.
      if (typeof next !== 'object' || next === null) return doc;
      at = at[key] = own(next as Rec) as Rec;
    }
    const last = path.at(-1)!;
    if (after === undefined) delete at[last];
    else at[last] = after;
  }
  return root as unknown as ProjectDoc;
}
