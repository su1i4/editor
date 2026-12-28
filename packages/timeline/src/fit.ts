import type { Item, ProjectDoc, Sequence, Transition } from '@editor/schema';

const place = (i: Item) => [i.trackId, i.start, i.duration, i.sourceIn, i.mediaRefId ?? ''].join();
const link = (t: Transition) => JSON.stringify(t);

/**
 * Отпечаток правки: какие из прежних клипов она трогает, где они стояли и куда встали.
 * Команды вроде «вырезать отрезок» ложатся на любой документ, но в чужом месте вырежут не то.
 * Помощник считает отпечаток по своей копии, вкладка по нынешнему документу. Не совпали: правку надо пересчитать.
 */
export function printOf(before: ProjectDoc, after: ProjectDoc, sequenceId: string): string {
  const [a, b] = [before.sequences[sequenceId], after.sequences[sequenceId]] as [Sequence | undefined, Sequence | undefined];
  if (!a || !b) return 'нет';
  const lines: string[] = [];
  for (const i of Object.values(a.items)) {
    const now = b.items[i.id];
    if (now === i) continue;
    if (!now) lines.push(`-${i.id} ${place(i)}`);
    else { const [p, q] = [place(i), place(now)]; if (p !== q) lines.push(`${i.id} ${p}>${q}`); else if (JSON.stringify(i) !== JSON.stringify(now)) lines.push(i.id); }
  }
  let added = 0;
  for (const i of Object.values(b.items)) if (!a.items[i.id]) { lines.push(`+${place(i)}`); added++; }
  for (const t of Object.values(a.transitions)) { const now = b.transitions[t.id]; if (now !== t && (!now || link(now) !== link(t))) lines.push(`${link(t)}>${now ? link(now) : ''}`); }
  return `${lines.length}.${added}.${hash(lines.sort().join('\n'))}`;
}
/** 53 бита хватает: это защита от чужой правки, а не от подделки. */
function hash(s: string): string {
  let [h, g] = [0xdeadbeef, 0x41c6ce57];
  for (let n = 0; n < s.length; n++) { const c = s.charCodeAt(n); h = Math.imul(h ^ c, 2654435761); g = Math.imul(g ^ c, 1597334677); }
  h = Math.imul(h ^ (h >>> 16), 2246822507) ^ Math.imul(g ^ (g >>> 13), 3266489909);
  g = Math.imul(g ^ (g >>> 16), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
  return (4294967296 * (2097151 & g) + (h >>> 0)).toString(36);
}
