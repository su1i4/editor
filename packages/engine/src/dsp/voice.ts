import { fft } from './fft.ts';
import { Filter, RATE } from './filters.ts';
import type { Params, Unit } from './units.ts';

/** Обработка по спектру: окно 1024, шаг 256. Усиление одно на оба канала, поэтому голос не ездит между ушами. */
const N = 1024;
const HOP = 256;
const HALF = N / 2;
const WINDOW = Float64Array.from({ length: N }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)));
const num = (p: Params, k: string) => p(k) as number;

abstract class Spectral implements Unit {
  readonly latency = N;
  private readonly input = [new Float64Array(N), new Float64Array(N)];
  private readonly output = [new Float64Array(N), new Float64Array(N)];
  private readonly re = new Float64Array(N);
  private readonly im = new Float64Array(N);
  protected readonly power = new Float64Array(HALF + 1);
  protected readonly gain = new Float64Array(HALF + 1).fill(1);
  private at = 0;
  /** По мощности кадра решает, что оставить в каждой частоте. */
  protected abstract decide(p: Params): void;

  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params): void {
    for (let i = from; i < to; i++) {
      const slot = N - HOP + this.at;
      this.input[0]![slot] = l[i]!;
      this.input[1]![slot] = r[i]!;
      l[i] = this.output[0]![this.at]!;
      r[i] = this.output[1]![this.at]!;
      if (++this.at === HOP) { this.at = 0; this.turn(p); }
    }
  }
  private turn(p: Params): void {
    const { re, im, power, gain } = this;
    const [a, b] = this.input as [Float64Array, Float64Array];
    // Левый канал в действительной части, правый в мнимой: одно преобразование на двоих.
    for (let i = 0; i < N; i++) { re[i] = a[i]! * WINDOW[i]!; im[i] = b[i]! * WINDOW[i]!; }
    fft(re, im);
    for (let k = 0; k <= HALF; k++) { const m = (N - k) % N; power[k] = (re[k]! ** 2 + im[k]! ** 2 + re[m]! ** 2 + im[m]! ** 2) / 4 + 1e-12; }
    this.decide(p);
    for (let k = 0; k <= HALF; k++) { const g = gain[k]!; re[k] = re[k]! * g; im[k] = im[k]! * g; if (k && k < HALF) { re[N - k] = re[N - k]! * g; im[N - k] = im[N - k]! * g; } }
    fft(re, im, true);
    for (const [c, x] of [re, im].entries()) {
      const out = this.output[c]!;
      out.copyWithin(0, HOP);
      out.fill(0, N - HOP);
      // Четыре окна в квадрате складываются в два.
      for (let i = 0; i < N; i++) out[i] = out[i]! + (x[i]! * WINDOW[i]!) / 2;
      this.input[c]!.copyWithin(0, HOP);
    }
  }
}

/** Интеграл E1: насколько поднять тихие частоты, чтобы голос не булькал (Ephraim, Malah, 1985). */
function e1(x: number): number {
  if (x < 1e-6) return 13;
  if (x < 1) return -Math.log(x) - 0.57721566 + x * (0.99999193 + x * (-0.24991055 + x * (0.05519968 + x * (-0.00976004 + x * 0.00107857))));
  return (Math.exp(-x) / x) * ((x * x + 2.334733 * x + 0.250621) / (x * x + 3.330657 * x + 1.681534));
}

/**
 * Шум: кондиционер, вентилятор, шипение. Его уровень в каждой частоте это самое тихое, что там было
 * за последнюю секунду с лишним. Голос столько подряд не молчит только в паузах, и этого хватает.
 */
