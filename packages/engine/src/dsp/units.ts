import type { SoundEffectType } from '@editor/schema';
import { Convolver } from './fft.ts';
import { Dereverb, Enhance, Multiband, VoiceClean } from './voice.ts';
import { Filter, RATE, SLOPES, type FilterKind } from './filters.ts';

/** Значение параметра в этот момент. */
export type Params = (name: string) => number | string;
/** Один эффект. Обрабатывает звук на месте кусками по BLOCK сэмплов. */
export interface Unit {
  /** На сколько сэмплов выход опаздывает. Цепочка это возвращает назад. */
  readonly latency: number;
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params): void;
}
export const BLOCK = 128;
/** Импульсы файлом: два канала в 48 кГц. */
export type Impulses = ReadonlyMap<string, readonly [Float32Array, Float32Array]>;

const num = (p: Params, k: string) => p(k) as number;
const lin = (db: number) => 10 ** (db / 20);
/** Доля пути к цели за один сэмпл, время в миллисекундах. */
const pole = (ms: number) => Math.exp(-1 / ((Math.max(0.01, ms) / 1000) * RATE));

class Cascade implements Unit {
  readonly latency = 0;
  private readonly f = Array.from({ length: 4 }, () => new Filter());
  constructor(private readonly kind: 'highpass' | 'lowpass') {}
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    (SLOPES[p('slope') as string] ?? SLOPES[24]!).forEach((q, i) => {
      const f = this.f[i]!.set(this.kind, num(p, 'freq'), q);
      f.run(l, 0, from, to);
      f.run(r, 1, from, to);
    });
  }
}
class Eq implements Unit {
  readonly latency = 0;
  private readonly f = Array.from({ length: 8 }, () => new Filter());
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    this.f.forEach((f, i) => {
      const type = p(`b${i + 1}type`) as string;
      const gain = num(p, `b${i + 1}gain`);
      if (type === 'off' || (gain === 0 && (type === 'bell' || type === 'lowshelf' || type === 'highshelf'))) return;
      f.set(type as FilterKind, num(p, `b${i + 1}freq`), num(p, `b${i + 1}q`), gain);
      f.run(l, 0, from, to);
      f.run(r, 1, from, to);
    });
  }
}
class Notch implements Unit {
  readonly latency = 0;
  private readonly f = new Filter();
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    this.f.set('notch', num(p, 'freq'), num(p, 'q'));
    this.f.run(l, 0, from, to);
    this.f.run(r, 1, from, to);
  }
}
class Dehum implements Unit {
  readonly latency = 0;
  private readonly f = Array.from({ length: 10 }, () => new Filter());
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const base = Number(p('base'));
    const k = num(p, 'strength') / 100;
    for (let i = 0; i < Math.round(num(p, 'harmonics')); i++) {
      // Не ноль, а глубокая яма: так сила плавно идёт от нуля до ста.
      const f = this.f[i]!.set('bell', base * (i + 1), 12 + 6 * i, -48 * k);
      f.run(l, 0, from, to);
      f.run(r, 1, from, to);
    }
  }
}

