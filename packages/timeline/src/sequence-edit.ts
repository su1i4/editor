import { clipTimeOf, frameDuration, mapKeys, sourceOffset, usedTicks, type Item, type ProjectDoc, type Sequence, type Tick, type Track } from '@editor/schema';
import { cutWords } from './caption-words.js';
import { refuse, type Context } from './command.js';

export const endOf = (i: Pick<Item, 'start' | 'duration'>): Tick => i.start + i.duration;
export const speedOf = (i: Pick<Item, 'time'>): number => i.time.curve.value;
/** Сколько тиков исходника занимает клип. */
export const usedOf = (i: Pick<Item, 'time' | 'duration'>): Tick => usedTicks(i);
/** Стоп-кадр: время исходника не идёт. */
export const isFrozen = (i: Pick<Item, 'time'>): boolean => i.time.curve.value === 0 && !i.time.curve.keys?.length;

/** Пересчитывает время всех ключей клипа: движение, прозрачность, эффекты, маски, громкость. */
export function retime(i: Item, f: (t: Tick) => Tick): Item {
  const g = (t: Tick) => Math.round(f(t));
  return {
    ...i, motion: mapKeys(i.motion, g), opacity: mapKeys(i.opacity, g), effects: mapKeys(i.effects, g), masks: mapKeys(i.masks, g), time: mapKeys(i.time, g),
    ...(i.audio ? { audio: mapKeys(i.audio, g) } : {}), ...(i.trackers ? { trackers: mapKeys(i.trackers, g) } : {}),
    ...(i.caption?.words ? { caption: { ...i.caption, words: i.caption.words.map(([a, b]): [Tick, Tick] => [g(a), g(b)]) } } : {}),
  };
}

/**
 * Черновик одной секвенции: читает исходную, копит изменения и собирает новый документ,
 * в котором нетронутые клипы остаются теми же объектами.
 */
export class SequenceEdit {
  readonly seq: Sequence;
  readonly step: Tick;
  private changed = new Map<string, Item | null>();
  private byTrack = new Map<string, Item[]>();
  private repoint = new Map<string, string>();

  constructor(readonly doc: ProjectDoc, readonly sequenceId: string, private readonly ctx: Context) {
    this.seq = Object.hasOwn(doc.sequences, sequenceId) ? doc.sequences[sequenceId]! : refuse('NOT_FOUND');
    this.step = frameDuration(this.seq.fps);
    for (const i of Object.values(this.seq.items)) {
      const list = this.byTrack.get(i.trackId);
      if (list) list.push(i);
      else this.byTrack.set(i.trackId, [i]);
    }
    for (const list of this.byTrack.values()) list.sort((a, b) => a.start - b.start);
  }

  snap = (t: Tick): Tick => Math.round(t / this.step) * this.step;
  newId = (): string => this.ctx.newId();

  // ---------- чтение ----------

  find(id: string): Item | undefined {
    const c = this.changed.get(id);
    if (c !== undefined) return c ?? undefined;
    return Object.hasOwn(this.seq.items, id) ? this.seq.items[id] : undefined;
  }
  track(id: string): Track {
    return Object.hasOwn(this.seq.tracks, id) ? this.seq.tracks[id]! : refuse('NOT_FOUND');
  }
  tracks(kind?: Track['kind']): Track[] {
    return this.seq.trackOrder.map((t) => this.seq.tracks[t]!).filter((t) => !kind || t.kind === kind);
  }
  on(trackId: string): readonly Item[] {
    return this.byTrack.get(trackId) ?? [];
  }
  before(i: Item): Item | undefined {
    return this.on(i.trackId).findLast((x) => x.id !== i.id && x.start < i.start);
  }
  after(i: Item): Item | undefined {
    return this.on(i.trackId).find((x) => x.id !== i.id && x.start > i.start);
  }
  /** Клипы, которые можно менять. Замок на дорожке молча убирает их из набора. */
  editable(ids: Iterable<string>): Item[] {
    const all = [...new Set(ids)].map((id) => this.find(id)).filter((i) => i !== undefined);
    if (!all.length) refuse('NOT_FOUND');
    const free = all.filter((i) => !this.track(i.trackId).locked);
    return free.length ? free : refuse('LOCKED', all[0]!.id);
  }
  /** Дорожки, которые сдвигаются вместе: с sync lock и без замка. */
  synced(also: Iterable<string> = []): string[] {
    const extra = new Set(also);
    return this.tracks().filter((t) => !t.locked && (t.syncLock || extra.has(t.id))).map((t) => t.id);
  }

