import { defaultCaptionStyle, EMOJI_FONT, frameDuration, type Item, type ProjectDoc, type Sequence, type Tick } from '@editor/schema';
import { endOf, expand, isFrozen, sequenceEnd, shortTransitions, sourceAt } from '@editor/timeline';
import { captionProblems, type CaptionRules } from './captions.js';
import { emptySpans } from './ranges.js';
import type { CheckInput, Problem, ProblemKey, Span, SpokenWord } from './types.js';

const MS = 240;
const SECOND = 240_000;
type Rule = (c: Context) => Problem[];
type Context = CheckInput & { seq: Sequence; step: Tick; spans: Span[]; end: Tick; shown: Item[]; heard: Item[]; inside: (i: { start: Tick; duration: Tick }) => boolean; rules?: CaptionRules | undefined };

/** Клипы, которые дают картинку: дорожка видна и не служит формой другому клипу. */
export function shownItems(seq: Sequence): Item[] {
  const forms = new Set(Object.values(seq.items).flatMap((i) => (i.enabled && i.matte ? [i.matte.trackId] : [])));
  return Object.values(seq.items).filter((i) => { const t = seq.tracks[i.trackId]!; return i.enabled && t.kind === 'video' && !t.hidden && !t.muted && !forms.has(t.id) && i.kind !== 'adjustment'; });
}
export function heardItems(seq: Sequence): Item[] {
  const solo = Object.values(seq.tracks).some((t) => t.kind === 'audio' && t.solo);
  return Object.values(seq.items).filter((i) => { const t = seq.tracks[i.trackId]!; return i.enabled && t.kind === 'audio' && !t.muted && (!solo || t.solo); });
}
/** Какой кусок исходника показывает клип. */
const sourceSpan = (i: Item): Span => { const [a, b] = [sourceAt(i, i.start), sourceAt(i, endOf(i))]; return { from: Math.min(a, b), to: Math.max(a, b) }; };
const seconds = (t: Tick) => Math.round((t / SECOND) * 10) / 10;

/** CH-01. Кадр, в котором ничего нет. Пробел, где пусто на всех дорожках сразу, закрывается кнопкой. */
const empty: Rule = ({ seq, spans, shown, step }) => {
  const free = Object.values(seq.tracks).filter((t) => !t.locked);
  return spans.flatMap((r) => emptySpans(shown, r.from, r.to)).filter((g) => g.to - g.from > step).map((g) => {
    const silent = free.length === Object.keys(seq.tracks).length && !Object.values(seq.items).some((i) => i.start < g.to && endOf(i) > g.from);
    return { rule: 'CH-01', key: 'gap', level: 'warn', strict: 'stop', at: g.from, to: g.to, values: { seconds: seconds(g.to - g.from) }, ...(silent ? { fix: [{ id: 'timeline.removeRange', args: { from: g.from, to: g.to, trackIds: seq.trackOrder, ripple: true } }] } : {}) } as Problem;
  });
};

/** CH-02. Обрывок, который мелькнёт. */
const flash: Rule = ({ seq, shown, step, inside }) => shown.filter((i) => i.kind === 'media' && inside(i) && i.duration < 6 * step).map((i) => ({
  rule: 'CH-02', key: 'flash', level: 'warn', strict: 'warn', at: i.start, itemId: i.id, values: { frames: Math.round(i.duration / step) }, fix: [{ id: 'timeline.removeItems', args: { ids: expand(seq, [i.id]), ripple: true } }],
}));