/** Общая часть всех динамических эффектов: уровень один на оба канала, чтобы звук не ездил между ушами. */
const levelDb = (a: number, b: number) => 20 * Math.log10(Math.max(1e-7, Math.abs(a), Math.abs(b)));
class Compressor implements Unit {
  readonly latency = 0;
  private env = 0;
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const [threshold, ratio, knee, makeup] = [num(p, 'threshold'), num(p, 'ratio'), num(p, 'knee'), num(p, 'makeup')];
    const [up, down] = [pole(num(p, 'attack')), pole(num(p, 'release'))];
    for (let i = from; i < to; i++) {
      const over = levelDb(l[i]!, r[i]!) - threshold;
      const past = knee > 0 && Math.abs(over) < knee / 2 ? (over + knee / 2) ** 2 / (2 * knee) : Math.max(0, over);
      const want = past * (1 - 1 / ratio);
      this.env = want + (this.env - want) * (want > this.env ? up : down);
      const g = lin(makeup - this.env);
      l[i] = l[i]! * g;
      r[i] = r[i]! * g;
    }
  }
}
/** Смотрит вперёд на 5 мс, поэтому пик не проскакивает. Между сэмплами считает вчетверо чаще. */
class Limiter implements Unit {
  static readonly AHEAD = 240;
  readonly latency = Limiter.AHEAD;
  private readonly line = [new Float32Array(512), new Float32Array(512)];
  private readonly need = new Float32Array(512).fill(1);
  private readonly past = [[0, 0, 0], [0, 0, 0]];
  private at = 0;
  private gain = 1;
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const [ceiling, boost, down] = [lin(num(p, 'ceiling')), lin(num(p, 'gain')), pole(num(p, 'release'))];
    const D = Limiter.AHEAD;
    for (let i = from; i < to; i++) {
      const [a, b] = [l[i]! * boost, r[i]! * boost];
      const peak = Math.max(between(this.past[0]!, a), between(this.past[1]!, b));
      const slot = this.at & 511;
      this.line[0]![slot] = a;
      this.line[1]![slot] = b;
      this.need[slot] = peak > ceiling ? ceiling / peak : 1;
      let want = 1;
      for (let k = 0; k <= D; k++) {
        const need = this.need[(this.at - k) & 511]!;
        // До дальнего пика ещё есть время: спускаемся к нему по прямой.
        if (need < 1) want = Math.min(want, need + ((1 - need) * Math.max(0, D - 4 - k)) / D);
      }
      this.gain = want < this.gain ? want : want + (this.gain - want) * down;
      const out = (this.at - D) & 511;
      const g = this.gain;
      l[i] = Math.min(ceiling, Math.max(-ceiling, this.line[0]![out]! * g));
      r[i] = Math.min(ceiling, Math.max(-ceiling, this.line[1]![out]! * g));
      this.at++;
    }
  }
}
/** Наибольшее значение между прошлыми сэмплами: кубическая кривая, четыре точки на сэмпл. */
function between(z: number[], x: number): number {
  const [a, b, c] = z as [number, number, number];
  let top = Math.max(Math.abs(b), Math.abs(x));
  if (Math.abs(b) > 0.1 || Math.abs(c) > 0.1) {
    for (const f of [0.25, 0.5, 0.75]) top = Math.max(top, Math.abs(b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - x + f * (3 * (b - c) + x - a)))));
  }
  z[0] = b; z[1] = c; z[2] = x;
  return top;
}
class Gate implements Unit {
  readonly latency = 0;
  private gain = 1;
  private level = 0;
  private open = 0;
  constructor(private readonly soft: boolean) {}
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const [threshold, range] = [num(p, 'threshold'), num(p, 'range')];
    const [up, down] = [pole(num(p, 'attack')), pole(num(p, 'release'))];
    const hold = this.soft ? 0 : (num(p, 'hold') / 1000) * RATE;
    const ratio = this.soft ? num(p, 'ratio') : 1;
    const fall = pole(15);
    for (let i = from; i < to; i++) {
      const now = Math.max(Math.abs(l[i]!), Math.abs(r[i]!));
      this.level = now > this.level ? now : this.level * fall;
      const db = 20 * Math.log10(Math.max(1e-7, this.level));
      let want = 1;
      if (this.soft) want = db < threshold ? lin(Math.max(range, (db - threshold) * (ratio - 1))) : 1;
      else if (db >= threshold) this.open = hold;
      else if (this.open > 0) this.open--;
      else want = lin(range);
      this.gain = want + (this.gain - want) * (want > this.gain ? up : down);
      l[i] = l[i]! * this.gain;
      r[i] = r[i]! * this.gain;
    }
  }
}
class Deesser implements Unit {
  readonly latency = 0;
  private readonly side = [new Filter(), new Filter()];
  private env = 0;
  private readonly low = [0, 0];
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const [freq, threshold, k] = [num(p, 'freq'), num(p, 'threshold'), num(p, 'strength') / 100];
    for (const s of this.side) s.set('highpass', freq * 0.8, 0.7071);
    const [up, down] = [pole(1), pole(60)];
    // Опускаем только верх: одной ступенью вычитаем часть, что выше частоты.
    const a = Math.exp((-2 * Math.PI * freq * 0.6) / RATE);
    for (let i = from; i < to; i++) {
      const hiss = levelDb(this.side[1]!.one(this.side[0]!.one(l[i]!, 0), 0), this.side[1]!.one(this.side[0]!.one(r[i]!, 1), 1));
      const want = Math.max(0, hiss - threshold) * k;
      this.env = want + (this.env - want) * (want > this.env ? up : down);
      const g = 1 - lin(-this.env);
      this.low[0] = l[i]! + (this.low[0]! - l[i]!) * a;
      this.low[1] = r[i]! + (this.low[1]! - r[i]!) * a;
      l[i] = l[i]! - (l[i]! - this.low[0]) * g;
      r[i] = r[i]! - (r[i]! - this.low[1]) * g;
    }
  }
}