  /** Длина исходника. null: материал не ограничен (текст, картинка, слой коррекции). */
  sourceLength(i: Pick<Item, 'mediaRefId' | 'kind'>): Tick | null {
    if (i.kind !== 'media' || !i.mediaRefId) return null;
    return this.doc.mediaRefs[i.mediaRefId]?.duration ?? null;
  }
  /** На сколько можно растянуть начало и конец клипа, пока хватает исходника. Целые кадры. */
  handles(i: Item): { head: Tick; tail: Tick } {
    const length = this.sourceLength(i);
    if (length === null) return { head: Infinity, tail: Infinity };
    const { curve } = i.time;
    const frames = (t: number) => Math.max(0, Math.floor(t / this.step + 1e-9) * this.step);
    const [left, right] = [i.sourceIn, length - i.sourceIn - usedOf(i)];
    const [before, after] = i.time.reverse ? [right, left] : [left, right];
    if (isFrozen(i)) return { head: Infinity, tail: Infinity };
    if (!curve.keys?.length) return { head: frames(before / curve.value), tail: frames(after / curve.value) };
    return { head: frames(-clipTimeOf(curve, -before)), tail: frames(clipTimeOf(curve, sourceOffset(curve, i.duration) + after) - i.duration) };
  }

  // ---------- изменения ----------

  put(item: Item): Item {
    const length = this.sourceLength(item);
    let next = item;
    if (length !== null) {
      // Округление скорости может дать лишний тик, он не должен выйти за конец файла.
      const sourceIn = Math.max(0, Math.min(item.sourceIn, length - usedOf(item)));
      if (sourceIn !== item.sourceIn) next = { ...item, sourceIn };
    }
    const old = this.find(item.id);
    if (old) this.drop(old);
    this.changed.set(item.id, next);
    const list = [...this.on(item.trackId), next].sort((a, b) => a.start - b.start);
    this.byTrack.set(item.trackId, list);
    return next;
  }
  remove(item: Item): void {
    this.drop(item);
    this.changed.set(item.id, null);
  }
  private drop(item: Item): void {
    this.byTrack.set(item.trackId, this.on(item.trackId).filter((x) => x.id !== item.id));
  }

  /** Сдвигает начало клипа, конец остаётся на месте. */
  cutHead(i: Item, by: Tick): Item {
    const source = i.time.reverse || this.sourceLength(i) === null ? 0 : Math.round(sourceOffset(i.time.curve, by));
    // Ключи стоят на материале: начало уехало, их время отсчитывается от нового начала.
    return retime({ ...i, start: i.start + by, duration: i.duration - by, sourceIn: i.sourceIn + source }, (t) => t - by);
  }
  /** Меняет конец клипа: by > 0 укорачивает. */
  cutTail(i: Item, by: Tick): Item {
    const source = i.time.reverse && this.sourceLength(i) !== null ? usedOf(i) - usedOf({ ...i, duration: i.duration - by }) : 0;
    return { ...i, duration: i.duration - by, sourceIn: i.sourceIn + source };
  }

