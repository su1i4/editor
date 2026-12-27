import { valueAt, type Animatable, type Effect, type Tick } from '@editor/schema';
import { Chain, type Pull } from './chain.ts';
import { Filter, RATE } from './filters.ts';
import { BLOCK, type Impulses } from './units.ts';

/**
 * Микшер (AU-05). Порядок на каждой полосе: эффекты, посылы «до», ручка и панорама, посылы «после», выход.
 * Всё считается здесь, сэмпл за сэмплом, поэтому прослушивание и экспорт дают одни и те же числа.
 */
export type Send = { to: string; gain: Animatable<number>; pre: boolean };
export type StripMix = {
  id: string; muted: boolean; gain: Animatable<number>; pan: Animatable<number>; depth?: Animatable<number> | undefined; center?: Animatable<number> | undefined; lfe?: Animatable<number> | undefined;
  effects: Effect[]; sends: Send[]; out: string;
};
export const MASTER = 'master';
/** wide: шесть каналов в порядке L, R, C, LFE, Ls, Rs. buses: каждый субмикс стоит раньше тех, в кого он играет. */
export type Mix = { wide: boolean; tracks: StripMix[]; buses: StripMix[]; master: StripMix };
export type StripParam = 'gain' | 'pan' | 'depth' | 'center' | 'lfe';
/** Что показывают столбики микшера: пики по 1/40 секунды. */
export type StripLevel = { at: number; l: number; r: number };

const TICKS = 240_000 / RATE;
const METER = 1200;
/** Сколько готового звука помнит каждая лента: разные получатели читают её с разным опережением. */
const KEEP = 3 * RATE;
const channels = (n: number, count: number) => Array.from({ length: n }, () => new Float32Array(count));

/** Звук, который считается только подряд, но читать его можно и чуть назад. */
class Tape {
  private from = 0;
  private data: Float32Array[] | null = null;
  private make: Pull | null = null;
  private busy: Promise<unknown> = Promise.resolve();
  constructor(private readonly open: () => Pull) {}
  read(from: number, count: number): Promise<Float32Array[]> {
    const next = this.busy.then(() => this.take(from, count));
    this.busy = next.catch(() => {});
    return next;
  }
  private async take(from: number, count: number): Promise<Float32Array[]> {
    if (!this.data || from < this.from || from > this.from + this.data[0]!.length + KEEP) { this.make = this.open(); this.data = null; this.from = from; }
    const have = this.data?.[0]!.length ?? 0;
    const need = from + count - this.from - have;
    if (need > 0) {
      const fresh = await this.make!(this.from + have, need);
      const drop = Math.max(0, Math.min(have, have + need - KEEP - count));
      this.data = fresh.map((x, c) => { const out = new Float32Array(have - drop + need); if (this.data) out.set((this.data[c] ?? this.data[0]!).subarray(drop)); out.set(x, have - drop); return out; });
      this.from += drop;
    }
    return this.data!.map((x) => x.slice(from - this.from, from - this.from + count));
  }
}

/** Эффекты по парам каналов: у 5.1 спереди, центр с сабвуфером и сзади обрабатываются отдельно. */
function inserted(pull: Pull, s: StripMix, files: Impulses): { pull: Pull; chains: Chain[] } {
  if (!s.effects.length) return { pull, chains: [] };
  const work = { effects: s.effects, pan: { value: 0 } };
  const chains: Chain[] = [];
  const source = new Tape(() => pull);
  const pair = (k: number) => (chains[k] ??= new Chain(async (from, count) => { const all = await source.read(from, count); return [all[k * 2] ?? new Float32Array(count), all[k * 2 + 1] ?? new Float32Array(count)]; }, work, files));
  let pairs = 1;
  return { chains, pull: async (from, count) => {
    // Сколько каналов у источника, видно только по нему самому.
    const probe = await source.read(from, 1);
    pairs = Math.max(pairs, probe.length / 2);
    const out: Float32Array[] = [];
    for (let k = 0; k < pairs; k++) out.push(...(await pair(k).render(from, count)));
    return out;
  } };
}

/** Низы для сабвуфера. Фильтр помнит прошлое, поэтому идёт только подряд и заранее разогревается. */
function bassOf(pre: { read: Pull }): Pull {
  const f = new Filter();
  f.set('lowpass', 120, 0.7071);
  let warm = 2400;
  return async (from, count) => {
    warm = Math.min(warm, from);
    const x = await pre.read(from - warm, count + warm);
    const out = Float32Array.from(x[0]!, (v, i) => (v + x[1]![i]!) / 2);
    f.run(out, 0, 0, out.length);
    const skip = warm;
    warm = 0;
    return [out.subarray(skip)];
  };
}