export class VoiceClean extends Spectral {
  private static readonly PARTS = 8;
  private static readonly PART = 28; // 28 шагов по 256: 150 мс
  private readonly calm = new Float64Array(HALF + 1);
  private readonly low = new Float64Array(HALF + 1).fill(Infinity);
  private readonly parts = Array.from({ length: VoiceClean.PARTS }, () => new Float64Array(HALF + 1).fill(Infinity));
  private readonly noise = new Float64Array(HALF + 1);
  private readonly clean = new Float64Array(HALF + 1);
  private readonly fresh = new Float64Array(HALF + 1);
  private count = 0;
  protected decide(p: Params): void {
    const { power, gain, calm, low, noise, clean, fresh } = this;
    const [strength, floorDb, smooth] = [num(p, 'strength') / 100, num(p, 'floor'), num(p, 'smooth') / 100];
    const floor = 10 ** ((floorDb * strength) / 20);
    const over = 0.6 + 1.2 * strength;
    const first = this.count === 0;
    for (let k = 0; k <= HALF; k++) {
      calm[k] = first ? power[k]! : calm[k]! * 0.8 + power[k]! * 0.2;
      if (calm[k]! < low[k]!) low[k] = calm[k]!;
    }
    if (++this.count % VoiceClean.PART === 0) {
      this.parts.shift();
      this.parts.push(low.slice());
      low.set(calm);
    }
    for (let k = 0; k <= HALF; k++) {
      let m = low[k]!;
      for (const x of this.parts) if (x[k]! < m) m = x[k]!;
      // Минимум всегда ниже среднего: возвращаем разницу.
      const want = m * 1.9;
      noise[k] = first ? want : noise[k]! * 0.9 + want * 0.1;
      const n = noise[k]! * over;
      const g = Math.min(1000, power[k]! / n);
      const xi = Math.max(0.003, 0.975 * (clean[k]! / n) + 0.025 * Math.max(0, g - 1));
      const w = xi / (1 + xi);
      const G = Math.min(1, w * Math.exp(0.5 * e1(w * g)));
      clean[k] = G * G * power[k]!;
      fresh[k] = Math.max(floor, G);
    }
    // Одиночные частоты, которые то есть, то нет, и дают «музыкальный» шум. Сглаживаем по соседям.
    const reach = Math.round(smooth * 4);
    for (let k = 0; k <= HALF; k++) {
      let [s, c] = [0, 0];
      for (let d = -reach; d <= reach; d++) { const j = k + d; if (j < 0 || j > HALF) continue; s += fresh[j]!; c++; }
      gain[k] = strength ? s / c : 1;
    }
  }
}

/** Эхо комнаты: хвост это то, что звучало 50 мс назад и затухает с известной скоростью. */
export class Dereverb extends Spectral {
  private static readonly BACK = 9;
  private readonly past = Array.from({ length: Dereverb.BACK + 1 }, () => new Float64Array(HALF + 1));
  private readonly calm = new Float64Array(HALF + 1);
  private readonly tail = new Float64Array(HALF + 1);
  private turnAt = 0;
  protected decide(p: Params): void {
    const { power, gain, calm, tail } = this;
    const strength = num(p, 'strength') / 100;
    const time = num(p, 'tail');
    const step = HOP / RATE;
    const fall = Math.exp((-13.816 * step) / time);
    const old = this.past[this.turnAt]!;
    const late = fall ** Dereverb.BACK;
    for (let k = 0; k <= HALF; k++) {
      calm[k] = calm[k]! * 0.5 + power[k]! * 0.5;
      // Хвост копится: каждый прошлый кадр добавляет в него своё и дальше только затухает.
      tail[k] = tail[k]! * fall + old[k]! * late * (1 - fall) * 1.6;
      const want = Math.max(0.05, 1 - (strength * 1.6 * tail[k]!) / calm[k]!);
      const g = Math.sqrt(want);
      gain[k] = strength ? (g < gain[k]! ? gain[k]! * 0.4 + g * 0.6 : gain[k]! * 0.2 + g * 0.8) : 1;
      old[k] = calm[k]!;
    }
    this.turnAt = (this.turnAt + 1) % Dereverb.BACK;
  }
}