  /** Режет клип и возвращает правую часть. Связки правых частей держатся вместе. */
  split(i: Item, at: Tick, links: Map<string, string>): Item | null {
    if (at <= i.start || at >= endOf(i)) return null;
    let link = i.linkId;
    if (link) {
      if (!links.has(link)) links.set(link, this.newId());
      link = links.get(link)!;
    }
    const right = { ...this.cutHead(i, at - i.start), id: this.newId(), ...(link ? { linkId: link } : {}) };
    // Появление титра остаётся в начале, уход в конце.
    if (i.graphic) {
      const { in: _in, ...tail } = i.graphic.anim;
      const { out: _out, ...head } = i.graphic.anim;
      this.put({ ...this.cutTail(i, endOf(i) - at), graphic: { ...i.graphic, anim: head } });
      right.graphic = { ...i.graphic, anim: tail };
      this.repoint.set(i.id, right.id);
      return this.put(right);
    }
    // У реплики с временем слов каждая половина забирает свои слова.
    if (i.caption?.words) {
      right.caption = cutWords(right.caption!, 0, Infinity);
      const left = this.cutTail(i, endOf(i) - at);
      this.put({ ...left, caption: cutWords(i.caption, -Infinity, at - i.start) });
      this.repoint.set(i.id, right.id);
      return this.put(right);
    }
    // Затухания остаются на своих краях.
    if (i.audio) {
      right.audio = { ...i.audio, fadeIn: 0 };
      this.put({ ...this.cutTail(i, endOf(i) - at), audio: { ...i.audio, fadeOut: 0 } });
    } else this.put(this.cutTail(i, endOf(i) - at));
    this.repoint.set(i.id, right.id);
    return this.put(right);
  }

  /** Освобождает участок дорожки: что внутри, удаляется, что торчит, подрезается. */
  clear(trackId: string, from: Tick, to: Tick, links: Map<string, string> = new Map(), keep?: ReadonlySet<string>): void {
    for (const i of [...this.on(trackId)]) {
      if (i.start >= to || endOf(i) <= from || keep?.has(i.id)) continue;
      let part = i;
      if (part.start < from) {
        const right = this.split(part, from, links);
        if (!right) continue;
        part = right;
      }
      if (endOf(part) > to) {
        const rest = this.cutHead(part, to - part.start);
        this.put(rest.caption?.words ? { ...rest, caption: cutWords(rest.caption, 0, Infinity) } : rest);
      } else this.remove(part);
      // Вырезали все слова: пустой реплике на дорожке делать нечего.
      if (i.caption?.words) for (const x of [i.id, part.id]) { const half = this.find(x); if (half?.caption && !half.caption.content) this.remove(half); }
    }
  }

  /** Насколько можно сдвинуть влево всё, что начинается с точки at, чтобы никто ни на кого не наехал. */
  roomLeft(at: Tick, trackIds: string[], o: { skip?: ReadonlySet<string>; strict?: boolean } = {}): { room: Tick; blocker?: string } {
    let room = Infinity;
    let blocker: string | undefined;
    for (const t of trackIds) {
      let prev: Item | undefined;
      for (const i of this.on(t)) {
        if (o.skip?.has(i.id)) continue;
        if (o.strict ? i.start > at : i.start >= at) {
          const gap = i.start - (prev ? endOf(prev) : 0);
          if (gap < room) [room, blocker] = [gap, prev?.id];
          break;
        }
        prev = i;
      }
    }
    return { room, blocker };
  }

  /** Звук бывает подрезан мимо кадра, а картинка обязана стоять по кадрам: сдвиг всегда целыми, влево не дальше, чем просили. */
  shift(at: Tick, wanted: Tick, trackIds: string[], o: { skip?: ReadonlySet<string>; strict?: boolean } = {}): void {
    const by = Math.ceil(wanted / this.step - 1e-9) * this.step;
    if (!by) return;
    for (const t of trackIds) {
      const list = this.on(t).map((i) => {
        if (o.skip?.has(i.id) || (o.strict ? i.start <= at : i.start < at)) return i;
        const moved = { ...i, start: i.start + by };
        this.changed.set(i.id, moved);
        return moved;
      });
      this.byTrack.set(t, list.sort((a, b) => a.start - b.start));
    }
  }