type Node = { strip: StripMix; pre: { read: Pull }; chains: Chain[]; bass: Tape };

export class MixEngine {
  private readonly nodes = new Map<string, Node>();
  /** Ручка, за которую держатся сейчас: важнее ключей. */
  readonly held = new Map<string, number>();
  readonly levels = new Map<string, StripLevel[]>();
  constructor(private mix: Mix, inputs: ReadonlyMap<string, () => Pull>, files: Impulses) {
    const node = (strip: StripMix, input: () => Pull) => {
      const n: Node = {
        strip, chains: [],
        // Субмикс без эффектов ничего не запоминает: тогда ручки его дорожек слышны и в уже посчитанном месте.
        pre: fixed(strip) ? new Tape(() => { const made = inserted(input(), n.strip, files); n.chains = made.chains; return made.pull; }) : { read: input() },
        bass: new Tape(() => bassOf(n.pre)),
      };
      this.nodes.set(strip.id, n);
    };
    const fixed = (s: StripMix) => mix.tracks.includes(s) || s.effects.some((e) => e.enabled);
    const quiet: Pull = async (_from, count) => channels(2, count);
    for (const t of mix.tracks) node(t, inputs.get(t.id) ?? (() => quiet));
    for (const b of [...mix.buses, mix.master]) node(b, () => (from, count) => this.gather(b.id, from, count));
  }

  /** Тот же микшер с другими числами. false: изменилось устройство, нужен новый. */
  update(next: Mix): boolean {
    if (shapeOf(next) !== shapeOf(this.mix)) return false;
    this.mix = next;
    for (const s of [...next.tracks, ...next.buses, next.master]) {
      const n = this.nodes.get(s.id)!;
      n.strip = s;
      for (const c of n.chains) c.tune(s.effects);
    }
    return true;
  }

  /** Готовый звук мастера. Повторное чтение того же места учитывает ручки, но не считает эффекты заново. */
  async read(from: number, count: number): Promise<Float32Array[]> {
    const { master } = this.mix;
    return this.post(this.nodes.get(master.id)!, from, count, true);
  }

  /** Всё, что приходит в субмикс или мастер. */
  private async gather(to: string, from: number, count: number): Promise<Float32Array[]> {
    const out = channels(this.mix.wide ? 6 : 2, count);
    // Сначала субмиксы: их эффектам нужен звук из прошлого, и ленты дорожек лучше открыть сразу оттуда.
    for (const s of [...this.mix.buses, ...this.mix.tracks]) {
      if (s.muted) continue;
      const n = this.nodes.get(s.id)!;
      if (s.out === to) add(out, await this.post(n, from, count, true), null, from);
      for (const send of s.sends) if (send.to === to) add(out, send.pre ? this.widen(await n.pre.read(from, count)) : await this.post(n, from, count, false), send.gain, from);
    }
    return out;
  }
  private widen(x: Float32Array[]): Float32Array[] {
    return !this.mix.wide || x.length === 6 ? x : [...x, ...channels(4, x[0]!.length)];
  }