/** CH-03. Рез внутри слова. Если рядом стоит продолжение того же материала, слово целое. */
const words: Rule = ({ seq, heard, words, inside, step }) => {
  if (!words) return [];
  const out: Problem[] = [];
  for (const i of heard) {
    const list = i.mediaRefId ? words[i.mediaRefId] : undefined;
    if (!list?.length || !inside(i) || i.time.reverse || isFrozen(i)) continue;
    for (const edge of ['start', 'end'] as const) {
      const at = edge === 'start' ? i.start : endOf(i);
      const source = sourceAt(i, at);
      const goesOn = heard.some((x) => x.id !== i.id && x.mediaRefId === i.mediaRefId && (edge === 'start' ? endOf(x) === i.start && Math.abs(sourceAt(x, endOf(x)) - source) <= step : x.start === endOf(i) && Math.abs(sourceAt(x, x.start) - source) <= step));
      if (goesOn) continue;
      const w = cutWord(list, source);
      if (!w) continue;
      // Ближе целое слово: добираем его или убираем совсем.
      const [back, on] = [source - w.from, w.to - source];
      const pad = 80 * MS;
      const shift = edge === 'end' ? (on <= back ? on + pad : -(back + pad)) : (back <= on ? -(back + pad) : on + pad);
      out.push({ rule: 'CH-03', key: 'wordCut', level: 'warn', strict: 'stop', at: edge === 'end' ? at - step : at, itemId: i.id, values: { word: w.text },
        fix: [{ id: 'timeline.trimItems', args: { ids: expand(seq, [i.id]), edge, delta: Math.sign(shift) * Math.ceil(Math.abs(shift) / step) * step, ripple: true } }] });
    }
  }
  return out;
};
/** Слово, от которого рез оставил и отбросил больше 40 мс. */
export function cutWord(list: readonly SpokenWord[], at: Tick): SpokenWord | null {
  let [lo, hi] = [0, list.length];
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid]!.to <= at) lo = mid + 1; else hi = mid; }
  const w = list[lo];
  return w && at - w.from > 40 * MS && w.to - at > 40 * MS ? w : null;
}

/** CH-04. Один и тот же кусок исходника показан дважды. */
/** Картинку-заставку ставят дважды нарочно, её не трогаем. */
const repeats: Rule = ({ doc, shown, inside }) => {
  // Клип мог повторить сразу несколько: замечание одно, по самому длинному куску.
  const worst = new Map<string, { i: Item; both: Tick }>();
  const byRef = new Map<string, { i: Item; s: Span }[]>();
  for (const i of shown) if (i.mediaRefId && inside(i) && !isFrozen(i) && doc.mediaRefs[i.mediaRefId]?.kind !== 'image') { const list = byRef.get(i.mediaRefId) ?? []; list.push({ i, s: sourceSpan(i) }); byRef.set(i.mediaRefId, list); }
  for (const list of byRef.values()) {
    list.sort((a, b) => a.s.from - b.s.from);
    list.forEach((a, n) => {
      for (let k = n + 1; k < list.length && list[k]!.s.from < a.s.to; k++) {
        const b = list[k]!;
        const both = Math.min(a.s.to, b.s.to) - b.s.from;
        const later = a.i.start >= b.i.start ? a.i : b.i;
        // Один кадр в двух местах разом это приём: картинка в картинке, отражение, размытый фон.
        const together = Math.min(endOf(a.i), endOf(b.i)) > Math.max(a.i.start, b.i.start);
        if (both > SECOND / 2 && !together && both > (worst.get(later.id)?.both ?? 0)) worst.set(later.id, { i: later, both });
      }
    });
  }
  return [...worst.values()].map(({ i, both }) => ({ rule: 'CH-04', key: 'repeat', level: 'warn', strict: 'warn', at: i.start, itemId: i.id, values: { seconds: seconds(both) } }));
};

/** CH-05. */
const length: Rule = ({ brief, end }) => (brief?.target && Math.abs(end - brief.target) > brief.target * 0.05 ? [{ rule: 'CH-05', key: 'length', level: 'warn', strict: 'stop', values: { now: seconds(end), need: seconds(brief.target) } }] : []);