  /** Раздвигает дорожки в точке at. Клип, который её пересекает, разрезается. */
  open(at: Tick, length: Tick, trackIds: string[], links: Map<string, string> = new Map()): void {
    for (const t of trackIds) {
      const over = this.on(t).find((i) => i.start < at && endOf(i) > at);
      if (over) this.split(over, at, links);
    }
    this.shift(at, length, trackIds);
  }

  // ---------- сборка ----------

  finish(patch: Partial<Sequence> = {}): ProjectDoc {
    let items = this.seq.items;
    if (this.changed.size) {
      items = { ...items };
      for (const [id, i] of this.changed) {
        if (i) items[id] = i;
        else delete items[id];
      }
    }
    const next: Sequence = { ...this.seq, items, ...patch };
    next.transitions = this.transitions(next);
    return { ...this.doc, sequences: { ...this.doc.sequences, [this.sequenceId]: next } };
  }

  /**
   * Переход живёт, пока его клипы стоят встык на той же дорожке. Склейка уехала: он едет за ней.
   * Клип стал короче перехода: переход укорачивается, а не вылезает за клип.
   */
  private transitions(next: Sequence): Sequence['transitions'] {
    const all = Object.values(next.transitions);
    if (!all.length || (!this.changed.size && next.transitions === this.seq.transitions)) return next.transitions;
    const own = (x: Record<string, Item>, key: string | undefined) => (key && Object.hasOwn(x, key) ? x[key] : undefined);
    let touched = false;
    const alive = all.flatMap((t) => {
      // Правую половину разрезанного клипа могли тут же убрать, тогда концом остаётся сам клип.
      const half = t.fromItemId && this.repoint.get(t.fromItemId);
      const from = half && Object.hasOwn(next.items, half) ? half : t.fromItemId;
      const [a, b] = [own(next.items, from), own(next.items, t.toItemId)];
      const gone = (t.fromItemId && a?.trackId !== t.trackId) || (t.toItemId && b?.trackId !== t.trackId) || (!a && !b) || (a && b && endOf(a) !== b.start);
      if (gone) { touched = true; return []; }
      const cut = b ? b.start : endOf(a!);
      // Где склейка стояла, когда переход записали. Новый переход ещё ни от чего не отстал.
      const known = Object.hasOwn(this.seq.transitions, t.id) && this.seq.transitions[t.id] === t;
      const [oldA, oldB] = [own(this.seq.items, t.fromItemId), own(this.seq.items, t.toItemId)];
      const was = !known ? cut : oldB ? oldB.start : oldA ? endOf(oldA) : cut;
      return [{ t, from, a, b, cut, before: a ? (b ? was - t.start : t.duration) : 0, after: b ? (a ? t.start + t.duration - was : t.duration) : 0 }];
    }).sort((x, y) => x.cut - y.cut);
    const heads = new Map<string, Tick>();
    const leaving = new Map(alive.filter((x) => x.a).map((x) => [x.a!.id, x.before]));
    const kept = alive.flatMap(({ t, from, a, b, cut, ...w }) => {
      const before = a ? Math.max(0, Math.min(w.before, a.duration - (heads.get(a.id) ?? 0))) : 0;
      // Два перехода на коротком клипе делят его, а не выталкивают друг друга.
      const half = b ? Math.floor(b.duration / 2 / this.step) * this.step : 0;
      const after = b ? Math.max(0, Math.min(w.after, Math.max(b.duration - (leaving.get(b.id) ?? 0), half))) : 0;
      const [start, duration] = [cut - before, before + after];
      if (duration < this.step) { touched = true; return []; }
      if (b) heads.set(b.id, after);
      if (from === t.fromItemId && start === t.start && duration === t.duration) return [t];
      touched = true;
      return [{ ...t, start, duration, ...(from ? { fromItemId: from } : {}) }];
    });
    return touched ? Object.fromEntries(kept.map((t) => [t.id, t])) : next.transitions;
  }
}
