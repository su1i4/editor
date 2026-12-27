import { LoudnessMeter } from './loudness';

export type Levels = { left: number; right: number; momentary: number | null; short: number | null; integrated: number | null; truePeak: number };
const SIZE = 32_768;
const SILENT: Levels = { left: 0, right: 0, momentary: null, short: null, integrated: null, truePeak: 0 };

/** Измерители того, что слышно (AU-08). Снимает звук с выхода микшера, самому звуку не мешает. */
export class Meters {
  private nodes: { ctx: BaseAudioContext; split: ChannelSplitterNode; taps: AnalyserNode[]; from: AudioNode } | null = null;
  private meter = new LoudnessMeter();
  private seen = 0;
  private readonly data = [new Float32Array(SIZE), new Float32Array(SIZE)];
  private last: Levels = SILENT;

  attach(ctx: BaseAudioContext, from: AudioNode): void {
    this.detach();
    const split = ctx.createChannelSplitter(2);
    const taps = [0, 1].map((c) => { const a = new AnalyserNode(ctx, { fftSize: SIZE }); split.connect(a, c); return a; });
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
    if (!n) return (this.last = { ...this.last, left: 0, right: 0, momentary: null, short: null });
    const fresh = Math.min(SIZE, Math.round((n.ctx.currentTime - this.seen) * n.ctx.sampleRate));
    if (fresh < 700) return this.last;
    this.seen = n.ctx.currentTime;
    const cut = n.taps.map((t, c) => { t.getFloatTimeDomainData(this.data[c]!); return this.data[c]!.subarray(SIZE - fresh); });
    this.meter.push(cut);
    const top = (x: Float32Array) => { let m = 0; for (const v of x) m = Math.max(m, Math.abs(v)); return m; };
    this.last = { left: top(cut[0]!), right: top(cut[1]!), momentary: this.meter.momentary, short: this.meter.short, integrated: this.meter.integrated, truePeak: this.meter.truePeak };
    return this.last;
  }
}
