/** БПФ по степеням двойки, на месте. Таблицы считаются один раз на размер. */
const tables = new Map<number, { cos: Float64Array; sin: Float64Array; rev: Uint32Array }>();
function tableOf(n: number) {
  let t = tables.get(n);
  if (!t) {
    const bits = Math.log2(n);
    t = { cos: Float64Array.from({ length: n / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / n)), sin: Float64Array.from({ length: n / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / n)), rev: new Uint32Array(n) };
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); t.rev[i] = r; }
    tables.set(n, t);
  }
  return t;
}
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  const { cos, sin, rev } = tableOf(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i]!;
    if (j > i) { const [a, b] = [re[i]!, im[i]!]; re[i] = re[j]!; im[i] = im[j]!; re[j] = a; im[j] = b; }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size *= 2) {
    const [half, step] = [size / 2, n / size];
    for (let s = 0; s < n; s += size) {
      for (let k = 0; k < half; k++) {
        const [wr, wi] = [cos[k * step]!, sign * sin[k * step]!];
        const [a, b] = [s + k, s + k + half];
        const tr = re[b]! * wr - im[b]! * wi;
        const ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] = re[i]! / n; im[i] = im[i]! / n; }
}

/** Свёртка с импульсом комнаты кусками по HALF сэмплов. Левый канал живёт в действительной части, правый в мнимой. */
export const HALF = 1024;
export class Convolver {
  private readonly parts: { lr: Float64Array; li: Float64Array; rr: Float64Array; ri: Float64Array }[] = [];
  private readonly past: { lr: Float64Array; li: Float64Array; rr: Float64Array; ri: Float64Array }[] = [];
  private input = [new Float64Array(HALF * 2), new Float64Array(HALF * 2)];
  private output = [new Float64Array(HALF), new Float64Array(HALF)];
  private at = 0;
  private head = 0;
  readonly latency = HALF;
  constructor(left: Float32Array, right: Float32Array) {
    const spectrum = (x: Float32Array, from: number) => {
      const [re, im] = [new Float64Array(HALF * 2), new Float64Array(HALF * 2)];
      for (let i = 0; i < HALF && from + i < x.length; i++) re[i] = x[from + i]!;
      fft(re, im);
      return [re, im] as const;
    };
    for (let p = 0; p < Math.max(left.length, right.length); p += HALF) {
      const [lr, li] = spectrum(left, p);
      const [rr, ri] = spectrum(right, p);
      this.parts.push({ lr, li, rr, ri });
      this.past.push({ lr: new Float64Array(HALF * 2), li: new Float64Array(HALF * 2), rr: new Float64Array(HALF * 2), ri: new Float64Array(HALF * 2) });
    }
  }
  /** Выход опаздывает на latency сэмплов. */
  run(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, from: number, to: number): void {
    for (let i = from; i < to; i++) {
      this.input[0]![HALF + this.at] = l[i]!;
      this.input[1]![HALF + this.at] = r[i]!;
      outL[i] = this.output[0]![this.at]!;
      outR[i] = this.output[1]![this.at]!;
      if (++this.at === HALF) { this.turn(); this.at = 0; }
    }
  }
  private turn(): void {
    const n = this.parts.length;
    if (!n) return;
    this.head = (this.head + n - 1) % n;
    const now = this.past[this.head]!;
    now.lr.set(this.input[0]!); now.li.fill(0);
    now.rr.set(this.input[1]!); now.ri.fill(0);
    fft(now.lr, now.li);
    fft(now.rr, now.ri);
    const size = HALF * 2;
    const [re, im] = [new Float64Array(size), new Float64Array(size)];
    for (let p = 0; p < n; p++) {
      const x = this.past[(this.head + p) % n]!;
      const h = this.parts[p]!;
      for (let k = 0; k < size; k++) {
        const [ar, ai] = [x.lr[k]! * h.lr[k]! - x.li[k]! * h.li[k]!, x.lr[k]! * h.li[k]! + x.li[k]! * h.lr[k]!];
        const [br, bi] = [x.rr[k]! * h.rr[k]! - x.ri[k]! * h.ri[k]!, x.rr[k]! * h.ri[k]! + x.ri[k]! * h.rr[k]!];
        // Оба ответа действительные, поэтому один обратный ход возвращает сразу два канала.
        re[k] = re[k]! + ar - bi;
        im[k] = im[k]! + ai + br;
      }
    }
    fft(re, im, true);
    this.output[0]!.set(re.subarray(HALF));
    this.output[1]!.set(im.subarray(HALF));
    for (const x of this.input) x.copyWithin(0, HALF);
  }
}
