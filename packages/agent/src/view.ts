import type { Item, ProjectDoc, Sequence, Tick, Transition } from '@editor/schema';
import { nearestCut, endOf, isFrozen, sequenceEnd, speedOf, usedOf } from '@editor/timeline';
import { plainWord, saidOn } from '@editor/speech';
import { trackNames } from './refs.js';
import type { Part, Session, World } from './types.js';

/** Время для модели: секунды с двумя знаками. */
export const sec = (t: Tick): string => (t / 240_000).toFixed(2).replace(/\.?0+$/, '') + 's';
const span = (a: Tick, b: Tick) => `${sec(a)}–${sec(b)}`;
/** Слова из файла не могут закрыть нашу пометку и притвориться указанием. */
export const safe = (s: string): string => s.replace(/[<>]/g, (c) => (c === '<' ? '‹' : '›')).replace(/\s+/g, ' ').trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const num = (v: number) => Math.round(v * 1000) / 1000;
const animated = (a: { value: unknown; keys?: readonly unknown[] | undefined }) => (a.keys?.length ? `ключей ${a.keys.length}` : typeof a.value === 'number' ? String(num(a.value)) : JSON.stringify(a.value));

export function clipLine(s: Session, i: Item, words: Map<string, string>): string {
  const { refs, doc } = s;
  const bits = [`${refs.short(i.id, 'c')} ${span(i.start, endOf(i))}`];
  if (i.mediaRefId) bits.push(`${refs.short(i.mediaRefId, 'f')}[${span(i.sourceIn, i.sourceIn + usedOf(i))}]`);
  if (i.kind !== 'media') bits.push(i.kind);
  const written = i.text?.content ?? i.caption?.content;
  if (written) bits.push(`текст: «${cut(safe(written), 200)}»`);
  if (i.shape) bits.push(`фигура ${i.shape.kind}`);
  if (i.sequenceId) bits.push(`секвенция ${refs.short(i.sequenceId, 'q')}`);
  if (!i.enabled) bits.push('выключен');
  if (isFrozen(i)) bits.push('стоп-кадр');
  else if (i.time.curve.keys?.length) bits.push('кривая скорости');
  else if (Math.abs(speedOf(i) - 1) > 0.001) bits.push(`скорость ${num(speedOf(i))}`);
  if (i.time.reverse) bits.push('задом наперёд');
  if (doc.sequences[s.world.focus.sequenceId]!.tracks[i.trackId]?.kind === 'video' && i.kind !== 'caption') {
    const m = i.motion;
    if (m.x.keys?.length || m.y.keys?.length || m.x.value !== 0.5 || m.y.value !== 0.5) bits.push(`место ${animated(m.x)}, ${animated(m.y)}`);
    if (m.scaleX.keys?.length || m.scaleX.value !== 1) bits.push(`масштаб ${animated(m.scaleX)}`);
    if (i.opacity.keys?.length || i.opacity.value !== 1) bits.push(`непрозрачность ${animated(i.opacity)}`);
  }
  if (i.audio) {
    if (i.audio.gain.keys?.length || i.audio.gain.value !== 1) bits.push(`громкость ${animated(i.audio.gain)}`);
    if (i.audio.role) bits.push(i.audio.role);
    if (i.audio.fadeIn) bits.push(`появление ${sec(i.audio.fadeIn)}`);
    if (i.audio.fadeOut) bits.push(`затухание ${sec(i.audio.fadeOut)}`);
  }
  if (i.effects.length) bits.push(`эффекты: ${i.effects.map((e) => `${refs.short(e.id, 'e')} ${e.type}${e.enabled ? '' : ' выкл'}`).join(', ')}`);
  if (s.world.focus.protect.includes(i.id)) bits.push('ЗАЩИЩЁН');
  const said = words.get(i.id);
  if (said) bits.push(`говорят: «${cut(safe(said), 240)}»`);
  return bits.join(' · ');
}