  private async post(n: Node, from: number, count: number, meter: boolean): Promise<Float32Array[]> {
    const { strip: s } = n;
    const read = (k: StripParam, i: number): number => { const h = this.held.get(`${s.id}/${k}`); if (h !== undefined) return h; const a = s[k]; return a ? valueAt(a, Math.max(0, i * TICKS)) : 0; };
    const { wide } = this.mix;
    const surround = wide && this.mix.tracks.includes(s);
    const bass = surround && (s.lfe || this.held.has(`${s.id}/lfe`)) ? (await n.bass.read(from, count))[0]! : null;
    const input = await n.pre.read(from, count);
    const out = wide ? channels(6, count) : input;
    const whole = wide && input.length === 6;
    for (let b = 0, to: number; b < count; b = to) {
      const start = Math.floor((from + b) / BLOCK) * BLOCK;
      to = Math.min(count, start + BLOCK - from);
      const span = (k: StripParam) => [read(k, start), read(k, start + BLOCK)] as const;
      const [g0, g1] = span('gain');
      const [p0, p1] = span('pan');
      const [d0, d1] = surround ? span('depth') : [0, 0];
      const [c0, c1] = surround ? span('center') : [0, 0];
      const [e0, e1] = bass ? span('lfe') : [0, 0];
      for (let i = b; i < to; i++) {
        const f = (from + i - start) / BLOCK;
        const g = g0 + (g1 - g0) * f;
        const p = p0 + (p1 - p0) * f;
        if (whole) {
          // Готовый 5.1 не переставляем: панорама только убавляет дальнюю сторону.
          const [l, r] = [p > 0 ? Math.cos((p * Math.PI) / 2) : 1, p < 0 ? Math.cos((p * Math.PI) / 2) : 1];
          for (let c = 0; c < 6; c++) out[c]![i] = input[c]![i]! * g * (c === 0 || c === 4 ? l : c === 1 || c === 5 ? r : 1);
          continue;
        }
        let [l, r] = [input[0]![i]!, input[1]![i]!];
        // Закон панорамы тот же, что у клипа: сумма мощностей не меняется.
        if (p < 0) { const x = ((p + 1) * Math.PI) / 2; l += r * Math.cos(x); r *= Math.sin(x); }
        else if (p > 0) { const x = (p * Math.PI) / 2; r += l * Math.sin(x); l *= Math.cos(x); }
        l *= g; r *= g;
        if (!surround) { out[0]![i] = l; out[1]![i] = r; continue; }
        const d = ((d0 + (d1 - d0) * f) * Math.PI) / 2;
        const c = c0 + (c1 - c0) * f;
        const [front, rear, side] = [Math.cos(d), Math.sin(d), Math.sqrt(1 - c)];
        out[0]![i] = l * front * side; out[1]![i] = r * front * side;
        out[2]![i] = (l + r) * Math.SQRT1_2 * front * Math.sqrt(c);
        out[3]![i] = bass ? bass[i]! * g * (e0 + (e1 - e0) * f) : 0;
        out[4]![i] = l * rear; out[5]![i] = r * rear;
      }
    }
    if (meter) this.measure(s.id, out, from, count);
    return out;
  }

  private measure(id: string, x: Float32Array[], from: number, count: number): void {
    const list = (this.levels.get(id) ?? []).filter((v) => v.at < from && v.at > from - KEEP);
    for (let b = 0; b < count; b += METER) {
      let [l, r] = [0, 0];
      for (let i = b; i < Math.min(count, b + METER); i++) for (let c = 0; c < x.length; c++) { const v = Math.abs(x[c]![i]!); if (c % 2 && c !== 3) { if (v > r) r = v; } else if (v > l) l = v; }
      list.push({ at: from + b, l, r });
    }
    this.levels.set(id, list);
  }
  /** Пик полосы в этот момент. */
  levelAt(id: string, sample: number): StripLevel | null {
    return this.levels.get(id)?.findLast((v) => v.at <= sample && v.at > sample - METER * 2) ?? null;
  }
  /** Есть ли обработка после ручек дорожек: такой звук на ходу не перемешать, он уже прошёл эффекты. */
  get busy(): boolean { return [...this.mix.buses, this.mix.master].some((s) => s.effects.some((e) => e.enabled)); }
}

function add(to: Float32Array[], x: Float32Array[], gain: Animatable<number> | null, from: number): void {
  const n = to[0]!.length;
  // Стерео в 5.1 ложится в передние каналы.
  for (let c = 0; c < x.length && c < to.length; c++) {
    const [a, b] = [to[c]!, x[c]!];
    if (!gain) { for (let i = 0; i < n; i++) a[i] = a[i]! + b[i]!; continue; }
    for (let s = 0, e: number; s < n; s = e) {
      const start = Math.floor((from + s) / BLOCK) * BLOCK;
      e = Math.min(n, start + BLOCK - from);
      const [g0, g1] = [valueAt(gain, Math.max(0, start * TICKS)), valueAt(gain, Math.max(0, (start + BLOCK) * TICKS))];
      for (let i = s; i < e; i++) a[i] = a[i]! + b[i]! * (g0 + ((g1 - g0) * (from + i - start)) / BLOCK);
    }
  }
}
const shapeOf = (m: Mix) => JSON.stringify([m.wide, ...[...m.tracks, ...m.buses, m.master].map((s) => [s.id, s.effects.filter((e) => e.enabled).map((e) => [e.id, e.type, e.type === 'impulse' ? e.params.file?.value : 0])])]);
export const tickOfSample = (i: number): Tick => i * TICKS;
/** Шесть каналов в два, как в телевизоре: центр и тылы на 3 дБ тише, сабвуфер не берём. */
export function downmix(x: readonly Float32Array[]): Float32Array[] {
  if (x.length < 6) return [...x];
  const k = Math.SQRT1_2;
  return [0, 1].map((c) => x[c]!.map((v, i) => v + x[2]![i]! * k + x[4 + c]![i]! * k));
}
