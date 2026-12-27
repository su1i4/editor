import { isSoundEffect, SOUND_EFFECTS, valueAt, type Animatable, type ChannelMode, type Effect } from '@editor/schema';
import { RATE } from './filters.ts';
import { BLOCK, makeUnit, type Impulses, type Unit } from './units.ts';

/** Что сделать со звуком клипа до громкости на краях. Время в сэмплах от начала клипа. */
export type Work = { effects: Effect[]; channels?: ChannelMode | undefined; pan: Animatable<number>; /** Есть, если у громкости ключи. */ gain?: Animatable<number> | undefined };
/** Готовит два канала подряд, from может быть меньше нуля. */
export type Pull = (from: number, count: number) => Promise<Float32Array[]>;

const TICKS = 240_000 / RATE;
/** Столько звука эффект слушает до того места, с которого начали играть: огибающие и хвосты успевают набраться. */
export const WARM = 2 * RATE;
const tailOf = (e: Effect): number => {
  const v = (k: string) => { const p = SOUND_EFFECTS[e.type as 'reverb'].params[k]; const a = e.params[k]; return Number(a ? a.value : p?.value); };
  if (e.type === 'reverb') return v('decay') * RATE;
  if (e.type === 'impulse') return 4.5 * RATE;
  if (e.type === 'repeat') return Math.min(12, (v('time') / 1000) * (-3 / Math.log10(Math.max(0.01, v('feedback') / 100)))) * RATE;
  return 0;
};

/** Цепочка эффектов клипа. Подряд идущие вызовы продолжают друг друга, задержки эффектов вычтены. */
export class Chain {
  private readonly units: { e: Effect; unit: Unit; delay: number; dry: Dry }[];
  private readonly latency: number;
  private readonly warm: number;
  private at: number | null = null;
  constructor(private readonly pull: Pull, private readonly work: Work, files: Impulses) {
    let delay = 0;
    this.units = work.effects.filter((e) => e.enabled && isSoundEffect(e.type)).map((e) => {
      const unit = makeUnit(e.type as 'eq', e.seed, files);
      delay += unit.latency;
      return { e, unit, delay, dry: new Dry(unit.latency) };
    });
    this.latency = delay;
    this.warm = this.units.length ? WARM + Math.max(0, ...this.units.map((u) => tailOf(u.e))) : 0;
  }

  /** Те же эффекты с другими числами: хвосты и огибающие не прерываются. */
  tune(effects: Effect[]): void {
    for (const u of this.units) u.e = effects.find((e) => e.id === u.e.id) ?? u.e;
  }

  async render(from: number, count: number): Promise<Float32Array[]> {
    if (this.at !== from) {
      // Начали с середины: прогоняем вхолостую то, что было раньше.
      const start = Math.max(0, from - this.warm);
      this.at = start - this.latency;
      let left = from - this.at;
      while (left > 0) { const n = Math.min(left, RATE); await this.step(n); left -= n; }
    }
    return this.step(count);
  }

  /** at: место выхода. Вход читается на latency сэмплов впереди. */
  private async step(count: number): Promise<Float32Array[]> {
    const from = this.at!;
    const [l, r] = (await this.pull(from + this.latency, count)) as [Float32Array, Float32Array];
    this.channels(l, r);
    for (const { e, unit, delay, dry } of this.units) {
      const def = SOUND_EFFECTS[e.type as 'eq'];
      for (let b = 0, to: number; b < count; b = to) {
        // Границы блоков привязаны к клипу, а не к размеру куска: как звук ни режь, числа одни и те же.
        const start = Math.floor((from + b) / BLOCK) * BLOCK;
        to = Math.min(count, start + BLOCK - from);
        // Ключи считаем по месту в клипе, а не в очереди задержек.
        const t = Math.max(0, Math.round((start + this.latency - delay + BLOCK / 2) * TICKS));
        const amount = e.amount ? (valueAt(e.amount, t) as number) : 1;
        const p = (name: string) => (e.params[name] ? valueAt(e.params[name] as Animatable<number>, t) : (def.params[name]!.value as number));
        dry.keep(l, r, b, to);
        unit.run(l, r, b, to, p);
        dry.mix(l, r, b, to, amount);
      }
    }
    this.levels(l, r, from, count);
    this.at = from + count;
    return [l, r];
  }

  private channels(l: Float32Array, r: Float32Array): void {
    const { channels = 'stereo' } = this.work;
    if (channels === 'stereo') return;
    for (let i = 0; i < l.length; i++) {
      const [a, b] = [l[i]!, r[i]!];
      if (channels === 'mono') l[i] = r[i] = (a + b) / 2;
      else if (channels === 'left') r[i] = a;
      else if (channels === 'right') l[i] = b;
      else { l[i] = b; r[i] = a; }
    }
  }

  /** Громкость по ключам и панорама. Закон панорамы тот же, что у стерео в браузере: сумма мощностей не меняется. */
  private levels(l: Float32Array, r: Float32Array, from: number, count: number): void {
    const { pan, gain } = this.work;
    const flat = !pan.keys?.length && pan.value === 0;
    if (flat && !gain) return;
    const read = (a: Animatable<number>, i: number) => valueAt(a, Math.max(0, i * TICKS));
    for (let b = 0, to: number; b < count; b = to) {
      const start = Math.floor((from + b) / BLOCK) * BLOCK;
      to = Math.min(count, start + BLOCK - from);
      const [g0, g1] = gain ? [read(gain, start), read(gain, start + BLOCK)] : [1, 1];
      const [p0, p1] = flat ? [0, 0] : [read(pan, start), read(pan, start + BLOCK)];
      for (let i = b; i < to; i++) {
        const f = (from + i - start) / BLOCK;
        const g = g0 + (g1 - g0) * f;
        const p = p0 + (p1 - p0) * f;
        const [a, c] = [l[i]!, r[i]!];
        if (p <= 0) { const x = ((p + 1) * Math.PI) / 2; l[i] = (a + c * Math.cos(x)) * g; r[i] = c * Math.sin(x) * g; }
        else { const x = (p * Math.PI) / 2; l[i] = a * Math.cos(x) * g; r[i] = (c + a * Math.sin(x)) * g; }
      }
    }
  }
}

/** Необработанный звук с той же задержкой: из него и обработанного складывается «сила эффекта». */
class Dry {
  private readonly line: [Float32Array, Float32Array] | null;
  private at = 0;
  private readonly now: [Float32Array, Float32Array] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  constructor(private readonly latency: number) {
    const size = 2 ** Math.ceil(Math.log2(latency + BLOCK + 1));
    this.line = latency ? [new Float32Array(size), new Float32Array(size)] : null;
  }
  keep(l: Float32Array, r: Float32Array, from: number, to: number): void {
    for (let i = from; i < to; i++) {
      for (const [c, x] of [l, r].entries()) {
        const line = this.line?.[c];
        if (!line) { this.now[c]![i - from] = x[i]!; continue; }
        const m = line.length - 1;
        line[this.at & m] = x[i]!;
        this.now[c]![i - from] = line[(this.at - this.latency) & m]!;
      }
      this.at++;
    }
  }
  mix(l: Float32Array, r: Float32Array, from: number, to: number, amount: number): void {
    if (amount >= 1) return;
    for (let i = from; i < to; i++) {
      l[i] = l[i]! * amount + this.now[0][i - from]! * (1 - amount);
      r[i] = r[i]! * amount + this.now[1][i - from]! * (1 - amount);
    }
  }
}