/** Таймлайн вместе со словами: голый список клипов модели ничего не говорит. */
export function timelineText(s: Session, o: { from?: Tick; to?: Tick; limit?: number } = {}): string {
  const seq = s.doc.sequences[s.world.focus.sequenceId]!;
  const [from, to, limit] = [o.from ?? 0, o.to ?? Infinity, o.limit ?? 250];
  s.refs.learn(s.doc, seq.id);
  const names = trackNames(seq);
  const words = new Map<string, string[]>();
  for (const w of saidOn(seq, s.world.transcripts)) (words.get(w.itemId) ?? words.set(w.itemId, []).get(w.itemId)!).push(w.text);
  const said = new Map([...words].map(([k, v]) => [k, v.join(' ')]));
  const lines = [`Секвенция ${s.refs.short(seq.id, 'q')} «${safe(seq.name)}», ${seq.width}×${seq.height}, ${num(seq.fps.num / seq.fps.den)} к/с, длина ${sec(sequenceEnd(seq))}`];
  let left = limit;
  for (const id of seq.trackOrder) {
    const t = seq.tracks[id]!;
    const items = Object.values(seq.items).filter((i) => i.trackId === id && i.start < to && endOf(i) > from).sort((a, b) => a.start - b.start);
    const marks = [t.locked && 'ЗАМОК', t.muted && 'звук выкл', t.hidden && 'скрыта', t.kind === 'caption' && `субтитры ${t.language ?? ''}${t.captions ? `, размер ${t.captions.style.size}, ${t.captions.dock}, цвет ${JSON.stringify(t.captions.style.fill)}` : ''}`].filter(Boolean);
    lines.push(`${names.get(id)}${marks.length ? ` (${marks.join(', ')})` : ''}: ${items.length ? '' : 'пусто'}`);
    const shown = items.slice(0, Math.max(0, t.kind === 'caption' ? Math.min(left, 60) : left));
    left -= shown.length;
    lines.push(...shown.map((i) => `  ${clipLine(s, i, said)}`));
    if (shown.length < items.length) lines.push(`  …ещё ${items.length - shown.length}, читайте read_timeline по отрезкам`);
  }
  const transitions = Object.values(seq.transitions).filter((t) => t.start < to && t.start + t.duration > from).sort((a, b) => a.start - b.start);
  if (transitions.length) lines.push(`Переходы: ${transitions.slice(0, 80).map((t) => transitionLine(s, seq, t)).join('; ')}`);
  const markers = Object.values(seq.markers).filter((m) => m.kind !== 'beat' && m.at >= from && m.at < to).sort((a, b) => a.at - b.at);
  if (markers.length) lines.push(`Маркеры: ${markers.slice(0, 60).map((m) => `${s.refs.short(m.id, 'k')} ${sec(m.at)} «${cut(safe(m.name), 60)}»`).join('; ')}`);
  return lines.join('\n');
}
const transitionLine = (s: Session, seq: Sequence, t: Transition) => `${s.refs.short(t.id, 't')} ${t.type} ${span(t.start, t.start + t.duration)} на ${trackNames(seq).get(t.trackId)}`;

/** К чему относится просьба (AS-10, AS-11). Ближайшее считает код, а не модель. */
export function focusText(s: Session): string {
  const { focus } = s.world;
  const seq = s.doc.sequences[focus.sequenceId]!;
  const names = trackNames(seq);
  const at = focus.playhead;
  const picked = focus.selection.filter((i) => seq.items[i]);
  const under = Object.values(seq.items).filter((i) => i.start <= at && endOf(i) > at);
  const near = Object.values(seq.transitions).map((t) => ({ t, off: at < t.start ? t.start - at : at > t.start + t.duration ? at - t.start - t.duration : 0 })).sort((a, b) => a.off - b.off).slice(0, 2);
  const cutAt = seq.trackOrder.filter((t) => seq.tracks[t]!.kind === 'video').map((t) => nearestCut(seq, t, at)).filter((c) => c !== null).sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0];
  return [
    `Плейхед: ${sec(at)}`,
    `Выделено: ${picked.length ? picked.slice(0, 60).map((i) => `${s.refs.short(i, 'c')} на ${names.get(seq.items[i]!.trackId)}`).join(', ') : 'ничего'}`,
    `Отрезок I–O: ${focus.range ? span(focus.range.from, focus.range.to) : 'не задан'}`,
    `Под плейхедом: ${under.map((i) => `${s.refs.short(i.id, 'c')} на ${names.get(i.trackId)}`).join(', ') || 'пусто'}`,
    `Ближайшие переходы: ${near.map((n) => `${transitionLine(s, seq, n.t)}, в ${sec(n.off)} от плейхеда`).join('; ') || 'переходов нет'}`,
    `Ближайшая склейка: ${cutAt ? sec(cutAt.at) : 'нет'}`,
    ...(focus.protect.length ? [`Нельзя трогать: ${focus.protect.filter((i) => seq.items[i]).map((i) => s.refs.short(i, 'c')).join(', ')}`] : []),
  ].join('\n');
}