/** Линия задержки с чтением между сэмплами. */
class Line {
  private readonly x: Float32Array;
  private at = 0;
  constructor(size: number) { this.x = new Float32Array(2 ** Math.ceil(Math.log2(size + 4))); }
  put(v: number) { this.x[this.at++ & (this.x.length - 1)] = v; }
  /** back: сколько сэмплов назад, 1 это последний положенный. */
  get(back: number): number {
    const whole = Math.floor(back);
    const f = back - whole;
    const m = this.x.length - 1;
    const a = this.x[(this.at - whole) & m]!;
    return f ? a + (this.x[(this.at - whole - 1) & m]! - a) * f : a;
  }
}

const COMBS = [1557, 1617, 1491, 1422, 1277, 1356, 1188, 1116];
const PASSES = [225, 556, 441, 341];
/** Комната из восьми гребёнок и четырёх сдвигов фазы (Freeverb), частота 48 кГц. */
class Reverb implements Unit {
  readonly latency = 0;
  private readonly combs = [0, 23].map((shift) => COMBS.map((n) => ({ n: Math.round((n + shift) * 1.088), line: new Line(4000), low: 0 })));
  private readonly passes = [0, 23].map((shift) => PASSES.map((n) => ({ n: Math.round((n + shift) * 1.088), line: new Line(1000) })));
  private readonly pre = new Line(RATE * 0.21);
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const mix = num(p, 'mix') / 100;
    const size = 0.4 + (num(p, 'size') / 100) * 1.2;
    const damp = (num(p, 'damping') / 100) * 0.7;
    const back = Math.round((num(p, 'predelay') / 1000) * RATE) + 1;
    const wide = num(p, 'width') / 200;
    // Гребёнка длиной n теряет 60 дБ за decay секунд.
    const loss = COMBS.map((n) => 10 ** ((-3 * n * 1.088 * size) / RATE / num(p, 'decay')));
    const wet = [0, 0];
    for (let i = from; i < to; i++) {
      this.pre.put((l[i]! + r[i]!) * 0.5);
      const x = this.pre.get(back) * 0.12;
      for (let c = 0; c < 2; c++) {
        let sum = 0;
        this.combs[c]!.forEach((k, j) => {
          const y = k.line.get(Math.max(1, Math.round(k.n * size)));
          k.low = y + (k.low - y) * damp;
          k.line.put(x + k.low * loss[j]! + 1e-18);
          sum += y;
        });
        for (const a of this.passes[c]!) {
          const y = a.line.get(a.n);
          a.line.put(sum + y * 0.5);
          sum = y - sum * 0.5;
        }
        wet[c] = sum;
      }
      const [a, b] = [wet[0]! * (0.5 + wide) + wet[1]! * (0.5 - wide), wet[1]! * (0.5 + wide) + wet[0]! * (0.5 - wide)];
      l[i] = l[i]! * (1 - mix) + a * mix * 2;
      r[i] = r[i]! * (1 - mix) + b * mix * 2;
    }
  }
}

