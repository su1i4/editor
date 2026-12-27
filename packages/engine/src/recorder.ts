/** Запись с микрофона (AU-07). Каждый сэмпл знает своё место на часах звуковой карты, поэтому дубль ложится точно под картинку. */
const CODE = `
class Tape extends AudioWorkletProcessor {
  constructor() { super(); this.parts = []; this.count = 0; this.first = 0; this.on = true; this.port.onmessage = () => { this.flush(); this.on = false; this.port.postMessage({ end: true }); }; }
  flush() { if (this.count) this.port.postMessage({ first: this.first, parts: this.parts }); this.parts = []; this.count = 0; }
  process([input]) {
    if (!this.on) return false;
    if (!this.count) this.first = currentFrame;
    const n = input.length || 1;
    this.parts.push(Array.from({ length: n }, (_, c) => input[c] ? input[c].slice() : new Float32Array(128)));
    this.count += 128;
    if (this.count >= 4096) this.flush();
    return true;
  }
}
registerProcessor('tape', Tape);`;

export type Take = { channels: Float32Array<ArrayBuffer>[]; rate: number; /** Время часов звуковой карты у первого сэмпла. */ startedAt: number };
const loaded = new WeakSet<BaseAudioContext>();

export class Recorder {
  private readonly blocks: { first: number; parts: Float32Array[][] }[] = [];
  private node: AudioWorkletNode | null = null;
  private readonly analyser: AnalyserNode;
  private readonly buffer = new Float32Array(2048);
  private readonly source: MediaStreamAudioSourceNode;
  private constructor(private readonly ctx: AudioContext, private readonly stream: MediaStream) {
    this.source = ctx.createMediaStreamSource(stream);
    this.analyser = new AnalyserNode(ctx, { fftSize: 2048 });
    this.source.connect(this.analyser);
  }

  /** Обработку браузера выключаем: она рассчитана на звонки и портит голос. */
  static async open(ctx: AudioContext, deviceId?: string): Promise<Recorder> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    try {
      if (!loaded.has(ctx)) {
        const url = URL.createObjectURL(new Blob([CODE], { type: 'text/javascript' }));
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        loaded.add(ctx);
      }
      return new Recorder(ctx, stream);
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
  }
  /** Задержка от микрофона до графа, если браузер её знает. */
  get latency(): number {
    return (this.stream.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined)?.latency ?? 0;
  }
  get deviceId(): string | undefined { return this.stream.getAudioTracks()[0]?.getSettings().deviceId; }
  /** Микрофон выдернули. */
  onLost(f: () => void): void { this.stream.getAudioTracks()[0]?.addEventListener('ended', f); }
  /** Уровень сейчас, 0..1. */
  level(): number {
    this.analyser.getFloatTimeDomainData(this.buffer);
    let m = 0;
    for (const v of this.buffer) m = Math.max(m, Math.abs(v));
    return m;
  }
  start(): void {
    this.blocks.length = 0;
    this.node = new AudioWorkletNode(this.ctx, 'tape', { numberOfOutputs: 0 });
    this.node.port.onmessage = ({ data }) => { if (data.parts) this.blocks.push(data); };
    this.source.connect(this.node);
  }
  async stop(): Promise<Take> {
    const { node } = this;
    this.node = null;
    if (node) {
      await new Promise<void>((done) => {
        node.port.onmessage = ({ data }) => { if (data.parts) this.blocks.push(data); if (data.end) done(); };
        node.port.postMessage('stop');
        setTimeout(done, 1000);
      });
      this.source.disconnect(node);
    }
    const first = this.blocks[0]?.first ?? 0;
    // Номер куска в Chrome иногда отстаёт на один, поэтому верим порядку. Большая дыра настоящая: там тишина.
    let length = 0;
    const places = this.blocks.map((b) => { const real = b.first - first; const at = real - length > 512 ? real : length; length = at + b.parts.length * 128; return at; });
    const width = Math.min(2, Math.max(1, ...this.blocks.flatMap((b) => b.parts.map((p) => p.length))));
    const channels = Array.from({ length: width }, () => new Float32Array(length));
    this.blocks.forEach((b, n) => b.parts.forEach((p, i) => channels.forEach((c, k) => c.set(p[k] ?? p[0]!, places[n]! + i * 128))));
    return { channels, rate: this.ctx.sampleRate, startedAt: first / this.ctx.sampleRate };
  }
  close(): void {
    this.node?.port.postMessage('stop');
    this.source.disconnect();
    this.stream.getTracks().forEach((t) => t.stop());
  }
}

/** WAV с 32-битными дробными сэмплами: перегруз при записи можно убавить потом без потерь. */
export function wavOf(channels: readonly Float32Array[], rate: number): Blob {
  const [n, length] = [channels.length, channels[0]?.length ?? 0];
  const bytes = length * n * 4;
  const v = new DataView(new ArrayBuffer(58 + bytes));
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 50 + bytes, true); text(8, 'WAVEfmt '); v.setUint32(16, 18, true); v.setUint16(20, 3, true); v.setUint16(22, n, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * n * 4, true); v.setUint16(32, n * 4, true); v.setUint16(34, 32, true); v.setUint16(36, 0, true);
  text(38, 'fact'); v.setUint32(42, 4, true); v.setUint32(46, length, true); text(50, 'data'); v.setUint32(54, bytes, true);
  for (let i = 0; i < length; i++) for (let c = 0; c < n; c++) v.setFloat32(58 + (i * n + c) * 4, channels[c]![i]!, true);
  return new Blob([v.buffer as ArrayBuffer], { type: 'audio/wav' });
}
