export const RATE = 48_000;
export type Coefs = { b0: number; b1: number; b2: number; a1: number; a2: number };
export type FilterKind = 'bell' | 'lowshelf' | 'highshelf' | 'highpass' | 'lowpass' | 'notch' | 'bandpass';

/** Формулы RBJ. Частота не выше 0,49 от половины частоты сэмплов, иначе фильтр разваливается. */
export function biquad(kind: FilterKind, freq: number, q: number, gain = 0): Coefs {
  const w = (2 * Math.PI * Math.min(RATE * 0.49, Math.max(5, freq))) / RATE;
  const [cos, sin] = [Math.cos(w), Math.sin(w)];
  const alpha = sin / (2 * Math.max(0.05, q));
  const A = 10 ** (gain / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (kind) {
    case 'bell': [b0, b1, b2, a0, a1, a2] = [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A]; break;
    case 'lowshelf': {
      const r = 2 * Math.sqrt(A) * alpha;
      [b0, b1, b2] = [A * (A + 1 - (A - 1) * cos + r), 2 * A * (A - 1 - (A + 1) * cos), A * (A + 1 - (A - 1) * cos - r)];
      [a0, a1, a2] = [A + 1 + (A - 1) * cos + r, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - r];
      break;
    }
    case 'highshelf': {
      const r = 2 * Math.sqrt(A) * alpha;
      [b0, b1, b2] = [A * (A + 1 + (A - 1) * cos + r), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - r)];
      [a0, a1, a2] = [A + 1 - (A - 1) * cos + r, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - r];
      break;
    }
    case 'highpass': [b0, b1, b2, a0, a1, a2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha]; break;
    case 'lowpass': [b0, b1, b2, a0, a1, a2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha]; break;
    case 'notch': [b0, b1, b2, a0, a1, a2] = [1, -2 * cos, 1, 1 + alpha, -2 * cos, 1 - alpha]; break;
    case 'bandpass': [b0, b1, b2, a0, a1, a2] = [alpha, 0, -alpha, 1 + alpha, -2 * cos, 1 - alpha]; break;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
/** Насколько фильтр поднимает частоту, в децибелах. Для графика эквалайзера. */
export function responseDb(c: Coefs, freq: number): number {
  const w = (2 * Math.PI * freq) / RATE;
  const [c1, s1, c2, s2] = [Math.cos(w), Math.sin(w), Math.cos(2 * w), Math.sin(2 * w)];
  const top = (c.b0 + c.b1 * c1 + c.b2 * c2) ** 2 + (c.b1 * s1 + c.b2 * s2) ** 2;
  const bottom = (1 + c.a1 * c1 + c.a2 * c2) ** 2 + (c.a1 * s1 + c.a2 * s2) ** 2;
  return 10 * Math.log10(Math.max(1e-12, top / bottom));
}
/** Добротности звеньев Баттерворта: 12, 24 и 48 дБ на октаву. */
export const SLOPES: Record<string, readonly number[]> = { 12: [0.7071], 24: [0.5412, 1.3066], 48: [0.5098, 0.6013, 0.9, 2.5629] };

/** Один фильтр на оба канала. Память в двойной точности: низкие частоты иначе шумят. */
export class Filter {
  private z = [0, 0, 0, 0];
  private key = '';
  private c: Coefs = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  set(kind: FilterKind, freq: number, q: number, gain = 0): this {
    const key = `${kind}/${freq}/${q}/${gain}`;
    if (key !== this.key) { this.key = key; this.c = biquad(kind, freq, q, gain); }
    return this;
  }
  run(x: Float32Array, channel: 0 | 1, from: number, to: number): void {
    const { b0, b1, b2, a1, a2 } = this.c;
    let [s1, s2] = [this.z[channel * 2]!, this.z[channel * 2 + 1]!];
    for (let i = from; i < to; i++) {
      const v = x[i]!;
      const y = b0 * v + s1;
      s1 = b1 * v - a1 * y + s2;
      s2 = b2 * v - a2 * y;
      x[i] = y;
    }
    // Почти ноль считается медленно, а слышно его всё равно нет.
    this.z[channel * 2] = Math.abs(s1) < 1e-20 ? 0 : s1;
    this.z[channel * 2 + 1] = Math.abs(s2) < 1e-20 ? 0 : s2;
  }
  one(v: number, channel: 0 | 1): number {
    const c = this.c;
    const i = channel * 2;
    const y = c.b0 * v + this.z[i]!;
    this.z[i] = c.b1 * v - c.a1 * y + this.z[i + 1]!;
    this.z[i + 1] = c.b2 * v - c.a2 * y;
    return y;
  }
}
