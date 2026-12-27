/** Громкость по ITU-R BS.1770-4: K-фильтр, блоки по 400 мс, два порога. Частота 48 кГц. */
type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };
const SHELF: Biquad = { b0: 1.53512485958697, b1: -2.69169618940638, b2: 1.19839281085285, a1: -1.69065929318241, a2: 0.73248077421585 };
const HIGHPASS: Biquad = { b0: 1, b1: -2, b2: 1, a1: -1.99004745483398, a2: 0.99007225036621 };
const STEP = 4800; // 100 мс

/** Фильтр для true peak: вчетверо чаще сэмплов, 12 точек на фазу. */
const PHASES = [0, 1, 2, 3].map((p) => {
  const h = Float64Array.from({ length: 12 }, (_, k) => {
    const x = k - 5.5 + 0.5 - p / 4;
    const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / 6.5);
    return (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w;
  });
  const sum = h.reduce((a, b) => a + b, 0);
  return h.map((v) => v / sum);
});
const lufs = (p: number) => -0.691 + 10 * Math.log10(p);

export class LoudnessMeter {
  private state = [0, 1].map(() => [0, 0, 0, 0]);
  private steps: number[] = [];
  private sum = 0;
  private count = 0;
  private readonly past = [new Float64Array(12), new Float64Array(12)];
  private at = 0;
  /** Наибольший сэмпл и наибольшее значение между сэмплами. */
  peak = 0;
  truePeak = 0;

  push(channels: readonly Float32Array[]): void {
    const n = channels[0]!.length;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 2; c++) {
        const x = (channels[c] ?? channels[0]!)[i]!;
        const s = this.state[c]!;
        const level = Math.abs(x);
        if (level > this.peak) this.peak = level;
        const z0 = this.past[c]!;
        z0[this.at] = x;
        // Между сэмплами пик выше соседей не больше чем вдвое: тихие места не считаем.
        if (level * 2 > this.truePeak) {
          for (let p = 1; p < 4; p++) {
            let v = 0;
            const h = PHASES[p]!;
            for (let k = 0; k < 12; k++) v += h[k]! * z0[(this.at + 12 - k) % 12]!;
            if (Math.abs(v) > this.truePeak) this.truePeak = Math.abs(v);
          }
          if (level > this.truePeak) this.truePeak = level;
        }
        const y = SHELF.b0 * x + s[0]!;
        s[0] = SHELF.b1 * x - SHELF.a1 * y + s[1]!;
        s[1] = SHELF.b2 * x - SHELF.a2 * y;
        const z = HIGHPASS.b0 * y + s[2]!;
        s[2] = HIGHPASS.b1 * y - HIGHPASS.a1 * z + s[3]!;
        s[3] = HIGHPASS.b2 * y - HIGHPASS.a2 * z;
        this.sum += z * z;
      }
      this.at = (this.at + 1) % 12;
      if (++this.count === STEP) {
        this.steps.push(this.sum / STEP);
        this.sum = this.count = 0;
      }
    }
  }
  private recent(blocks: number): number | null {
    if (this.steps.length < Math.min(4, blocks)) return null;
    const list = this.steps.slice(-blocks);
    const v = lufs(list.reduce((a, b) => a + b, 0) / list.length);
    return v > -70 ? v : null;
  }
  /** За последние 400 мс. */
  get momentary(): number | null { return this.recent(4); }
  /** За последние три секунды. */
  get short(): number | null { return this.recent(30); }

  /** LUFS за весь ролик. null: тишина или короче 0.4 с. */
  get integrated(): number | null {
    const blocks: number[] = [];
    for (let i = 3; i < this.steps.length; i++) blocks.push((this.steps[i]! + this.steps[i - 1]! + this.steps[i - 2]! + this.steps[i - 3]!) / 4);
    const mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / l.length;
    const loud = blocks.filter((p) => lufs(p) > -70);
    if (!loud.length) return null;
    const gate = lufs(mean(loud)) - 10;
    return lufs(mean(loud.filter((p) => lufs(p) > gate)));
  }
  /** Пик в dBFS, с учётом значений между сэмплами. */
  get peakDb(): number {
    return 20 * Math.log10(Math.max(this.peak, this.truePeak));
  }
}
