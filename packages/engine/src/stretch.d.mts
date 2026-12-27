export const HOP: number;
type Pair = [Float32Array, Float32Array] | Float32Array[];
export class Stretch {
  constructor(read: (from: number, count: number) => Promise<Pair>, map: (t: number) => number, pitch: boolean);
  render(from: number, count: number): Promise<Float32Array<ArrayBuffer>[]>;
}
export function pitched(read: (from: number, count: number) => Promise<Float32Array[]>, map: (t: number) => number, semitones: number, keep: boolean): Stretch;
