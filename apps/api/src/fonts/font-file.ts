import { inflateSync } from 'node:zlib';
import * as hb from 'harfbuzzjs';
import { decompress } from 'wawoff2';
import type { FontInfo } from '@editor/schema';

const CYRILLIC = [...'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя'].map((c) => c.codePointAt(0)!);
const KYRGYZ = [...'ҢңӨөҮү'].map((c) => c.codePointAt(0)!);

export class BadFont extends Error {}

/** TTF, OTF, WOFF и WOFF2 (TX-05). Дальше везде живёт обычный TTF или OTF: его читает HarfBuzz. */
export async function readFont(file: Buffer): Promise<{ bytes: Buffer; info: Omit<FontInfo, 'id' | 'size'> }> {
  let bytes: Buffer<ArrayBufferLike>;
  try {
    const kind = file.toString('latin1', 0, 4);
    bytes = kind === 'wOF2' ? Buffer.from(await decompress(file)) : kind === 'wOFF' ? unpackWoff(file) : file;
  } catch (e) {
    throw new BadFont(`не распаковать: ${String(e)}`);
  }
  if (!['\x00\x01\x00\x00', 'OTTO', 'true'].includes(bytes.toString('latin1', 0, 4))) throw new BadFont('не шрифт');
  const face = new hb.Face(new hb.Blob(new Uint8Array(bytes).buffer as ArrayBuffer));
  const has = new Set(face.collectUnicodes());
  if (!has.size || !face.referenceTable('head')) throw new BadFont('в шрифте нет знаков');
  // Буквы должны рисоваться: у растровых и повреждённых шрифтов контуров нет.
  const font = new hb.Font(face);
  const sample = [...has].filter((c) => c > 0x40).slice(0, 200).some((c) => (font.glyphToPath(font.nominalGlyph(c) ?? 0) ?? '').length > 10);
  if (!sample) throw new BadFont('в шрифте нет контуров');
  const name = (ids: number[]) => { for (const i of ids) { const v = face.getName(i, 'en')?.trim(); if (v) return v.slice(0, 200); } return ''; };
  const axes = Object.fromEntries(Object.entries(face.getAxisInfos()).map(([tag, a]) => [tag, [a.min, a.default, a.max] as [number, number, number]]));
  return { bytes, info: { name: name([16, 1]) || 'Шрифт', style: name([17, 2]), cyrillic: CYRILLIC.every((c) => has.has(c)), kyrgyz: KYRGYZ.every((c) => has.has(c)), axes } };
}

/** WOFF 1: те же таблицы, каждая сжата отдельно. */
function unpackWoff(f: Buffer): Buffer {
  const count = f.readUInt16BE(12);
  const tables = Array.from({ length: count }, (_, i) => {
    const at = 44 + i * 20;
    const [offset, packed, size] = [f.readUInt32BE(at + 4), f.readUInt32BE(at + 8), f.readUInt32BE(at + 12)];
    if (size > 40 * 1024 * 1024) throw new Error('слишком большая таблица');
    const raw = f.subarray(offset, offset + packed);
    return { tag: f.subarray(at, at + 4), sum: f.readUInt32BE(at + 16), data: packed < size ? inflateSync(raw, { maxOutputLength: size }) as Buffer<ArrayBufferLike> : raw };
  });
  const head = Buffer.alloc(12 + count * 16);
  f.copy(head, 0, 4, 8);
  const power = 2 ** Math.floor(Math.log2(count));
  head.writeUInt16BE(count, 4);
  head.writeUInt16BE(power * 16, 6);
  head.writeUInt16BE(Math.log2(power), 8);
  head.writeUInt16BE((count - power) * 16, 10);
  let at = head.length;
  const parts: Buffer<ArrayBufferLike>[] = [head];
  tables.forEach((t, i) => {
    t.tag.copy(head, 12 + i * 16);
    head.writeUInt32BE(t.sum, 16 + i * 16);
    head.writeUInt32BE(at, 20 + i * 16);
    head.writeUInt32BE(t.data.length, 24 + i * 16);
    const pad = Buffer.alloc((4 - (t.data.length % 4)) % 4);
    parts.push(t.data, pad);
    at += t.data.length + pad.length;
  });
  return Buffer.concat(parts);
}
