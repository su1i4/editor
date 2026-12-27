/**
 * Подбор баланса и экспозиции по пикселям кадра (CC-11). Возвращает значения обычных ползунков.
 * Баланс по серому миру, экспозиция по середине яркости, чёрные и белые по краям гистограммы.
 */
export function autoColor(rgba) {
  const lin = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  const enc = (x) => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
  const sum = [0, 0, 0];
  const luma = [];
  for (let i = 0; i < rgba.length; i += 4) {
    const c = [lin(rgba[i]), lin(rgba[i + 1]), lin(rgba[i + 2])];
    const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    luma.push(y);
    // Пересвет и черноту не считаем: оттенок света по ним не узнать.
    if (y > 0.01 && y < 0.85) for (let k = 0; k < 3; k++) sum[k] += c[k];
  }
  luma.sort((a, b) => a - b);
  const at = (p) => luma[Math.min(luma.length - 1, Math.floor(p * luma.length))] ?? 0;
  const clamp = (v, m) => Math.round(Math.min(m, Math.max(-m, v)));
  const out = { temperature: 0, tint: 0, exposure: 0, whites: 0, blacks: 0 };
  if (at(0.99) < 0.002) return out;
  const [r, g, b] = sum;
  if (g > 0) {
    // В шейдере температура делит красный и синий как (1 + 0.35t) / (1 − 0.35t). Правим на три четверти: кадр бывает цветным по замыслу.
    const ratio = Math.min(4, Math.max(0.25, b / Math.max(r, 1e-6)));
    out.temperature = clamp((((ratio - 1) / (ratio + 1)) / 0.35) * 75, 60);
    const green = g / Math.max((r + b) / 2, 1e-6);
    out.tint = clamp(((green - 1) / (0.2 * green + 0.12)) * 40, 40);
  }
  out.exposure = Math.round(Math.min(1.5, Math.max(-1.5, Math.log2(0.18 / Math.max(at(0.5), 0.004)) * 0.6)) * 20) / 20;
  const gain = 2 ** out.exposure;
  out.whites = clamp((0.97 - Math.min(1.2, enc(at(0.995) * gain))) * 250, 60);
  out.blacks = clamp((0.02 - enc(at(0.005) * gain)) * 300, 60);
  return out;
}
