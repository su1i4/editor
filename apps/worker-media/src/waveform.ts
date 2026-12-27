import { writeFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { WAVEFORM_LEVELS } from '@editor/schema';

export const WAVE_RATE = 48_000;
const BASE = WAVEFORM_LEVELS[0];

/** Считает мин, макс и RMS по ходу чтения, поэтому длина записи на память почти не влияет. */
export class WaveformBuilder {
  /** Тройки мин, макс, сумма квадратов для самого мелкого уровня. */
  private buckets: number[] = [];
  private min = 32767;
  private max = -32768;
  private sum = 0;
  private filled = 0;
  private tail: number | null = null;

  push(chunk: Buffer): void {
    let at = 0;
    if (this.tail !== null && chunk.length) {
      this.sample(((this.tail | (chunk[0]! << 8)) << 16) >> 16);
      at = 1;
      this.tail = null;
    }
    const end = at + ((chunk.length - at) & ~1);
    for (; at < end; at += 2) this.sample(((chunk[at]! | (chunk[at + 1]! << 8)) << 16) >> 16);
    if (at < chunk.length) this.tail = chunk[at]!;
  }

  private sample(v: number): void {
    if (v < this.min) this.min = v;
    if (v > this.max) this.max = v;
    this.sum += v * v;
    if (++this.filled === BASE) this.flush();
  }

  private flush(): void {
    this.buckets.push(this.min, this.max, this.sum / this.filled);
    this.min = 32767;
    this.max = -32768;
    this.sum = 0;
    this.filled = 0;
  }

  /** null, если звука не оказалось. */
  finish(): Buffer | null {
    if (this.filled) this.flush();
    const n = this.buckets.length / 3;
    if (!n) return null;
    const counts = WAVEFORM_LEVELS.map((l) => Math.ceil(n / (l / BASE)));
    const header = 12 + WAVEFORM_LEVELS.length * 8;
    const out = Buffer.alloc(header + counts.reduce((a, c) => a + c * 6, 0));
    out.write('EWF1', 0, 'latin1');
    out.writeUInt32LE(WAVE_RATE, 4);
    out.writeUInt32LE(WAVEFORM_LEVELS.length, 8);
    let at = header;
    WAVEFORM_LEVELS.forEach((level, i) => {
      out.writeUInt32LE(level, 12 + i * 8);
      out.writeUInt32LE(counts[i]!, 16 + i * 8);
      const group = level / BASE;
      for (let b = 0; b < n; b += group) {
        let min = 32767, max = -32768, sum = 0;
        const end = Math.min(n, b + group);
        for (let k = b; k < end; k++) {
          min = Math.min(min, this.buckets[k * 3]!);
          max = Math.max(max, this.buckets[k * 3 + 1]!);
          sum += this.buckets[k * 3 + 2]!;
        }
        out.writeInt16LE(min, at);
        out.writeInt16LE(max, at + 2);
        out.writeInt16LE(Math.min(32767, Math.round(Math.sqrt(sum / (end - b)))), at + 4);
        at += 6;
      }
    });
    return out;
  }
}

export async function buildWaveform(stdout: Readable, path: string): Promise<boolean> {
  const b = new WaveformBuilder();
  for await (const chunk of stdout) b.push(chunk as Buffer);
  const data = b.finish();
  if (data) await writeFile(path, data);
  return data !== null;
}
