import { fft } from './fft.ts';
import { RATE } from './filters.ts';

/** Отрезок в сэмплах 48 кГц. */
export type Span = { from: number; to: number };

const rank = (x: Float32Array | Float64Array, q: number) => { const s = Float64Array.from(x).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0; };

/**
 * AU-21. Где говорят. Смотрим на громкость полосы голоса: порог сам встаёт между фоном комнаты и словами,
 * поэтому тихая и громкая записи размечаются одинаково.
 */
export function speechSpans(x: Float32Array): Span[] {
  const hop = RATE / 50;
  const n = Math.floor(x.length / hop);
  if (!n) return [];
  const level = new Float32Array(n);
  // Однополюсные срезы 200 Гц и 4 кГц: гул и шипение не считаются речью.
  const [a, b] = [1 - Math.exp((-2 * Math.PI * 200) / RATE), 1 - Math.exp((-2 * Math.PI * 4000) / RATE)];
  let [low, band] = [0, 0];
  for (let k = 0; k < n; k++) {
    let e = 0;
    for (let i = k * hop; i < (k + 1) * hop; i++) { low += a * (x[i]! - low); band += b * (x[i]! - low - band); e += band * band; }
    level[k] = 10 * Math.log10(e / hop + 1e-12);
  }
  const loud = rank(level, 0.95);
  if (loud < -60) return [];
  const gate = Math.max(loud - 28, Math.min(rank(level, 0.1) + 9, loud - 10));
  const out: Span[] = [];
  for (let k = 0; k < n; k++) {
    if (level[k]! < gate) continue;
    const [from, to] = [Math.max(0, k * hop - hop), Math.min(x.length, (k + 1) * hop + hop * 5)];
    const last = out.at(-1);
    // Паузы между словами короче 0,3 с это ещё та же фраза.
    if (last && from - last.to < RATE * 0.2) last.to = to;
    else out.push({ from, to });
  }
  // Щелчок или стук не слово.
  return out.filter((s) => s.to - s.from > hop * 6 + RATE * 0.06);
}

const FPS = 100;
const HOP = RATE / FPS;
const SIZE = 2048;
const BANDS = 36;

/** Насколько резко в каждой сотой доле секунды прибавился звук, по всем полосам сразу. */
function onsets(x: Float32Array): Float64Array {
  const n = Math.ceil(x.length / HOP);
  const flux = new Float64Array(n);
  const window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  const edges = Int32Array.from({ length: BANDS + 1 }, (_, i) => Math.round((40 * (12_000 / 40) ** (i / BANDS) * SIZE) / RATE));
  let last = new Float64Array(BANDS).fill(-9);
  const [re, im] = [new Float64Array(SIZE), new Float64Array(SIZE)];
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < SIZE; i++) { re[i] = (x[k * HOP + i - SIZE / 2] ?? 0) * window[i]!; im[i] = 0; }
    fft(re, im);
    const now = new Float64Array(BANDS);
    for (let b = 0; b < BANDS; b++) {
      let e = 0;
      const [p, q] = [edges[b]!, Math.max(edges[b]! + 1, edges[b + 1]!)];
      for (let i = p; i < q; i++) e += re[i]! ** 2 + im[i]! ** 2;
      now[b] = Math.log10(e / (q - p) + 1e-2);
      if (k) flux[k]! += Math.max(0, now[b]! - last[b]!);
    }
    last = now;
  }
  // Убираем медленный фон, приводим к единичному разбросу.
  const out = new Float64Array(n);
  let sum = 0;
  for (let k = 0; k < n; k++) {
    let [m, c] = [0, 0];
    for (let i = Math.max(0, k - 50); i < Math.min(n, k + 50); i++) { m += flux[i]!; c++; }
    out[k] = Math.max(0, flux[k]! - m / c);
    sum += out[k]! ** 2;
  }
  const dev = Math.sqrt(sum / Math.max(1, n)) || 1;
  return out.map((v) => v / dev);
}

