/** Лица (MK-08): разбор ответа модели и сборка находок в людей. Здесь только числа, без браузера. */
export type Box = { x: number; y: number; w: number; h: number };
export type Face = Box & { score: number };

/** Сторона картинки, которую ждёт модель. */
export const FACE_SIZE = 640;
type Out = Record<string, Float32Array>;

/** Ответ YuNet в рамки. Координаты в точках квадрата 640×640. */
export function decodeFaces(out: Out, least: number): Face[] {
  const all: Face[] = [];
  for (const s of [8, 16, 32]) {
    const n = FACE_SIZE / s;
    const [cls, obj, box] = [out[`cls_${s}`]!, out[`obj_${s}`]!, out[`bbox_${s}`]!];
    for (let i = 0; i < n * n; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i]!)) * Math.min(1, Math.max(0, obj[i]!)));
      if (score < least) continue;
      const [w, h] = [Math.exp(box[i * 4 + 2]!) * s, Math.exp(box[i * 4 + 3]!) * s];
      all.push({ x: ((i % n) + box[i * 4]!) * s - w / 2, y: (Math.floor(i / n) + box[i * 4 + 1]!) * s - h / 2, w, h, score });
    }
  }
  all.sort((a, b) => b.score - a.score);
  const kept: Face[] = [];
  for (const f of all) if (!kept.some((k) => overlap(k, f) > 0.3)) kept.push(f);
  return kept;
}
export function overlap(a: Box, b: Box): number {
  const [w, h] = [Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)];
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

export type Person = { /** Номер кадра и рамка, подряд без дыр. */ from: number; boxes: Box[]; score: number; /** Кадр, где лицо видно лучше всего. */ best: number };

/** Собирает находки по кадрам в людей. gap: сколько кадров лицо может пропадать и остаться тем же. */
export class FaceLinker {
  private live: { seen: { i: number; f: Face }[] }[] = [];
  private done: { seen: { i: number; f: Face }[] }[] = [];
  constructor(private readonly gap: number, private readonly sure = 0.6) {}

  add(i: number, faces: readonly Face[]): void {
    const free = new Set(faces);
    const pairs = this.live.flatMap((p) => {
      const last = p.seen.at(-1)!;
      const old = p.seen.at(-6) ?? p.seen[0]!;
      const k = last.i > old.i ? Math.min(12, i - last.i) / (last.i - old.i) : 0;
      const guess = { ...last.f, x: last.f.x + (last.f.x - old.f.x) * k, y: last.f.y + (last.f.y - old.f.y) * k };
      return faces.map((f) => {
        const near = 1 - Math.hypot(guess.x + guess.w / 2 - f.x - f.w / 2, guess.y + guess.h / 2 - f.y - f.h / 2) / Math.max(guess.w, f.w);
        const size = Math.min(guess.w, f.w) / Math.max(guess.w, f.w);
        return { p, f, k: size < 0.5 ? 0 : Math.max(overlap(guess, f), near * 0.6) };
      });
    }).filter((q) => q.k > 0.15).sort((a, b) => b.k - a.k);
    const busy = new Set<object>();
    for (const { p, f } of pairs) {
      if (busy.has(p) || !free.has(f)) continue;
      busy.add(p);
      free.delete(f);
      p.seen.push({ i, f });
    }
    // Новый человек начинается только с уверенной находки, а дальше хватает и слабой.
    for (const f of free) if (f.score >= this.sure) this.live.push({ seen: [{ i, f }] });
    this.live = this.live.filter((p) => { if (i - p.seen.at(-1)!.i <= this.gap) return true; this.done.push(p); return false; });
  }

  /** count: сколько всего кадров. Лицо размываем чуть раньше, чем нашли, и чуть дольше. */
  finish(count: number, margin: number): Person[] {
    return [...this.done, ...this.live].filter((p) => p.seen.length > 2 || p.seen.some((s) => s.f.score > 0.8)).map((p) => {
      const [first, last] = [p.seen[0]!.i, p.seen.at(-1)!.i];
      const [from, to] = [Math.max(0, first - margin), Math.min(count - 1, last + margin)];
      const raw: Box[] = [];
      let k = 0;
      for (let i = from; i <= to; i++) {
        while (k + 1 < p.seen.length && p.seen[k + 1]!.i <= i) k++;
        const [a, b] = [p.seen[k]!, p.seen[k + 1]];
        const t = b && i > a.i ? (i - a.i) / (b.i - a.i) : 0;
        raw.push({ x: mix(a.f.x, b?.f.x, t), y: mix(a.f.y, b?.f.y, t), w: mix(a.f.w, b?.f.w, t), h: mix(a.f.h, b?.f.h, t) });
      }
      const best = p.seen.reduce((a, b) => (b.f.score * b.f.w > a.f.score * a.f.w ? b : a));
      return { from, boxes: steady(raw), score: best.f.score, best: best.i };
    }).sort((a, b) => a.from - b.from || a.boxes[0]!.x - b.boxes[0]!.x);
  }
}
const mix = (a: number, b: number | undefined, t: number) => (b === undefined ? a : a + (b - a) * t);
/** Рамка модели дрожит на пару точек: сглаживаем по соседним кадрам. */
function steady(all: Box[]): Box[] {
  const pick = (k: keyof Box) => {
    const v = all.map((b) => b[k]);
    return v.map((_, i) => { let [s, w] = [0, 0]; for (let d = -2; d <= 2; d++) { const x = v[i + d]; if (x === undefined) continue; const g = [6, 4, 1][Math.abs(d)]!; s += x * g; w += g; } return s / w; });
  };
  const [x, y, w, h] = [pick('x'), pick('y'), pick('w'), pick('h')];
  return all.map((_, i) => ({ x: x[i]!, y: y[i]!, w: w[i]!, h: h[i]! }));
}
