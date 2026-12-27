/** Доводка силуэта (MK-10): модель считает мелкую картинку, а волосам нужна крупная. */

/** Среднее в окне 2r+1 по обеим осям, на краях окно меньше. */
function mean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const pass = (from: Float32Array, n: number, m: number, along: number, across: number) => {
    const to = new Float32Array(from.length);
    for (let i = 0; i < n; i++) {
      let [s, c] = [0, 0];
      const at = i * across;
      for (let j = 0; j < Math.min(r, m); j++) { s += from[at + j * along]!; c++; }
      for (let j = 0; j < m; j++) {
        if (j + r < m) { s += from[at + (j + r) * along]!; c++; }
        if (j - r - 1 >= 0) { s -= from[at + (j - r - 1) * along]!; c--; }
        to[at + j * along] = s / c;
      }
    }
    return to;
  };
  return pass(pass(src, h, w, 1, w), w, h, w, 1);
}

/** Прямые, которыми матте выражается через яркость картинки вокруг каждой точки. */
export function guide(gray: Float32Array, matte: Float32Array, w: number, h: number, r = 4, eps = 4e-4): { a: Float32Array; b: Float32Array } {
  const times = (x: Float32Array, y: Float32Array) => x.map((v, i) => v * y[i]!);
  const [mi, mp, ii, ip] = [mean(gray, w, h, r), mean(matte, w, h, r), mean(times(gray, gray), w, h, r), mean(times(gray, matte), w, h, r)];
  const a = mi.map((m, i) => (ip[i]! - m * mp[i]!) / (ii[i]! - m * m + eps));
  const b = mp.map((p, i) => p - a[i]! * mi[i]!);
  return { a: mean(a, w, h, r), b: mean(b, w, h, r) };
}

/**
 * Крупное матте по мелкому: рядом с краем форма берётся с самой картинки. Внутри и снаружи ничего не меняется.
 * big: яркость крупной картинки 0..1. На выходе 0..255.
 */
export function sharpen(small: { gray: Float32Array; matte: Float32Array; w: number; h: number }, big: Float32Array, W: number, H: number): Uint8ClampedArray<ArrayBuffer> {
  const { a, b } = guide(small.gray, small.matte, small.w, small.h);
  const out = new Uint8ClampedArray(W * H);
  const { w, h, matte } = small;
  const xs = Array.from({ length: W }, (_, x) => { const v = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / W - 0.5)); const i = Math.min(w - 2, v | 0); return [i, v - i] as const; });
  for (let y = 0; y < H; y++) {
    const v = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / H - 0.5));
    const j = Math.min(h - 2, v | 0);
    const fy = v - j;
    for (let x = 0; x < W; x++) {
      const [i, fx] = xs[x]!;
      const o = j * w + i;
      const read = (m: Float32Array) => { const t = m[o]! + (m[o + 1]! - m[o]!) * fx; return t + (m[o + w]! + (m[o + w + 1]! - m[o + w]!) * fx - t) * fy; };
      const m = read(matte);
      const k = read(a) * big[y * W + x]! + read(b);
      // Ровные места оставляем модели, поправка нужна только на краю.
      // Где модель уверена, поправка почти не действует: иначе блик на шлеме становится дырой.
      const most = Math.min(0.5, 3 * m * (1 - m));
      const s = m + Math.min(most, Math.max(-most, Math.min(1, Math.max(0, k)) - m));
      out[y * W + x] = Math.min(1, Math.max(0, (s - 0.02) / 0.96)) * 255;
    }
  }
  return out;
}

/** Мигание на один кадр: соседи согласны между собой, а средний нет. Берём среднее соседей. */
export function unflicker(before: Float32Array, now: Float32Array, after: Float32Array): Float32Array {
  return now.map((v, i) => {
    const [p, n] = [before[i]!, after[i]!];
    return Math.abs(p - n) < 0.1 && Math.abs(v - p) > 0.1 && Math.abs(v - n) > 0.1 ? (p + n) / 2 : v;
  });
}