/** Шум, который от запуска к запуску один и тот же. */
class Noise {
  private s: number;
  constructor(seed: number) { this.s = (seed * 2654435761) >>> 0 || 1; }
  next(): number {
    let x = this.s;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.s = x >>> 0;
    return (this.s / 4294967296) * 2 - 1;
  }
}
const ROOMS: Record<string, { seconds: number; dark: number; early: number; density: number }> = {
  room: { seconds: 0.5, dark: 0.35, early: 12, density: 1 }, hall: { seconds: 2.2, dark: 0.55, early: 18, density: 1 }, church: { seconds: 4.5, dark: 0.7, early: 26, density: 1 },
  plate: { seconds: 1.6, dark: 0.12, early: 0, density: 1 }, spring: { seconds: 1.8, dark: 0.45, early: 0, density: 0.12 },
};
const made = new Map<string, readonly [Float32Array, Float32Array]>();
/** Импульс комнаты: ранние отражения и хвост, который гаснет и темнеет. */
export function roomImpulse(name: string): readonly [Float32Array, Float32Array] {
  let out = made.get(name);
  if (!out) {
    const r = ROOMS[name] ?? ROOMS.hall!;
    const length = Math.round(r.seconds * RATE);
    const channels = [0, 1].map((c) => {
      const noise = new Noise(name.length * 131 + c * 977 + 5);
      const x = new Float32Array(length);
      let low = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const v = r.density < 1 && Math.abs(noise.next()) > r.density ? 0 : noise.next();
        const k = Math.min(0.97, r.dark + t * 0.35);
        low = v + (low - v) * k;
        x[i] = low * 10 ** (-3 * t) * Math.min(1, i / 200);
        if (name === 'spring') x[i] = x[i]! * (0.6 + 0.4 * Math.sin(i * i * 2e-7 * (1 + c * 0.03)));
      }
      for (let k = 0; k < r.early; k++) { const at = Math.round((0.004 + Math.abs(noise.next()) * 0.07) * RATE); if (at < length) x[at] = x[at]! + noise.next() * 1.6 * Math.exp(-at / (0.05 * RATE)); }
      return x;
    }) as [Float32Array, Float32Array];
    out = level(channels);
    made.set(name, out);
  }
  return out;
}
/** Громкость у всех импульсов одна: сумма квадратов равна единице. */
export function level(x: readonly [Float32Array, Float32Array]): readonly [Float32Array, Float32Array] {
  let e = 0;
  for (const c of x) for (const v of c) e += v * v;
  const k = 1 / Math.sqrt(Math.max(1e-12, e / 2));
  return [x[0].map((v) => v * k), x[1].map((v) => v * k)];
}
class Impulse implements Unit {
  readonly latency = 1024;
  private conv: Convolver | null = null;
  private key = '';
  private readonly dry = [new Line(1100), new Line(1100)];
  private readonly wet = [new Line(RATE * 0.21), new Line(RATE * 0.21)];
  private readonly out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  constructor(private readonly files: Impulses) {}
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const space = p('space') as string;
    const file = space === 'file' ? this.files.get(p('file') as string) : undefined;
    const key = space === 'file' ? `file/${p('file')}/${!!file}` : space;
    if (key !== this.key) { this.key = key; const h = space === 'file' ? file : roomImpulse(space); this.conv = h ? new Convolver(...h) : null; }
    const mix = this.conv ? num(p, 'mix') / 100 : 0;
    const back = Math.round((num(p, 'predelay') / 1000) * RATE) + 1;
    const n = to - from;
    const [a, b] = [l.subarray(from, to), r.subarray(from, to)];
    if (this.conv) this.conv.run(a, b, this.out[0]!, this.out[1]!, 0, n);
    for (let i = 0; i < n; i++) {
      this.dry[0]!.put(a[i]!); this.dry[1]!.put(b[i]!);
      this.wet[0]!.put(this.out[0]![i]!); this.wet[1]!.put(this.out[1]![i]!);
      a[i] = this.dry[0]!.get(1025) * (1 - mix) + (mix ? this.wet[0]!.get(back) * mix : 0);
      b[i] = this.dry[1]!.get(1025) * (1 - mix) + (mix ? this.wet[1]!.get(back) * mix : 0);
    }
  }
}
class Echo implements Unit {
  readonly latency = 0;
  private readonly line = [new Line(RATE * 2.01), new Line(RATE * 2.01)];
  private readonly low = [0, 0];
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const back = Math.max(1, (num(p, 'time') / 1000) * RATE);
    const [feedback, mix] = [num(p, 'feedback') / 100, num(p, 'mix') / 100];
    const a = Math.exp((-2 * Math.PI * num(p, 'tone')) / RATE);
    [l, r].forEach((x, c) => {
      const line = this.line[c]!;
      let low = this.low[c]!;
      for (let i = from; i < to; i++) {
        const y = line.get(back);
        low = y + (low - y) * a;
        line.put(x[i]! + low * feedback + 1e-18);
        x[i] = x[i]! + low * mix;
      }
      this.low[c] = low;
    });
  }
}
class Delay implements Unit {
  readonly latency = 0;
  private readonly line = [new Line(RATE * 1.01), new Line(RATE * 1.01)];
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const mix = num(p, 'mix') / 100;
    ([['left', l], ['right', r]] as const).forEach(([k, x], c) => {
      const back = 1 + (num(p, k) / 1000) * RATE;
      const line = this.line[c]!;
      for (let i = from; i < to; i++) { line.put(x[i]!); x[i] = x[i]! * (1 - mix) + line.get(back) * mix; }
    });
  }
}
class Widen implements Unit {
  readonly latency = 0;
  private low = 0;
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const k = num(p, 'width') / 100;
    const mono = num(p, 'mono');
    const a = mono > 0 ? Math.exp((-2 * Math.PI * mono) / RATE) : 0;
    for (let i = from; i < to; i++) {
      const mid = (l[i]! + r[i]!) / 2;
      let side = (l[i]! - r[i]!) / 2;
      if (mono > 0) { this.low = side + (this.low - side) * a; side -= this.low; }
      l[i] = mid + side * k;
      r[i] = mid - side * k;
    }
  }
}
class Drive implements Unit {
  readonly latency = 0;
  private readonly f = new Filter();
  private readonly past = [0, 0];
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const [g, mix] = [lin(num(p, 'drive')), num(p, 'mix') / 100];
    const back = 1 / Math.tanh(Math.min(3, g)) / Math.max(1, Math.sqrt(g / 3));
    this.f.set('lowpass', num(p, 'tone'), 0.7071);
    const n = to - from;
    [l, r].forEach((x, c) => {
      const wet = new Float32Array(n);
      let z = this.past[c]!;
      for (let i = 0; i < n; i++) {
        // Две точки на сэмпл: меньше свиста от искажения.
        const v = x[from + i]!;
        wet[i] = ((Math.tanh(((v + z) / 2) * g) + Math.tanh(v * g)) / 2) * back;
        z = v;
      }
      this.past[c] = z;
      this.f.run(wet, c as 0 | 1, 0, n);
      for (let i = 0; i < n; i++) x[from + i] = x[from + i]! * (1 - mix) + wet[i]! * mix;
    });
  }
}
class Robot implements Unit {
  readonly latency = 0;
  private phase = 0;
  private readonly line = [new Line(6000), new Line(6000)];
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const [freq, comb, mix] = [num(p, 'freq'), num(p, 'comb') / 100, num(p, 'mix') / 100];
    const back = Math.min(5000, RATE / freq);
    for (let i = from; i < to; i++) {
      const ring = Math.sin(this.phase);
      this.phase = (this.phase + (2 * Math.PI * freq) / RATE) % (2 * Math.PI);
      for (const [c, x] of [l, r].entries()) {
        const line = this.line[c]!;
        const y = x[i]! * (0.35 + 0.65 * ring) + line.get(back) * comb * 0.85;
        line.put(y + 1e-18);
        x[i] = x[i]! * (1 - mix) + y * mix * (1 - comb * 0.35);
      }
    }
  }
}
class Wobble implements Unit {
  readonly latency = 0;
  private phase = 0;
  private readonly line = [new Line(4000), new Line(4000)];
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const [rate, depth, mix] = [num(p, 'rate'), (num(p, 'depth') / 1000) * RATE, num(p, 'mix') / 100];
    for (let i = from; i < to; i++) {
      this.phase = (this.phase + (2 * Math.PI * rate) / RATE) % (2 * Math.PI);
      this.line[0]!.put(l[i]!);
      this.line[1]!.put(r[i]!);
      l[i] = l[i]! * (1 - mix) + this.line[0]!.get(2 + depth * (1 + Math.sin(this.phase))) * mix;
      r[i] = r[i]! * (1 - mix) + this.line[1]!.get(2 + depth * (1 + Math.sin(this.phase + 1.3))) * mix;
    }
  }
}
class Hiss implements Unit {
  readonly latency = 0;
  private readonly noise: Noise;
  private readonly pink = [0, 0, 0];
  private crack = 0;
  constructor(seed: number) { this.noise = new Noise(seed); }
  run(l: Float32Array, r: Float32Array, from: number, to: number, p: Params) {
    const level = lin(num(p, 'level'));
    const kind = p('kind') as string;
    const z = this.pink;
    for (let i = from; i < to; i++) {
      const w = this.noise.next();
      let v = w;
      if (kind === 'pink') { z[0] = 0.997 * z[0]! + 0.029 * w; z[1] = 0.985 * z[1]! + 0.032 * w; z[2] = 0.95 * z[2]! + 0.048 * w; v = (z[0] + z[1] + z[2] + w * 0.05) * 2; }
      else if (kind === 'crackle') { if (Math.abs(this.noise.next()) > 0.9996) this.crack = w * 14; this.crack *= 0.75; v = w * 0.4 + this.crack; }
      l[i] = l[i]! + v * level;
      r[i] = r[i]! + v * level;
    }
  }
}

export function makeUnit(type: SoundEffectType, seed: number, files: Impulses): Unit {
  switch (type) {
    case 'eq': return new Eq();
    case 'highpass': case 'lowpass': return new Cascade(type);
    case 'notch': return new Notch();
    case 'dehum': return new Dehum();
    case 'compressor': return new Compressor();
    case 'limiter': return new Limiter();
    case 'gate': return new Gate(false);
    case 'expander': return new Gate(true);
    case 'deesser': return new Deesser();
    case 'multiband': return new Multiband();
    case 'voiceClean': return new VoiceClean();
    case 'dereverb': return new Dereverb();
    case 'enhance': return new Enhance(new Compressor(), new Deesser());
    case 'reverb': return new Reverb();
    case 'impulse': return new Impulse(files);
    case 'repeat': return new Echo();
    case 'delay': return new Delay();
    case 'widen': return new Widen();
    case 'drive': return new Drive();
    case 'robot': return new Robot();
    case 'wobble': return new Wobble();
    case 'noise': return new Hiss(seed);
  }
}
