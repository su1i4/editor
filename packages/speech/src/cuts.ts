import { heardItems, type Span } from '@editor/checks';
import { frameDuration, type Sequence, type SpeechLanguage, type Tick } from '@editor/schema';
import { endOf } from '@editor/timeline';
import { plainWord, SECOND, subtract, union, voiceOn, type Said, type Transcripts } from './words.js';

const MS = SECOND / 1000;
/** Столько тишины остаётся вокруг слов: согласная в начале и хвост в конце модели слышны хуже, чем человеку. */
const PAD = 60 * MS;
/** Пауза длиннее уже не часть фразы: вместе со словами её не вырезаем. */
const BREATH = 1.2 * SECOND;

/**
 * TX-30. Что вырезать, чтобы исчезли слова с номерами from..to-1. Уходят они и пауза после них, а пауза перед ними остаётся:
 * между соседями получается та же тишина, что была. Края стоят по кадрам и чужих слов не задевают.
 */
export function spanOf(words: readonly Said[], from: number, to: number, seq: Pick<Sequence, 'fps'>): Span {
  const step = frameDuration(seq.fps);
  const picked = words.slice(from, to);
  const [first, last] = [Math.min(...picked.map((w) => w.from)), Math.max(...picked.map((w) => w.to))];
  const before = Math.max(0, ...words.slice(Math.max(0, from - 8), from).map((w) => w.to));
  const after = words[to]?.from ?? Infinity;
  const up = (t: Tick) => Math.ceil(t / step) * step;
  const down = (t: Tick) => Math.floor(t / step) * step;
  let a = Math.max(before, first - PAD);
  // Кадр может быть длиннее промежутка между словами: тогда ближайшая граница к началу слова.
  a = up(a) <= first ? up(a) : Math.round(first / step) * step;
  const gap = after - last;
  // Сколько отступили слева, столько же оставляем справа: тогда между соседями останется прежняя пауза.
  let b = gap <= 0 ? after : gap > BREATH ? last + PAD : after - Math.min(gap, Math.max(0, first - a));
  b = Math.round(b / step) * step;
  if (b > after && down(after) >= last) b = down(after);
  if (b < last && last <= down(after)) b = up(last);
  return { from: a, to: Math.max(a + step, b) };
}
/** Номера выбранных слов, собранные в куски подряд. */
export function runsOfWords(picked: Iterable<number>): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const n of [...picked].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && n <= last.to) last.to = Math.max(last.to, n + 1);
    else out.push({ from: n, to: n + 1 });
  }
  return out;
}
export const spansOfWords = (words: readonly Said[], picked: Iterable<number>, seq: Pick<Sequence, 'fps'>): Span[] => union(runsOfWords(picked).map((r) => spanOf(words, r.from, r.to, seq)));
export const lengthOf = (spans: readonly Span[]): Tick => spans.reduce((n, s) => n + s.to - s.from, 0);

/**
 * Дорожки, которые при вырезании остаются на месте: музыка и фон. Это звук без расшифровки и без картинки в связке,
 * либо клипы с ролью «музыка». Шум с камеры сюда не попадает: он связан со своим видео.
 */
export function backgroundTracks(seq: Sequence, transcripts: Transcripts): string[] {
  const items = Object.values(seq.items);
  const linked = new Set(items.filter((i) => i.linkId && seq.tracks[i.trackId]?.kind === 'video').map((i) => i.linkId));
  return seq.trackOrder.filter((t) => {
    const own = items.filter((i) => i.trackId === t);
    return seq.tracks[t]!.kind === 'audio' && own.length > 0 && own.every((i) => i.audio?.role === 'music' || (i.audio?.role !== 'speech' && !(i.mediaRefId && transcripts[i.mediaRefId]) && !(i.linkId && linked.has(i.linkId))));
  });
}

export type Pause = Span & { /** Сколько длится сама пауза, вместе с тем, что останется. */ whole: Tick };
/**
 * «Убрать паузы длиннее N секунд». Пауза это место, где звучит расшифрованный клип, а голоса в нём нет.
 * Где играет что-то ещё, например звук перебивки, не трогаем. keep: сколько тишины оставить вместо паузы.
 */