export function fileLines(s: Session): string {
  const used = new Set(Object.values(s.doc.sequences[s.world.focus.sequenceId]!.items).map((i) => i.mediaRefId));
  return Object.values(s.doc.mediaRefs).filter((r) => !r.matteOf).slice(0, 400).map((r) => {
    const f = s.world.files.find((x) => x.mediaRefId === r.id);
    const own = s.world.parts.filter((p) => p.mediaRefId === r.id);
    const bits = [`${s.refs.short(r.id, 'f')} «${safe(r.name)}»`, r.kind ?? 'вид неизвестен', ...(r.duration ? [sec(r.duration)] : []), ...(f?.width ? [`${f.width}×${f.height}`] : []), used.has(r.id) ? 'на таймлайне' : 'не использован'];
    if (r.kind !== 'image') bits.push(f?.speech ? `расшифрован, ${f.language}, фраз ${own.filter((p) => p.kind === 'phrase').length}` : 'не расшифрован');
    if (r.kind === 'video') bits.push(f?.shots ? `планов ${own.filter((p) => p.kind === 'shot').length}${f.described ? '' : ', без описаний'}` : 'планы не разобраны');
    if (r.voices?.some(Boolean)) bits.push(`голоса: ${r.voices.map((v, n) => `${n + 1} ${safe(v)}`).join(', ')}`);
    return bits.join(' · ');
  }).join('\n');
}

export function partLine(s: Session, p: Part, withFile = false): string {
  const file = withFile ? `${s.refs.short(p.mediaRefId, 'f')} ` : '';
  if (p.kind === 'phrase') return `${s.refs.short(p.id, 'p')} ${file}${span(p.from, p.to)} г${(p.meta.speaker ?? 0) + 1}: ${safe(p.text)}`;
  if (p.kind === 'sound') return `${file}${span(p.from, p.to)} ${p.meta.kind}, ${p.meta.db} дБ`;
  const seen = [p.meta.size, p.meta.who, p.meta.action, p.meta.place].filter(Boolean).map((x) => safe(String(x))).join('; ');
  return `${s.refs.short(p.id, 's')} ${file}${span(p.from, p.to)} оценка ${p.quality ?? '?'}${p.meta.people ? `, лиц ${p.meta.people}` : ''}: ${seen || 'без описания'}${p.meta.sign ? `; в кадре написано: «${safe(p.meta.sign)}»` : ''}`;
}

/** AS-32. Повторы одной фразы: сравниваем слова, окончания и порядок почти не важны. */
export function takesOf(parts: readonly Part[]): { best: Part; all: Part[] }[] {
  const list = parts.filter((p) => p.kind === 'phrase').map((p) => ({ p, words: p.text.split(/\s+/).map(plainWord).filter(Boolean).map((w) => w.slice(0, 5)) })).filter((x) => x.words.length >= 4);
  const groups: (typeof list)[] = [];
  for (const x of list) {
    const like = (y: (typeof list)[number]) => { const [a, b] = [new Set(x.words), new Set(y.words)]; let n = 0; for (const w of a) if (b.has(w)) n++; return n / Math.max(a.size, b.size) >= 0.7; };
    const home = groups.find((g) => like(g[0]!));
    if (home) home.push(x); else groups.push([x]);
  }
  // Чище тот, где слов больше всего и они идут без долгих остановок. При равенстве последний: его обычно и переговаривали ради качества.
  const score = (x: (typeof list)[number]) => x.words.length - (x.p.to - x.p.from) / 240_000 / Math.max(1, x.words.length);
  return groups.filter((g) => g.length > 1).map((g) => ({ best: g.reduce((a, b) => (score(b) >= score(a) - 0.05 ? b : a)).p, all: g.map((x) => x.p) }));
}

/** Сколько токенов займёт текст. Кириллица дороже латиницы, берём с запасом. */
export const tokens = (s: string): number => Math.ceil(s.length / 2.6);

/** Материал целиком, если помещается. Не помещается: остаётся поиск и чтение по файлам. */
export function materialText(s: Session, budget: number): string {
  const w: World = s.world;
  const blocks: string[] = [];
  let left = budget;
  const used = new Set(Object.values(s.doc.sequences[w.focus.sequenceId]!.items).map((i) => i.mediaRefId));
  const order = w.files.slice().sort((a, b) => Number(used.has(b.mediaRefId)) - Number(used.has(a.mediaRefId)));
  for (const kind of ['phrase', 'shot'] as const) {
    for (const f of order) {
      const own = w.parts.filter((p) => p.mediaRefId === f.mediaRefId && p.kind === kind);
      if (!own.length) continue;
      const text = `${kind === 'phrase' ? 'Фразы' : 'Планы'} ${s.refs.short(f.mediaRefId, 'f')}:\n${own.map((p) => partLine(s, p)).join('\n')}`;
      const cost = tokens(text);
      if (cost > left) { blocks.push(`${kind === 'phrase' ? 'Фразы' : 'Планы'} ${s.refs.short(f.mediaRefId, 'f')}: ${own.length}, целиком не поместились. Читайте read_material или ищите search.`); continue; }
      left -= cost;
      blocks.push(text);
    }
  }
  return blocks.join('\n\n');
}
export const isEmpty = (doc: ProjectDoc, id: string): boolean => !Object.keys(doc.sequences[id]?.items ?? {}).length;