/** AU-23. Удары музыки в сэмплах и темп. Меньше четырёх секунд или нет ритма: пусто. */
export function findBeats(x: Float32Array): { tempo: number; at: number[] } {
  const none = { tempo: 0, at: [] };
  const on = onsets(x);
  const n = on.length;
  if (n < 4 * FPS) return none;
  // Темп: на каком сдвиге рисунок ударов похож сам на себя. Между 60 и 200 ударами, ближе к 120.
  const [lo, hi] = [Math.floor((60 * FPS) / 200), Math.ceil((60 * FPS) / 55)];
  const corr = new Float64Array(hi * 4 + 2);
  let self = 0;
  for (let i = 0; i < n; i++) self += on[i]! ** 2;
  if (!self) return none;
  for (let lag = 1; lag < corr.length; lag++) { let s = 0; for (let i = lag; i < n; i++) s += on[i]! * (on[i - lag]! + 0.5 * ((on[i - lag - 1] ?? 0) + (on[i - lag + 1] ?? 0))); corr[lag] = (s / self) * (n / Math.max(n / 4, n - lag)); }
  let [period, best] = [0, 0];
  for (let lag = lo; lag <= hi; lag++) {
    const wide = (l: number) => Math.max(corr[l - 1] ?? 0, corr[l] ?? 0, corr[l + 1] ?? 0);
    const score = (corr[lag]! + 0.5 * wide(lag * 2) + 0.25 * wide(lag * 4)) * Math.exp(-0.5 * (Math.log2(lag / (FPS / 2)) / 0.9) ** 2);
    if (score > best) [best, period] = [score, lag];
  }
  // Без ритма звук похож сам на себя одинаково на любом сдвиге.
  if (!period || corr[period]! < rank(corr.subarray(lo), 0.5) + 0.12) return none;
  // Цепочка ударов: каждый на резком звуке и примерно через период от прошлого.
  const score = new Float64Array(n);
  const from = new Int32Array(n).fill(-1);
  for (let k = 0; k < n; k++) {
    let [top, at] = [0, -1];
    for (let p = Math.max(0, k - 2 * period); p <= k - Math.ceil(period / 2); p++) {
      const v = score[p]! - 100 * Math.log((k - p) / period) ** 2;
      if (v > top) [top, at] = [v, p];
    }
    score[k] = on[k]! + top;
    from[k] = at;
  }
  let end = n - 1;
  for (let k = n - 1; k >= Math.max(0, n - 2 * period); k--) if (score[k]! > score[end]!) end = k;
  const found: number[] = [];
  for (let k = end; k >= 0; k = from[k]!) found.push(k);
  found.reverse();
  // У самого конца звук обрывается, и обрыв похож на удар.
  while (found.length && found.at(-1)! * HOP > x.length - RATE * 0.08) found.pop();
  // По краям, где музыки ещё или уже нет, ударов не ставим.
  const near = (k: number) => Math.max(...[-3, -2, -1, 0, 1, 2, 3].map((d) => on[k + d] ?? 0));
  const typical = found.reduce((s, k) => s + near(k), 0) / Math.max(1, found.length);
  while (found.length && near(found[0]!) < typical * 0.3) found.shift();
  while (found.length && near(found.at(-1)!) < typical * 0.3) found.pop();
  if (found.length < 4) return none;
  const at = found.map((k) => attack(x, k * HOP));
  const gaps = at.slice(1).map((v, i) => v - at[i]!).sort((p, q) => p - q);
  return { tempo: Math.round((60 * RATE * 10) / gaps[gaps.length >> 1]!) / 10, at };
}
/** Точное место удара: где рядом энергия выросла резче всего. */
function attack(x: Float32Array, near: number): number {
  const step = 48;
  const energy = (i: number) => { let e = 0; for (let j = Math.max(0, i); j < Math.min(x.length, i + 240); j++) e += x[j]! ** 2; return e; };
  let [best, at] = [0, near];
  for (let i = near - 40 * step; i <= near + 40 * step; i += step) {
    const rise = (energy(i) - energy(i - 240)) * (1 - Math.abs(i - near) / (90 * step));
    if (rise > best) [best, at] = [rise, i];
  }
  return Math.max(0, at);
}