export function pausesOf(seq: Sequence, words: readonly Said[], transcripts: Transcripts, o: { min: Tick; keep: Tick; background: readonly string[] }): Pause[] {
  const step = frameDuration(seq.fps);
  const quiet = new Set(o.background);
  const heard = heardItems(seq).filter((i) => !quiet.has(i.trackId));
  const known = (i: (typeof heard)[number]) => !!(i.mediaRefId && transcripts[i.mediaRefId]);
  const place = (list: typeof heard) => union(list.map((i) => ({ from: i.start, to: endOf(i) })));
  const loud = union([...words, ...voiceOn(seq, transcripts), ...place(heard.filter((i) => !known(i)))]);
  const covered = place(heard.filter(known));
  const [starts, ends] = [new Set(covered.map((x) => x.from)), new Set(covered.map((x) => x.to))];
  return subtract(covered, loud).filter((g) => g.to - g.from >= o.min).flatMap((g) => {
    // Тишину делим поровну между краями. У края материала её оставляем только со стороны слов, иначе от клипа останется обрывок.
    const [head, tail] = [starts.has(g.from) ? 0 : o.keep / 2, ends.has(g.to) ? 0 : o.keep / 2];
    const [from, to] = [Math.ceil((g.from + head) / step) * step, Math.floor((g.to - tail) / step) * step];
    return to > from ? [{ from, to, whole: g.to - g.from }] : [];
  });
}

// ---------- слова-паразиты ----------

/** sound: «э-э», «мм». repeat: запнулся и повторил. word: «ну», «короче», бывает и по делу. */
export type Filler = { from: number; to: number; kind: 'sound' | 'repeat' | 'word'; text: string };
const SOUND = /^(э+м*|м{2,}|ы+|а{2,}|хм+|гм+|у{2,}|uh+m*|u+m+|er+m*|h+m+|m{2,})$/u;
const HABITS: Record<SpeechLanguage, string[]> = {
  ru: ['ну', 'вот', 'короче', 'типа', 'как бы', 'это самое', 'так сказать', 'в общем', 'в общем то', 'значит', 'собственно', 'то есть', 'как его', 'скажем так', 'на самом деле'],
  ky: ['жанагы', 'баягы', 'анан', 'эми', 'ошентип', 'мындай айтканда', 'кандай десем', 'тиги', 'ну', 'короче', 'типа', 'вот'],
  en: ['like', 'you know', 'i mean', 'basically', 'actually', 'literally', 'sort of', 'kind of', 'so yeah'],
};
const LONGEST = 3;

export function fillersOf(words: readonly Said[], languageOf: (mediaRefId: string) => SpeechLanguage): Filler[] {
  const out: Filler[] = [];
  const all = words.map((w) => plainWord(w.text));
  const habits = Object.fromEntries(Object.entries(HABITS).map(([l, list]) => [l, new Set(list.map((x) => x.split(' ').map(plainWord).join(' ')))])) as Record<SpeechLanguage, Set<string>>;
  for (let n = 0; n < words.length; n++) {
    const w = words[n]!;
    const add = (kind: Filler['kind'], size = 1) => { out.push({ from: n, to: n + size, kind, text: words.slice(n, n + size).map((x) => x.text).join(' ') }); n += size - 1; };
    if (SOUND.test(all[n]!)) { add('sound'); continue; }
    const next = words[n + 1];
    const near = next && next.speaker === w.speaker && next.from - w.to < 0.6 * SECOND;
    // Повтор убираем, только когда это точно запинка: короткое слово или слово, которое модель сама выбросила из чистовика.
    // «Очень-очень» и кыргызские парные слова говорят нарочно.
    if (near && all[n] && all[n] === all[n + 1] && (w.extra || (all[n]!.length <= 3 && !/^(да|нет|ха|хи|но|no|bye|\d+)$/u.test(all[n]!)))) { add('repeat'); continue; }
    const mine = habits[languageOf(w.mediaRefId)];
    for (let size = LONGEST; size > 0; size--) if (n + size <= words.length && mine.has(all.slice(n, n + size).join(' '))) { add('word', size); break; }
  }
  return out;
}