/** CH-06, вторая часть: реплика стоит не там, где говорят. */
const captionSync: Rule = ({ seq, words, heard, inside }) => {
  if (!words) return [];
  const spoken = heard.flatMap((i) => (i.mediaRefId && words[i.mediaRefId] ? spokenBy(i, words[i.mediaRefId]!) : [])).sort((a, b) => a.from - b.from);
  if (!spoken.length) return [];
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return Object.values(seq.items).filter((i) => i.caption && inside(i)).flatMap((i): Problem[] => {
    const first = plain(i.caption!.content.trim().split(/\s+/)[0] ?? '');
    // Ищем то же слово рядом: перевод и правленый текст с речью не сравнить, их не трогаем.
    const near = spoken.filter((w) => Math.abs(w.from - i.start) < 2 * SECOND && plain(w.text) === first).sort((a, b) => Math.abs(a.from - i.start) - Math.abs(b.from - i.start))[0];
    // Раньше речи реплику показывают нарочно, но не больше чем на полсекунды.
    const off = near ? i.start - near.from : 0;
    return near && first && (off > 200 * MS || off < -500 * MS) ? [{ rule: 'CH-06', key: 'captionShift', level: 'warn', strict: 'stop', at: i.start, itemId: i.id, values: { ms: Math.round(Math.abs(off) / MS) } }] : [];
  });
};
/** Где на секвенции стоит материал клипа. null: стоп-кадр или обратный ход, слов там не разобрать. */
export function placeOf(i: Item): { source: Span; at: (t: Tick) => Tick } | null {
  if (i.time.reverse || isFrozen(i)) return null;
  const source = sourceSpan(i);
  const speed = i.time.curve.value || 1;
  if (!i.time.curve.keys?.length) return { source, at: (t) => i.start + (t - i.sourceIn) / speed };
  return {
    source,
    at: (t) => {
      let [lo, hi] = [i.start, endOf(i)];
      while (hi - lo > MS) { const mid = (lo + hi) / 2; if (sourceAt(i, mid) < t) lo = mid; else hi = mid; }
      return lo;
    },
  };
}
/** Слова клипа в тиках секвенции: только те, что попали в него больше чем наполовину. Слова идут по порядку. */
export function spokenBy<T extends SpokenWord>(i: Item, list: readonly T[]): T[] {
  const p = placeOf(i);
  if (!p) return [];
  const { source, at } = p;
  let [lo, hi] = [0, list.length];
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid]!.from + list[mid]!.to < 2 * source.from) lo = mid + 1; else hi = mid; }
  const out: T[] = [];
  for (let k = lo; k < list.length && list[k]!.from + list[k]!.to < 2 * source.to; k++) {
    const w = list[k]!;
    out.push({ ...w, from: Math.round(Math.max(i.start, at(Math.max(w.from, source.from)))), to: Math.round(Math.min(endOf(i), at(Math.min(w.to, source.to)))) });
  }
  return out;
}

/** CH-07. */
const letters: Rule = ({ seq, shown, inside, missingLetters }) => {
  if (!missingLetters) return [];
  const captions = Object.values(seq.items).filter((i) => i.caption && !seq.tracks[i.trackId]!.hidden);
  return [...shown, ...captions].filter(inside).flatMap((i): Problem[] => {
    const [content, font] = i.text ? [i.text.content, i.text.style.font] : i.caption ? [i.caption.content, (seq.tracks[i.trackId]!.captions ?? defaultCaptionStyle()).style.font] : ['', ''];
    const lost = content && font !== EMOJI_FONT ? missingLetters(font, content).filter((c) => !/\s|\p{Extended_Pictographic}/u.test(c)) : [];
    return lost.length ? [{ rule: 'CH-07', key: 'letters', level: 'warn', strict: 'stop', at: i.start, itemId: i.id, values: { letters: [...new Set(lost)].slice(0, 8).join(' ') } }] : [];
  });
};

