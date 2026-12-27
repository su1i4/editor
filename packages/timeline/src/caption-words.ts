import { tokensOf, type Item, type Tick } from '@editor/schema';

type Caption = NonNullable<Item['caption']>;
export type WordTime = [Tick, Tick];

/** Время слов, если его никто не мерил: по доле знаков. */
export function spreadWords(content: string, from: Tick, to: Tick): WordTime[] {
  const tokens = tokensOf(content);
  const total = tokens.reduce((n, t) => n + t.text.length + 1, 0);
  let at = 0;
  return tokens.map((t) => {
    const a = from + Math.round(((to - from) * at) / total);
    at += t.text.length + 1;
    return [a, from + Math.round(((to - from) * at) / total)];
  });
}
/** Время слов реплики: записанное, а если его нет или текст с ним разошёлся, примерное. */
export const wordTimes = (c: Caption, duration: Tick): WordTime[] => (c.words?.length === tokensOf(c.content).length ? c.words.map(([a, b]) => [a, b]) : spreadWords(c.content, 0, duration));

const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** Человек поправил текст: слова, которые остались, помнят своё время и выделение, новые делят место между ними. */
export function rewrite(c: Caption, content: string, duration: Tick): Caption {
  const { words: _words, keys: _keys, ...rest } = c;
  if (!c.words && !c.keys) return { ...rest, content };
  const [old, now] = [tokensOf(c.content), tokensOf(content)];
  const times = wordTimes(c, duration);
  // Наибольшая общая часть: реплика короткая, квадрат здесь ничего не стоит.
  const same = Array.from({ length: old.length + 1 }, () => new Uint16Array(now.length + 1));
  for (let i = old.length - 1; i >= 0; i--) for (let k = now.length - 1; k >= 0; k--) same[i]![k] = bare(old[i]!.text) === bare(now[k]!.text) ? same[i + 1]![k + 1]! + 1 : Math.max(same[i + 1]![k]!, same[i]![k + 1]!);
  const source = new Array<number>(now.length).fill(-1);
  for (let i = 0, k = 0; i < old.length && k < now.length;) {
    if (bare(old[i]!.text) === bare(now[k]!.text)) source[k++] = i++;
    else if (same[i + 1]![k]! >= same[i]![k + 1]!) i++;
    else k++;
  }
  const words: WordTime[] = [];
  for (let k = 0; k < now.length;) {
    if (source[k]! >= 0) { words.push(times[source[k]!]!); k++; continue; }
    let end = k;
    while (end < now.length && source[end]! < 0) end++;
    const from = k ? words[k - 1]![1] : Math.min(times[0]?.[0] ?? 0, end < now.length ? times[source[end]!]![0] : 0);
    const to = end < now.length ? times[source[end]!]![0] : Math.max(from, times.at(-1)?.[1] ?? duration);
    // Места между соседями может не быть: слово заменили на два.
    words.push(...spreadWords(now.slice(k, end).map((t) => t.text).join(' '), Math.min(from, to), Math.max(from, to)));
    k = end;
  }
  const keys = c.keys?.flatMap((n) => { const k = source.indexOf(n); return k < 0 ? [] : [k]; });
  return { ...rest, content, ...(c.words ? { words } : {}), ...(keys?.length ? { keys } : {}) };
}

/** Оставляет слова, середина которых попала в промежуток. Время слов уже отсчитано от нужного начала. */
export function cutWords(c: Caption, from: Tick, to: Tick): Caption {
  const tokens = tokensOf(c.content);
  if (c.words?.length !== tokens.length) return c;
  const inside = c.words.map(([a, b]) => (a + b) / 2 >= from && (a + b) / 2 < to);
  const [first, last] = [inside.indexOf(true), inside.lastIndexOf(true)];
  const { keys, ...rest } = c;
  if (first < 0) return { ...rest, content: '', words: [] };
  const kept = keys?.filter((k) => k >= first && k <= last).map((k) => k - first);
  return { ...rest, content: c.content.slice(tokens[first]!.from, tokens[last]!.to), words: c.words.slice(first, last + 1), ...(kept?.length ? { keys: kept } : {}) };
}
