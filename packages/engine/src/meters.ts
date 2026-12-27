import { LoudnessMeter } from './loudness';

export type Levels = { /** Пики всех каналов: два или шесть. */ all: number[]; left: number; right: number; momentary: number | null; short: number | null; integrated: number | null; truePeak: number };
const SIZE = 32_768;
const SILENT: Levels = { all: [0, 0], left: 0, right: 0, momentary: null, short: null, integrated: null, truePeak: 0 };

/** Измерители того, что слышно (AU-08). Снимает звук с выхода микшера, самому звуку не мешает. */
export class Meters {
  private nodes: { ctx: BaseAudioContext; split: ChannelSplitterNode; taps: AnalyserNode[]; from: AudioNode } | null = null;
  private meter = new LoudnessMeter();
  private seen = 0;
  private readonly data = Array.from({ length: 6 }, () => new Float32Array(SIZE));
  private last: Levels = SILENT;

  attach(ctx: BaseAudioContext, from: AudioNode, channels = 2): void {
    this.detach();
    const split = ctx.createChannelSplitter(channels);
    const taps = Array.from({ length: channels }, (_, c) => { const a = new AnalyserNode(ctx, { fftSize: SIZE }); split.connect(a, c); return a; });
    from.connect(split);
    this.nodes = { ctx, split, taps, from };
    this.seen = ctx.currentTime;
  }
  detach(): void {
    if (!this.nodes) return;
    this.read();
    this.nodes.split.disconnect();
    this.nodes = null;
  }
  /** Интегральную громкость и пик считаем заново. */
  reset(): void {
    this.meter = new LoudnessMeter();
    this.last = SILENT;
  }
  /** Звать часто, хотя бы раз в полсекунды: анализатор помнит 0,68 с. */
  read(): Levels {
    const n = this.nodes;
    if (!n) return (this.last = { ...this.last, all: this.last.all.map(() => 0), left: 0, right: 0, momentary: null, short: null });
    const fresh = Math.min(SIZE, Math.round((n.ctx.currentTime - this.seen) * n.ctx.sampleRate));
    if (fresh < 700) return this.last;
    this.seen = n.ctx.currentTime;
    const cut = n.taps.map((t, c) => { t.getFloatTimeDomainData(this.data[c]!); return this.data[c]!.subarray(SIZE - fresh); });
    this.meter.push(cut);
    const top = (x: Float32Array) => { let m = 0; for (const v of x) m = Math.max(m, Math.abs(v)); return m; };
    const all = cut.map(top);
    this.last = { all, left: all[0]!, right: all[1]!, momentary: this.meter.momentary, short: this.meter.short, integrated: this.meter.integrated, truePeak: this.meter.truePeak };
    return this.last;
  }
}
