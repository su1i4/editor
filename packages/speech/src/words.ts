import type { Sequence, SpeechWord, Tick, Transcript } from '@editor/schema';
import { heardItems, placeOf, spokenBy, type Span } from '@editor/checks';
import { endOf } from '@editor/timeline';

/** Слово на таймлайне. from и to в тиках секвенции, index: каким по счёту оно было в расшифровке файла, lull: сколько перед ним молчали в записи. */
export type Said = SpeechWord & { itemId: string; mediaRefId: string; index: number; lull: Tick };
export type Transcripts = Readonly<Record<string, Transcript>>;
export const SECOND = 240_000;

const numbered = new WeakMap<Transcript, (SpeechWord & Pick<Said, 'index' | 'lull'>)[]>();
const withIndex = (t: Transcript) => numbered.get(t) ?? numbered.set(t, t.words.map((w, index) => ({ ...w, index, lull: index ? w.from - t.words[index - 1]!.to : 0 }))).get(t)!;

/** Всё, что говорят в ролике, по порядку. Слышно ровно то, что слышит зритель: выключенные дорожки не в счёт. */
export function saidOn(seq: Sequence, transcripts: Transcripts): Said[] {
  const out: Said[] = [];
  for (const i of heardItems(seq)) {
    const t = i.mediaRefId ? transcripts[i.mediaRefId] : undefined;
    if (t) for (const w of spokenBy(i, withIndex(t))) out.push({ ...w, itemId: i.id, mediaRefId: i.mediaRefId! });
  }
  out.sort((a, b) => a.from - b.from || a.to - b.to);
  // Один файл на двух дорожках, например левый и правый канал: слово одно.
  return out.filter((w, n) => { for (let k = n - 1; k >= 0 && w.from - out[k]!.from < SECOND / 25; k--) if (out[k]!.mediaRefId === w.mediaRefId && out[k]!.index === w.index) return false; return true; });
}

// ---------- промежутки ----------

export function union(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans.filter((x) => x.to > x.from).sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ from: s.from, to: s.to });
  }
  return out;
}
/** Из a вычитает b. Оба набора уже без наложений и по порядку. */
export function subtract(a: readonly Span[], b: readonly Span[]): Span[] {
  const out: Span[] = [];
  let k = 0;
  for (const s of a) {
    let at = s.from;
    while (k < b.length && b[k]!.to <= at) k++;
    for (let n = k; n < b.length && b[n]!.from < s.to; n++) {
      if (b[n]!.from > at) out.push({ from: at, to: b[n]!.from });
      at = Math.max(at, b[n]!.to);
    }
    if (at < s.to) out.push({ from: at, to: s.to });
  }
  return out;
}
/** Где в клипах звучит голос, даже если слов там модель не разобрала: смех, вздох, чужая речь. */
export function voiceOn(seq: Sequence, transcripts: Transcripts): Span[] {
  return union(heardItems(seq).flatMap((i) => {
    const t = i.mediaRefId ? transcripts[i.mediaRefId] : undefined;
    const p = t && placeOf(i);
    if (!p) return [];
    return t.speech.filter((s) => s.to > p.source.from && s.from < p.source.to).map((s) => ({ from: Math.max(i.start, p.at(Math.max(s.from, p.source.from))), to: Math.min(endOf(i), p.at(Math.min(s.to, p.source.to))) }));
  }));
}

// ---------- документ ----------

/** Абзац расшифровки: один человек, одна мысль. from и to: номера слов. */
export type Paragraph = { from: number; to: number; speaker: number; start: Tick; end: Tick };
export const endsSentence = (text: string) => /[.!?…]["»”')\]]*$/u.test(text);

/**
 * TX-30. Новый абзац: сменился говорящий, долгая пауза или длинный абзац дошёл до конца предложения.
 * Монтаж абзацы не склеивает: пауза считается и та, что была в записи, а переставленный кусок остаётся отдельным.
 */
export function paragraphsOf(words: readonly Said[], o: { pause?: Tick; long?: number } = {}): Paragraph[] {
  const { pause = 1.5 * SECOND, long = 60 } = o;
  const out: Paragraph[] = [];
  let from = 0;
  for (let n = 1; n <= words.length; n++) {
    const [a, b] = [words[n - 1]!, words[n]];
    const gap = b ? Math.max(b.from - a.to, b.lull) : 0;
    const stop = !b || b.speaker !== a.speaker || b.mediaRefId !== a.mediaRefId || b.index <= a.index || gap > 2 * pause || (endsSentence(a.text) && (gap > pause || n - from >= long)) || n - from >= long * 4;
    if (!stop) continue;
    out.push({ from, to: n, speaker: a.speaker, start: words[from]!.from, end: Math.max(...words.slice(from, n).map((w) => w.to)) });
    from = n;
  }
  return out;
}

const plainWord = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, '');
export { plainWord };
/** Поиск: слова запроса подряд, последнее можно не дописывать. Возвращает номера первых слов. */
export function findWords(words: readonly Said[], query: string): number[] {
  const ask = query.split(/\s+/).map(plainWord).filter(Boolean);
  if (!ask.length) return [];
  const all = words.map((w) => plainWord(w.text));
  return all.flatMap((_, n) => (ask.every((q, k) => (k === ask.length - 1 ? all[n + k]?.startsWith(q) : all[n + k] === q)) ? [n] : []));
}
