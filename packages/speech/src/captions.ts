import type { CaptionRules } from '@editor/checks';
import type { Tick } from '@editor/schema';
import { endsSentence, plainWord, SECOND, type Said } from './words.js';

export type AutoCue = { start: Tick; end: Tick; text: string; speaker: number; words: [Tick, Tick][]; keys?: number[] };
export type AutoCaptions = {
  rules: CaptionRules;
  /** Кадр секвенции, тики. */
  step: Tick;
  /** Не больше стольких слов разом: ролик для телефона любит по одному-три. 0: без предела. */
  maxWords?: number;
};

/** После этих слов строку не рвём: они тянутся к следующему. */
const STICKY = new Set('в во на с со к ко о об от до из за по под над при про для без и а но или что как не ни же бы то если когда чтобы the a an of to in on at for and or but is are my your his her our their this that'.split(' '));
/** Кыргызские послелоги и частицы, наоборот, тянутся к прошлому слову. */
const TAIL = new Set('менен үчүн эмес деп да де та го гой эле экен бекен керек болот'.split(' '));
const PHRASE = 0.8 * SECOND;

/** Насколько плохо рвать между словами a и b. */
function seam(a: Said, b: Said): number {
  if (endsSentence(a.text)) return 0;
  let cost = /[,;:–—-]$/u.test(a.text) ? 1.2 : 4;
  if (STICKY.has(plainWord(a.text))) cost += 3;
  if (TAIL.has(plainWord(b.text))) cost += 3;
  return Math.max(0, cost - Math.min(1, (b.from - a.to) / (0.4 * SECOND)) * 2);
}

/** Делит реплику на строки: поровну, по смыслу, нижняя строка не короче верхней. null: в правила не влезла. */
export function linesOf(words: readonly Said[], rules: Pick<CaptionRules, 'chars' | 'lines'>): string | null {
  const text = words.map((w) => w.text);
  const width = (from: number, to: number) => text.slice(from, to).reduce((n, t) => n + t.length + 1, -1);
  if (width(0, text.length) <= rules.chars) return text.join(' ');
  // cost[k][n]: лучшая разбивка первых n слов на k строк.
  const best: { cost: number; at: number }[][] = [[{ cost: 0, at: 0 }]];
  let found: { cost: number; k: number } | null = null;
  for (let k = 1; k <= rules.lines; k++) {
    best[k] = [];
    for (let n = 1; n <= text.length; n++) {
      for (let from = 0; from < n; from++) {
        const was = best[k - 1]![from];
        const w = width(from, n);
        if (!was || w > rules.chars) continue;
        const cost = was.cost + (1 - w / rules.chars) ** 2 * 3 + (n < text.length ? seam(words[n - 1]!, words[n]!) * 0.5 : 0) + (from && w < width(best[k - 1]![from]!.at, from) ? 0.3 : 0);
        if (!best[k]![n] || cost < best[k]![n]!.cost) best[k]![n] = { cost, at: from };
      }
    }
    const end = best[k]![text.length];
    if (end && (!found || end.cost < found.cost)) found = { cost: end.cost, k };
  }
  if (!found) return null;
  const rows: string[] = [];
  for (let n = text.length, { k } = found; k > 0; k--) { const { at } = best[k]![n]!; rows.unshift(text.slice(at, n).join(' ')); n = at; }
  return rows.join('\n');
}