/** CH-08. Чинит мастер: разница уходит в его ручку. Пик выше нормы снимает лимитер, поэтому кнопка есть только у громкости. */
const loudness: Rule = ({ measured, seq }) => {
  const out: Problem[] = [];
  const { lufs, peakDb } = measured ?? {};
  if (typeof lufs === 'number' && Math.abs(lufs + 14) > 1) {
    const by = -14 - lufs;
    const now = seq.master?.gain;
    const safe = peakDb === undefined || peakDb + by <= -1;
    out.push({ rule: 'CH-08', key: lufs < -14 ? 'quiet' : 'loud', level: 'warn', strict: 'stop', values: { lufs: Math.round(lufs * 10) / 10 }, ...(safe && !now?.keys?.length ? { fix: [{ id: 'timeline.setStrip', args: { strip: 'master', param: 'gain', value: Math.min(16, (now?.value ?? 1) * 10 ** (by / 20)), at: 0 } }] } : {}) });
  }
  if (peakDb !== undefined && peakDb > -1) out.push({ rule: 'CH-08', key: 'peak', level: 'warn', strict: 'stop', values: { db: Math.round(peakDb * 10) / 10 } });
  return out;
};
/** CH-09. */
const masked: Rule = ({ measured }) => (measured?.balance ?? []).filter((b) => b.db < 12).map((b) => ({ rule: 'CH-09', key: 'musicLoud', level: 'warn', strict: 'warn', at: b.from, to: b.to, itemId: b.itemId, values: { db: Math.round(b.db) } }));
/** CH-10. */
const slow: Rule = ({ norms, shown, inside }) => (norms?.maxShot ? shown.filter((i) => i.kind === 'media' && inside(i) && i.duration > norms.maxShot!).map((i) => ({ rule: 'CH-10', key: 'longShot', level: 'warn', strict: 'warn', at: i.start, itemId: i.id, values: { seconds: seconds(i.duration), limit: seconds(norms.maxShot!) } })) : []);
/** CH-12. */
const handles: Rule = ({ doc, sequenceId, seq, inside, step }) => shortTransitions(doc, sequenceId).filter((x) => inside(seq.transitions[x.id]!)).map(({ id, lack }) => {
  const t = seq.transitions[id]!;
  const duration = t.duration - 2 * Math.ceil(lack / step) * step;
  return { rule: 'CH-12', key: 'transitionShort', level: 'warn', strict: 'stop', at: t.start, values: { frames: Math.ceil(lack / step) }, fix: [duration >= 4 * step ? { id: 'timeline.updateTransition', args: { transitionId: id, duration, align: 'center' } } : { id: 'timeline.removeTransitions', args: { transitionIds: [id] } }] };
});
/** CH-11, CH-13, CH-16: места, которые нашёл замер картинки. */
const picture: Rule = ({ doc, measured, shown }) => {
  const from = (list: Span[] | undefined, min: Tick, rule: string, key: ProblemKey): Problem[] => (list ?? []).filter((s) => s.to - s.from > min).map((s) => ({ rule, key, level: 'warn', strict: 'warn', at: s.from, to: s.to, values: { seconds: seconds(s.to - s.from) } }));
  // Стоп-кадр, картинка и титр стоят на месте нарочно.
  const live = (s: Span) => shown.some((i) => i.kind === 'media' && i.mediaRefId && !isFrozen(i) && doc.mediaRefs[i.mediaRefId]?.kind !== 'image' && i.start < s.to && endOf(i) > s.from);
  return [...from(measured?.faceCut, SECOND / 2, 'CH-11', 'faceCut'), ...from(measured?.dark, SECOND / 2, 'CH-13', 'dark'), ...from(measured?.frozen?.filter(live), SECOND / 2, 'CH-13', 'frozen'), ...from(measured?.hot, SECOND, 'CH-16', 'hot')];
};
/** CH-15. */
const required: Rule = ({ brief, shown, heard }) => [
  ...(brief?.files ?? []).filter((f) => ![...shown, ...heard].some((i) => i.mediaRefId === f.id)).map((f): Problem => ({ rule: 'CH-15', key: 'fileAbsent', level: 'warn', strict: 'stop', values: { name: f.name } })),
  ...(brief?.phrases ?? []).filter((p) => !heard.some((i) => { const s = sourceSpan(i); return i.mediaRefId === p.mediaRefId && s.from <= p.from + 80 * MS && s.to >= p.to - 80 * MS; })).map((p): Problem => ({ rule: 'CH-15', key: 'phraseAbsent', level: 'warn', strict: 'stop', values: { text: p.text.slice(0, 80) } })),
];

const RULES: Rule[] = [empty, flash, words, repeats, length, captionSync, letters, loudness, masked, slow, handles, picture, required];

/** Правила монтажа (раздел 37). Чистая функция: одни и те же замечания видят человек, окно экспорта и помощник. */
export function checkMontage(input: CheckInput, rules?: CaptionRules): Problem[] {
  const seq = input.doc.sequences[input.sequenceId];
  if (!seq) return [];
  const end = sequenceEnd(seq);
  if (!end) return [];
  const spans = input.ranges ?? [{ from: 0, to: end }];
  const inside = (i: { start: Tick; duration: Tick }) => spans.some((r) => i.start < r.to && i.start + i.duration > r.from);
  const c: Context = { ...input, seq, end, spans, inside, step: frameDuration(seq.fps), shown: shownItems(seq), heard: heardItems(seq), rules };
  return [...RULES.flatMap((r) => r(c)), ...captionProblems(seq, inside, rules)].sort((a, b) => (a.at ?? -1) - (b.at ?? -1));
}
export type { ProjectDoc };
