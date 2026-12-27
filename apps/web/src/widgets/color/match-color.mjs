/**
 * Согласование кадров (CC-18): какими колёсами приблизить один кадр к другому.
 * Для каждого канала подбираем lift, gamma и gain по семи точкам гистограммы, кожу учитываем отдельно и с большим весом.
 * Формулы те же, что в шейдере wheels. Результат это обычные ручки, их можно докрутить.
 */
const POINTS = [0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98];
const curve = (x, [s, m, h]) => Math.max(0, (x + 0.3 * s * (1 - x)) * (1 + 0.6 * h)) ** (2 ** -m);

/** Кожа узнаётся по цветности: этот участок Cb, Cr один у людей с разным тоном. */
const isSkin = (r, g, b) => {
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return r > 40 && cb > 80 && cb < 124 && cr > 136 && cr < 172 && r > b;
};
const median = (l) => l.sort((a, b) => a - b)[l.length >> 1] ?? 0;

export function measure(rgba) {
  const n = rgba.length / 4;
  const bins = [0, 1, 2].map(() => new Uint32Array(256));
  const skin = [[], [], []];
  let chroma = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
    bins[0][r]++; bins[1][g]++; bins[2][b]++;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    chroma += Math.hypot(r - y, g - y, b - y);
    if (isSkin(r, g, b)) { skin[0].push(r); skin[1].push(g); skin[2].push(b); }
  }
  const at = (h, p) => { let sum = 0; for (let v = 0; v < 256; v++) { sum += h[v]; if (sum >= p * n) return v / 255; } return 1; };
  return { points: bins.map((h) => POINTS.map((p) => at(h, p))), chroma: chroma / n / 255, skin: skin[0].length > 0.02 * n ? skin.map((l) => median(l) / 255) : null };
}

/** Три ручки канала методом Гаусса — Ньютона. Слабая тяга к нулю держит их на месте там, где данных нет. */
function fit(pairs) {
  let p = [0, 0, 0];
  const residual = (q) => [...pairs.map(([x, y, w]) => w * (curve(x, q) - y)), 0.03 * q[0], 0.03 * q[1], 0.03 * q[2]];
  const cost = (q) => residual(q).reduce((a, v) => a + v * v, 0);
  let damp = 1e-3;
  for (let step = 0; step < 60; step++) {
    const r = residual(p);
    const J = [0, 1, 2].map((k) => { const q = [...p]; q[k] += 1e-4; return residual(q).map((v, i) => (v - r[i]) / 1e-4); });
    const A = [0, 1, 2].map((i) => [0, 1, 2].map((j) => J[i].reduce((a, v, k) => a + v * J[j][k], 0) + (i === j ? damp : 0)));
    const b = [0, 1, 2].map((i) => -J[i].reduce((a, v, k) => a + v * r[k], 0));
    const next = solve(A, b).map((d, i) => Math.min(1, Math.max(-1, p[i] + d)));
    if (cost(next) < cost(p)) { const done = Math.max(...next.map((v, i) => Math.abs(v - p[i]))) < 1e-5; p = next; damp *= 0.4; if (done) break; } else { damp *= 6; if (damp > 1e6) break; }
  }
  return p;
}
function solve(A, b) {
  const m = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 3; c++) {
    const top = [c, c + 1, c + 2].filter((r) => r < 3).reduce((a, r) => (Math.abs(m[r][c]) > Math.abs(m[a][c]) ? r : a), c);
    [m[c], m[top]] = [m[top], m[c]];
    for (let r = 0; r < 3; r++) if (r !== c) { const k = m[r][c] / m[c][c]; for (let j = c; j < 4; j++) m[r][j] -= k * m[c][j]; }
  }
  return m.map((r, i) => r[3] / r[i]);
}
/** Три числа по каналам в положение колеса и общий уровень. */
function wheel([r, g, b]) {
  const level = (r + g + b) / 3;
  const x = r - level;
  const y = (g - b) / Math.sqrt(3);
  const far = Math.max(1, Math.hypot(x, y));
  return { point: { x: 0.5 + x / far / 2, y: 0.5 - y / far / 2 }, level: Math.round(level * 1000) / 10 };
}

export function matchColor(from, to) {
  const a = measure(from);
  const b = measure(to);
  const three = [0, 1, 2].map((c) => fit([
    ...a.points[c].map((x, i) => [x, b.points[c][i], 1]),
    ...(a.skin && b.skin ? [[a.skin[c], b.skin[c], 2.5]] : []),
  ]));
  // Насыщенность меряем уже после колёс: они её тоже меняют.
  let chroma = 0;
  const table = three.map((p) => Float32Array.from({ length: 256 }, (_, v) => Math.min(1, curve(v / 255, p))));
  for (let i = 0; i < from.length; i += 4) {
    const [r, g, bl] = [table[0][from[i]], table[1][from[i + 1]], table[2][from[i + 2]]];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    chroma += Math.hypot(r - y, g - y, bl - y);
  }
  chroma /= from.length / 4;
  const saturation = chroma > 0.004 ? Math.round(Math.min(60, Math.max(-60, (b.chroma / chroma - 1) * 100))) : 0;
  const [shadows, mids, highlights] = [0, 1, 2].map((k) => wheel(three.map((p) => p[k])));
  return {
    shadows: shadows.point, shadowsLevel: shadows.level, mids: mids.point, midsLevel: mids.level, highlights: highlights.point, highlightsLevel: highlights.level, saturation,
  };
}