/** TX-20. Реплики из слов расшифровки по правилам TX-22: помещаются в строки, успевают прочитаться, рвутся по смыслу. */
export function captionsFrom(said: readonly Said[], o: AutoCaptions): AutoCue[] {
  const words = said.filter((w) => !w.extra);
  const { rules, step } = o;
  const max = o.maxWords || Infinity;
  const cues: AutoCue[] = [];
  let begin = 0;
  for (let n = 1; n <= words.length; n++) {
    const [a, b] = [words[n - 1]!, words[n]];
    if (b && b.speaker === a.speaker && b.from - a.to <= PHRASE) continue;
    group(words.slice(begin, n));
    begin = n;
  }

  function group(w: Said[]): void {
    const best: { cost: number; from: number; text: string }[] = [];
    for (let n = 1; n <= w.length; n++) {
      let inner = 0;
      for (let from = n - 1; from >= 0 && n - from <= max; from--) {
        // Точка внутри реплики хуже, чем на её конце.
        if (from < n - 1 && endsSentence(w[from]!.text)) inner += 2.5;
        const part = w.slice(from, n);
        const chars = part.reduce((s, x) => s + x.text.length + 1, -1);
        const alone = n - from === 1;
        if (chars > rules.chars * rules.lines && !alone) break;
        // Слово длиннее строки одно всё равно показать надо.
        const text = linesOf(part, rules) ?? (alone ? part[0]!.text : null);
        if (text === null) continue;
        const seconds = ((n < w.length ? w[n]!.from : part.at(-1)!.to + 0.4 * SECOND) - part[0]!.from) / SECOND;
        const full = max < Infinity ? (n - from) / max : Math.min(1, chars / (rules.chars * Math.min(2, rules.lines)));
        const cost = (from ? (best[from - 1]?.cost ?? Infinity) : 0) + 1 + inner + (n < w.length ? seam(w[n - 1]!, w[n]!) : 0) + (1 - full) ** 2 * 2
          + Math.max(0, rules.minSeconds - seconds) * 6 + Math.max(0, chars / Math.max(0.05, seconds) - rules.speed) * 0.4;
        if (!best[n - 1] || cost < best[n - 1]!.cost) best[n - 1] = { cost, from, text };
      }
    }
    const own: AutoCue[] = [];
    for (let n = w.length; n > 0;) {
      const { from, text } = best[n - 1]!;
      const part = w.slice(from, n);
      own.unshift({ start: part[0]!.from, end: Math.max(...part.map((x) => x.to)), text, speaker: part[0]!.speaker, words: part.map((x) => [x.from, x.to]) });
      n = from;
    }
    cues.push(...own);
  }

  cues.sort((a, b) => a.start - b.start);
  cues.forEach((c, n) => {
    const next = cues[n + 1]?.start ?? Infinity;
    c.start = Math.round(c.start / step) * step;
    const letters = c.text.replace(/\n/g, ' ').length;
    // Реплика держится, пока её не дочитают, но не дольше секунды после слов и не поверх следующей.
    const wanted = Math.min(c.end + SECOND, Math.max(c.end + 0.15 * SECOND, c.start + rules.minSeconds * SECOND, c.start + (letters / rules.speed) * SECOND));
    const limit = next - rules.gap * step;
    // Совсем короткая пауза между репликами мигает: смыкаем их.
    const end = next - Math.min(wanted, next) < 0.3 * SECOND ? next : Math.min(wanted, limit);
    c.end = Math.max(c.start + step, Math.round(end / step) * step);
    c.words = c.words.map(([a, b]) => [a - c.start, b - c.start]);
  });
  return cues;
}

const COMMON = new Set('который которая которые потому сейчас сегодня просто можно нужно больше только после очень будет должен должны говорит сказать человек вообще конечно например ошондой ошондуктан кийинки about because really people should would could there their something'.split(' '));
/** TX-23. Что в реплике стоит выделить: число или самое весомое длинное слово. Человек потом правит сам. */
export function keywordsOf(text: string): number[] {
  const raw = text.split(/\s+/);
  const words = raw.map(plainWord);
  // Имя или название весомее обычного слова той же длины.
  const weight = (n: number) => (words[n] ? words[n]!.length + (n > 0 && /^[«"(]*\p{Lu}/u.test(raw[n]!) && !endsSentence(raw[n - 1]!) ? 3 : 0) : 0);
  const digits = words.flatMap((w, n) => (/\d/.test(w) ? [n] : []));
  if (digits.length) return digits.slice(0, 2);
  let best = -1;
  words.forEach((w, n) => { if (weight(n) >= 7 && !COMMON.has(w) && weight(n) > weight(best)) best = n; });
  return best < 0 ? [] : [best];
}
