import type { ProjectDoc, Sequence } from '@editor/schema';

/** Поля, где лежат слова человека. «c12» в титре это титр, а не клип. */
const WORDS = new Set(['content', 'name', 'note', 'text', 'speaker', 'label', 'quote', 'title', 'reason']);
/** Поля со временем. Модель о тиках не знает, поэтому голое число в них это секунды, как и строка «12.5s». */
const TIMES = new Set(['at', 'start', 'end', 'duration', 'delta', 'sourceIn', 'from', 'to', 't']);
/** Здесь from и to это номера знаков и место в списке. */
const NOT_TIME = new Set(['timeline.moveEffect', 'timeline.editText']);
export const isTime = (command: string, key: string): boolean => TIMES.has(key) && !NOT_TIME.has(command);
export type RefKind = 'c' | 'f' | 'p' | 's' | 'e' | 'm' | 't' | 'k' | 'g' | 'q';

/**
 * Короткие номера вместо UUID: клип c12, файл f3, фраза p304, план s57. Дешевле и без опечаток.
 * Номер, однажды выданный, больше не меняется: модель может вспомнить его через десять шагов.
 */
export class Refs {
  private readonly long = new Map<string, string>();
  private readonly shorts = new Map<string, string>();
  private readonly count: Record<string, number> = {};
  constructor(saved: readonly [string, string][] = []) {
    for (const [s, l] of saved) { this.long.set(s, l); this.shorts.set(l, s); const n = Number(s.slice(1)); if (n > (this.count[s[0]!] ?? 0)) this.count[s[0]!] = n; }
  }
  short(id: string, kind: RefKind): string {
    const known = this.shorts.get(id);
    if (known) return known;
    const s = `${kind}${(this.count[kind] = (this.count[kind] ?? 0) + 1)}`;
    this.long.set(s, id);
    this.shorts.set(id, s);
    return s;
  }
  real(s: string): string | undefined { return this.long.get(s); }
  save(): [string, string][] { return [...this.long]; }

  /** Номера в порядке таймлайна: слева направо, сверху вниз. */
  learn(doc: ProjectDoc, sequenceId: string): void {
    for (const id of doc.sequenceOrder) this.short(id, 'q');
    for (const r of Object.values(doc.mediaRefs)) if (!r.matteOf) this.short(r.id, 'f');
    const seq = doc.sequences[sequenceId];
    if (!seq) return;
    const order = new Map(seq.trackOrder.map((t, n) => [t, n]));
    for (const i of Object.values(seq.items).sort((a, b) => a.start - b.start || order.get(a.trackId)! - order.get(b.trackId)!)) {
      this.short(i.id, 'c');
      for (const e of i.effects) this.short(e.id, 'e');
      for (const m of i.masks) this.short(m.id, 'm');
    }
    for (const t of Object.values(seq.transitions).sort((a, b) => a.start - b.start)) this.short(t.id, 't');
    for (const m of Object.values(seq.markers).sort((a, b) => a.at - b.at)) this.short(m.id, 'k');
    for (const b of Object.values(seq.buses ?? {})) this.short(b.id, 'g');
  }

  /** Обратно: id в номера и имена дорожек. Для подсказок, которые модель повторит. */
  encode(value: unknown, seq: Sequence, key = ''): unknown {
    if (typeof value === 'number' && TIMES.has(key) && value !== 0) return `${Number((value / 240_000).toFixed(6))}s`;
    if (typeof value === 'string') return this.shorts.get(value) ?? trackNames(seq).get(value) ?? value;
    if (Array.isArray(value)) return value.map((v) => this.encode(v, seq, key));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.encode(v, seq, k)]));
  }

  /** Аргументы модели в аргументы команды: номера в id, имена дорожек в id, «12.5s» в тики. */
  decode(value: unknown, seq: Sequence, command: string, key = ''): unknown {
    if (typeof value === 'number') return isTime(command, key) ? Math.round(value * 240_000) : value;
    if (typeof value === 'string') {
      if (WORDS.has(key)) return value;
      if (/^-?\d+(\.\d+)?s$/.test(value)) return Math.round(Number(value.slice(0, -1)) * 240_000);
      return this.long.get(value) ?? trackNamed(seq, value) ?? value;
    }
    if (Array.isArray(value)) return value.map((v) => this.decode(v, seq, command, key));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [this.long.get(k) ?? k, this.decode(v, seq, command, k)]));
  }
}

/** Дорожку модель называет, как человек: V1, A2, RU. Одинаковые имена различает номер: V1, V1#2. */
export function trackNames(seq: Sequence): Map<string, string> {
  const seen = new Map<string, number>();
  return new Map(seq.trackOrder.map((id) => { const { name } = seq.tracks[id]!; const n = (seen.get(name) ?? 0) + 1; seen.set(name, n); return [id, n > 1 ? `${name}#${n}` : name]; }));
}
const trackNamed = (seq: Sequence, name: string) => { for (const [id, n] of trackNames(seq)) if (n === name) return id; return undefined; };
