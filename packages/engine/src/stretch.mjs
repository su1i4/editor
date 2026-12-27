/**
 * Меняет ход времени звука. pitch: высота голоса остаётся, иначе звук плывёт, как пластинка.
 * read(from, count) отдаёт два канала исходника, map(t) говорит, где читать в момент t. Всё в сэмплах 48 кГц.
 *
 * С высотой: звук режется на куски по 40 мс с перехлёстом вдвое, и каждый следующий кусок
 * сдвигается не больше чем на 10 мс туда, где он продолжает предыдущий без щелчка (WSOLA).
 */
export const HOP = 960;
const WINDOW = HOP * 2;
const REACH = 480;
/** Медленнее этого слышно только гудение одного куска, поэтому молчим. */
const STILL = 0.03;

const hann = Float32Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / WINDOW));

export class Stretch {
  constructor(read, map, pitch) {
    this.read = read;
    this.map = map;
    this.pitch = pitch;
    this.tail = null;
  }

  /** Следующие count сэмплов начиная с from. Подряд идущие вызовы продолжают друг друга. */
  async render(from, count) {
    return this.pitch ? this.grains(from, count) : this.plain(from, count);
  }

  async plain(from, count) {
    const [a, b] = [this.map(from), this.map(from + count)];
    const lo = Math.floor(Math.min(a, b)) - 2;
    const src = await this.read(lo, Math.ceil(Math.max(a, b)) + 4 - lo);
    const out = [new Float32Array(count), new Float32Array(count)];
    let at = a;
    for (let i = 0; i < count; i++) {
      const next = this.map(from + i + 1);
      const width = Math.abs(next - at);
      const n = Math.max(1, Math.min(32, Math.round(width)));
      for (let c = 0; c < 2; c++) {
        let sum = 0;
        // Быстрее обычного: среднее по пройденному куску, иначе высокие частоты превращаются в свист.
        for (let k = 0; k < n; k++) sum += cubic(src[c], at + ((next - at) * k) / n - lo);
        out[c][i] = width < STILL ? 0 : sum / n;
      }
      at = next;
    }
    return out;
  }

  async grains(from, count) {
    const out = [new Float32Array(count), new Float32Array(count)];
    const first = Math.floor(from / HOP) - 1;
    const last = Math.ceil((from + count) / HOP);
    for (let g = first; g < last; g++) {
      const grain = await this.grain(g);
      const at = g * HOP - from;
      for (let c = 0; c < 2; c++) for (let i = Math.max(0, -at); i < WINDOW && at + i < count; i++) out[c][at + i] += grain[c][i];
    }
    return out;
  }

  async grain(g) {
    if (this.kept?.has(g)) return this.kept.get(g);
    this.kept ??= new Map();
    const want = Math.round(this.map(g * HOP));
    const rate = Math.abs(this.map((g + 1) * HOP) - this.map(g * HOP)) / HOP;
    const lo = want - REACH;
    const src = await this.read(lo, WINDOW + 2 * REACH + HOP);
    let shift = 0;
    // Обычная скорость и так продолжает прошлый кусок точно, искать нечего.
    const natural = this.tail?.g === g - 1 ? this.tail.at + HOP : null;
    if (natural !== null && natural !== want) shift = match(src, this.tail.next);
    const at = REACH + shift;
    const grain = [0, 1].map((c) => Float32Array.from(hann, (w, i) => (rate < STILL ? 0 : w * src[c][at + i])));
    this.tail = { g, at: lo + at, next: [0, 1].map((c) => src[c].slice(at + HOP, at + HOP + HOP)) };
    this.kept.set(g, grain);
    for (const old of this.kept.keys()) if (old < g - 2) this.kept.delete(old);
    return grain;
  }
}

/**
 * Высота в полутонах. Исходник читается в step раз быстрее, а обход по нему во столько же раз медленнее:
 * скорость остаётся прежней, меняется только высота.
 */
export function pitched(read, map, semitones, keep) {
  if (!semitones) return new Stretch(read, map, keep);
  if (!keep) {
    // Скорость меняет высоту сама, а сдвиг добавляется сверху.
    const plain = new Stretch(read, map, false);
    return pitched((from, count) => plain.render(from, count), (t) => t, semitones, true);
  }
  const step = 2 ** (semitones / 12);
  const faster = async (from, count) => {
    const lo = Math.floor(from * step) - 2;
    const src = await read(lo, Math.ceil(count * step) + 6);
    const n = Math.max(1, Math.round(step * 2));
    return src.map((x) => Float32Array.from({ length: count }, (_, i) => {
      const at = (from + i) * step - lo;
      if (step <= 1) return cubic(x, at);
      let sum = 0;
      for (let k = 0; k < n; k++) sum += cubic(x, at + (k / n - 0.5) * step);
      return sum / n;
    }));
  };
  return new Stretch(faster, (t) => map(t) / step, true);
}

/** Сдвиг, при котором начало нового куска больше всего похоже на продолжение старого. */
function match(src, next) {
  const mono = (x, i) => x[0][i] + x[1][i];
  const score = (shift, step) => {
    let [dot, energy] = [0, 1e-9];
    for (let i = 0; i < HOP; i += step) {
      const v = mono(src, REACH + shift + i);
      dot += v * mono(next, i);
      energy += v * v;
    }
    return dot / Math.sqrt(energy);
  };
  let best = 0;
  let top = score(0, 4);
  for (let s = -REACH; s <= REACH; s += 6) {
    const v = score(s, 4);
    if (v > top) [top, best] = [v, s];
  }
  const near = best;
  top = -Infinity;
  for (let s = Math.max(-REACH, near - 6); s <= Math.min(REACH, near + 6); s++) {
    const v = score(s, 2);
    if (v > top) [top, best] = [v, s];
  }
  return best;
}

function cubic(x, t) {
  const i = Math.floor(t);
  const f = t - i;
  const [a, b, c, d] = [x[i - 1] ?? 0, x[i] ?? 0, x[i + 1] ?? 0, x[i + 2] ?? 0];
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
}
