/** Таблица цвета из файла .cube, 1D или 3D (CC-16). Порядок точек 3D: красный меняется быстрее всех. */
export type Lut = { kind: '1d' | '3d'; size: number; min: [number, number, number]; max: [number, number, number]; data: Float32Array<ArrayBuffer> };

export class CubeError extends Error {}

export function parseCube(text: string): Lut {
  let size = 0;
  let kind: Lut['kind'] | null = null;
  let min: Lut['min'] = [0, 0, 0];
  let max: Lut['max'] = [1, 1, 1];
  let data = new Float32Array(0);
  let at = 0;
  const triple = (parts: string[]): [number, number, number] => {
    const v = parts.map(Number);
    if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) throw new CubeError('ожидались три числа');
    return v as [number, number, number];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [head = '', ...rest] = line.split(/\s+/);
    if (head === 'LUT_3D_SIZE' || head === 'LUT_1D_SIZE') {
      if (kind) throw new CubeError('размер указан дважды');
      kind = head === 'LUT_3D_SIZE' ? '3d' : '1d';
      size = Number(rest[0]);
      if (!Number.isInteger(size) || size < 2 || size > (kind === '3d' ? 65 : 65536)) throw new CubeError('размер не поддерживается');
      data = new Float32Array((kind === '3d' ? size ** 3 : size) * 3);
    } else if (head === 'DOMAIN_MIN') min = triple(rest);
    else if (head === 'DOMAIN_MAX') max = triple(rest);
    else if (head === 'LUT_3D_INPUT_RANGE' || head === 'LUT_1D_INPUT_RANGE') {
      const [a, b] = rest.map(Number);
      if (!Number.isFinite(a) || !Number.isFinite(b)) throw new CubeError('неверный диапазон');
      min = [a!, a!, a!];
      max = [b!, b!, b!];
    } else if (/^[-+.\d]/.test(head)) {
      if (!kind) throw new CubeError('нет размера');
      if (at + 3 > data.length) throw new CubeError('лишние строки');
      data.set(triple([head, ...rest]), at);
      at += 3;
    }
  }
  if (!kind || at !== data.length) throw new CubeError('таблица неполная');
  if (min.some((v, i) => v >= max[i]!)) throw new CubeError('неверный диапазон');
  return { kind, size, min, max, data };
}