/** Три полосы через фильтры Линквица-Райли: без сжатия их сумма звучит как исходник. */
export class Multiband implements Unit {
  readonly latency = 0;
  private readonly f = Array.from({ length: 12 }, () => new Filter());
  private readonly env = [0, 0, 0];
  private readonly bands = Array.from({ length: 6 }, () => new Float32Array(128));
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params): void {
    const n = to - from;
    const [low, high] = [num(p, 'low'), num(p, 'high')];
    const [up, down] = [num(p, 'attack'), num(p, 'release')].map((ms) => Math.exp(-1 / ((ms / 1000) * RATE))) as [number, number];
    const f = this.f;
    [l, r].forEach((x, c) => {
      const ch = c as 0 | 1;
      const [a, m, h] = [this.bands[c]!, this.bands[2 + c]!, this.bands[4 + c]!];
      a.set(x.subarray(from, to)); m.set(x.subarray(from, to));
      for (const i of [0, 1]) { f[i]!.set('lowpass', low, 0.7071).run(a, ch, 0, n); f[2 + i]!.set('highpass', low, 0.7071).run(m, ch, 0, n); }
      h.set(m);
      for (const i of [0, 1]) { f[4 + i]!.set('lowpass', high, 0.7071).run(m, ch, 0, n); f[6 + i]!.set('highpass', high, 0.7071).run(h, ch, 0, n); }
      // Низ проходит через второй раздел тоже, иначе фазы разойдутся и на стыке будет яма.
      const copy = a.slice(0, n);
      for (const i of [0, 1]) { f[8 + i]!.set('lowpass', high, 0.7071).run(a, ch, 0, n); f[10 + i]!.set('highpass', high, 0.7071).run(copy, ch, 0, n); }
      for (let i = 0; i < n; i++) a[i] = a[i]! + copy[i]!;
    });
    const gains = (['low', 'mid', 'high'] as const).map((b) => ({ threshold: num(p, `${b}Threshold`), k: 1 - 1 / num(p, `${b}Ratio`), gain: num(p, `${b}Gain`) }));
    for (let i = 0; i < n; i++) {
      let [a, b] = [0, 0];
      for (let k = 0; k < 3; k++) {
        const g = gains[k]!;
        const [x, y] = [this.bands[k * 2]![i]!, this.bands[k * 2 + 1]![i]!];
        const want = Math.max(0, 20 * Math.log10(Math.max(1e-7, Math.abs(x), Math.abs(y))) - g.threshold) * g.k;
        const e = (this.env[k] = want + (this.env[k]! - want) * (want > this.env[k]! ? up : down));
        const v = 10 ** ((g.gain - e) / 20);
        a += x * v; b += y * v;
      }
      l[from + i] = a;
      r[from + i] = b;
    }
  }
}

/** Улучшение голоса: ясность, тепло, ровная громкость и мягкие шипящие одной ручкой каждое. */
export class Enhance implements Unit {
  readonly latency = 0;
  private readonly f = Array.from({ length: 5 }, () => new Filter());
  constructor(private readonly level: Unit, private readonly deess: Unit) {}
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params): void {
    const [clarity, warmth, level, deess] = ['clarity', 'warmth', 'level', 'deess'].map((k) => num(p, k) / 100) as [number, number, number, number];
    const tone = [['highpass', 75, 0.7071, 0], ['lowshelf', 180, 0.7, 5 * warmth], ['bell', 380, 0.9, -4 * clarity], ['bell', 3400, 0.8, 6 * clarity], ['highshelf', 9500, 0.7, 4 * clarity]] as const;
    tone.forEach(([kind, freq, q, gain], i) => { if (i && !gain) return; const f = this.f[i]!.set(kind, freq, q, gain); f.run(l, 0, from, to); f.run(r, 1, from, to); });
    if (deess) this.deess.run(l, r, from, to, (k) => ({ freq: 6500, threshold: -34, strength: 100 * deess })[k as 'freq']!);
    if (level) this.level.run(l, r, from, to, (k) => ({ threshold: -20 - 14 * level, ratio: 1 + 2.5 * level, attack: 15, release: 260, knee: 10, makeup: 9 * level })[k as 'ratio']!);
  }
}
