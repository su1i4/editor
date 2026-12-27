import { SteadyLatency } from './latency';
import { crossfade, fadeAt, type FadeShape, TICKS_PER_SECOND, ticksToSeconds, type Tick } from '@editor/schema';
import { AudioBufferSink, type Input, type WrappedAudioBuffer } from 'mediabunny';
import { Chain, type Pull } from './dsp/chain.ts';
import { MixEngine, type StripLevel, type StripParam } from './dsp/mix.ts';
import { level, type Impulses } from './dsp/units.ts';
import { audioOf, impulsesOf, offsetOf, shownFrom, shownTo, sourceOfSpan, type AudioClip, type Scene } from './scene';
import { inputFrom, type MediaLocation, originOf } from './source';
import { Meters } from './meters';
import { pitched } from './stretch.mjs';

const SAMPLE_RATE = 48_000;
const LOOKAHEAD_SECONDS = 1.5;
const FILL_MS = 200;
/** Запас звуковой карты. Самый короткий ('interactive', около 8 мс) рвётся от любой заминки компьютера, а картинка эту задержку всё равно учитывает. */
const BUFFER_SECONDS = 0.02;
/** Столько сэмплов исходника читаем за раз и столько готового звука отдаём. */
const BLOCK = SAMPLE_RATE;
const PIECE = SAMPLE_RATE / 2;
const TICKS_PER_SAMPLE = TICKS_PER_SECOND / SAMPLE_RATE;
/** Микшер отдаёт звук кусками по четверти секунды и держит впереди чуть больше полусекунды. */
const STREAM = SAMPLE_RATE / 4;
const STREAM_AHEAD = 0.55;
const SWAP = 0.015;
type Queued = { from: number; count: number; node: AudioBufferSourceNode; gain: GainNode; end: number };

/** origin: метка начала файла, её вычитаем, как и у картинки. */
type Sound = { input: Input; sink: AudioBufferSink; origin: number; blocks: Map<number, Promise<AudioBuffer>>; /** Каналов в файле. */ channels: number };
type Opened = { at: MediaLocation; source: Promise<Sound | null> };
type Iterator = AsyncGenerator<WrappedAudioBuffer, void, unknown>;
/** Клип, который сейчас звучит или вот-вот начнётся. */
type Voice = { clip: AudioClip; gain: GainNode; fade: GainNode; cross: GainNode; nodes: Set<AudioBufferSourceNode>; stopped: boolean; iterator: Iterator | null; origin: number; /** Какой секунде кусков соответствует начало клипа и с какой скоростью они идут. */ zero: number; speed: number };
/** Как тики секвенции ложатся на часы звука. */
type Timing = { at: number; tick: Tick; rate: number };

const endOf = (c: AudioClip) => c.start + c.duration;
/** Громкость и затухания меняются на ходу, остальное требует начать клип заново. */
const spanKey = ({ gain: _gain, cross, ...c }: AudioClip) => JSON.stringify([c, cross?.in, cross?.out]);
const sameSpan = (a: AudioClip, b: AudioClip) => a === b || spanKey(a) === spanKey(b);
/** Такой звук нельзя просто проиграть быстрее: у него своя высота, своя кривая или обратный ход. */
const isBent = (c: AudioClip) => !!c.curve || !!c.reverse || !!c.pitch || ((c.speed ?? 1) !== 1 && c.keepPitch !== false);
/** Такой клип считаем сами, сэмпл за сэмплом. */
const isWorked = (c: AudioClip) => isBent(c) || !!c.work;

/** Склеивает соседние куски декодера. Разрыв длиннее сэмпла начинает новый кусок. */
function join(chunks: WrappedAudioBuffer[]): WrappedAudioBuffer[] {
  const groups: WrappedAudioBuffer[][] = [];
  for (const c of chunks) {
    const last = groups.at(-1)?.at(-1);
    const solid = last && last.buffer.sampleRate === c.buffer.sampleRate && last.buffer.numberOfChannels === c.buffer.numberOfChannels &&
      Math.abs(last.timestamp + last.duration - c.timestamp) < 1.5 / c.buffer.sampleRate;
    if (solid) groups.at(-1)!.push(c);
    else groups.push([c]);
  }
  return groups.map((g) => {
    const [first] = g;
    if (g.length === 1) return first;
    const { sampleRate, numberOfChannels } = first.buffer;
    const buffer = new AudioBuffer({ sampleRate, numberOfChannels, length: g.reduce((n, c) => n + c.buffer.length, 0) });
    let at = 0;
    for (const c of g) {
      for (let k = 0; k < numberOfChannels; k++) buffer.copyToChannel(c.buffer.getChannelData(k), k, at);
      at += c.buffer.length;
    }
    return { buffer, timestamp: first.timestamp, duration: buffer.duration };
  });
}

/** Микс звука. Одна и та же раскладка идёт в колонки и в экспорт. */
export class AudioMixer {
  private ctx: AudioContext | null = null;
  private opened = new Map<string, Opened>();
  private voices = new Map<string, Voice>();
  private clips: AudioClip[] = [];
  private timing: Timing = { at: 0, tick: 0, rate: 1 };
  private timer: ReturnType<typeof setInterval> | undefined;
  private master: GainNode | null = null;
  private run = 0;
  /** Клипы, которые продолжаются в следующем участке экспорта: эффекты не начинают с нуля. */
  private carry = new Map<string, { clip: AudioClip; at: number; work: Pull }>();
  private readonly rooms = new Map<string, readonly [Float32Array, Float32Array]>();
  /** Клип, который слушает анализатор эквалайзера. */
  private ear: { id: string; node: AnalyserNode } | null = null;
  readonly meters = new Meters();

  /** null: у файла нет звука, который можно прочитать. */
  setSources(files: Record<string, MediaLocation | null>): void {
    for (const [id, o] of this.opened) {
      const next = files[id];
      if (next === o.at || (typeof next === 'string' && typeof o.at === 'string')) continue;
      this.opened.delete(id);
      o.source.then((s) => s?.input.dispose()).catch(() => {});
    }
    this.files = files;
  }
  private files: Record<string, MediaLocation | null> = {};

  private open(id: string): Promise<Sound | null> {
    const at = this.files[id];
    if (!at) return Promise.resolve(null);
    let o = this.opened.get(id);
    if (!o) {
      const source = (async () => {
        const input = inputFrom(at);
        const track = await input.getPrimaryAudioTrack();
        if (track && (await track.canDecode())) return { input, sink: new AudioBufferSink(track), origin: await originOf(input), blocks: new Map(), channels: await track.getNumberOfChannels() };
        input.dispose();
        return null;
      })();
      o = { at, source };
      this.opened.set(id, o);
      source.catch(() => this.opened.delete(id));
    }
    return o.source;
  }

  /** Вызывать из обработчика клика, иначе браузер не разрешит звук. */
  async unlock(): Promise<void> {
    this.ctx ??= new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: BUFFER_SECONDS });
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  /** Декодирует начало заранее, чтобы старт не ждал. */
  /**
   * Первый звук включает в Chrome значок динамика на вкладке. На холодном кеше шейдеров это останавливает видеокарту
   * на 150 мс, и ролик начинается с рывка. Поэтому значок включаем заранее: 30 Гц на −57 дБ, такой звук не слышен.
   */
  async wake(): Promise<void> {
    await this.unlock();
    const ctx = this.ctx!;
    const [tone, gain] = [ctx.createOscillator(), ctx.createGain()];
    tone.frequency.value = 30;
    const at = ctx.currentTime + 0.02;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.002, at + 0.05);
    gain.gain.setValueAtTime(0.002, at + 0.3);
    gain.gain.linearRampToValueAtTime(0, at + 0.35);
    tone.connect(gain).connect(ctx.destination);
    tone.start(at);
    tone.stop(at + 0.36);
    tone.onended = () => gain.disconnect();
  }

  async prepare(scene: Scene, tick: Tick, rate = 1): Promise<(at: number) => void> {
    this.stop();
    const ctx = this.ctx!;
    const run = this.run;
    this.master = ctx.createGain();
    // Шесть колонок бывает не у всех: лишнее браузер сам сведёт в стерео.
    ctx.destination.channelCount = Math.min(scene.mix?.wide ? 6 : 2, ctx.destination.maxChannelCount);
    this.master.connect(ctx.destination);
    this.meters.attach(ctx, this.master, scene.mix?.wide ? 6 : 2);
    if (scene.mix && rate > 0 && rate <= 2) return this.stream(ctx, scene, tick, rate, run);
    // Назад и быстрее 2x звука нет, но часы всё равно идут от звуковой карты.
    this.clips = rate > 0 && rate <= 2 ? audioOf(scene) : [];
    const heads = this.clips.filter((c) => shownFrom(c) <= tick && shownTo(c) > tick).map((c) => ({ voice: this.addVoice(ctx, this.master!, c), clip: c }));
    const first = await Promise.race([
      Promise.all(heads.map(({ voice, clip }) => this.begin(voice, clip, tick).catch(() => null))),
      new Promise<null>((r) => setTimeout(() => r(null), 1000)),
    ]);

    return (at) => {
      if (run !== this.run) return;
      this.timing = { at, tick, rate };
      if (first) heads.forEach(({ voice }, i) => void this.feed(ctx, voice, first[i], run));
      else for (const { clip } of heads) this.drop(clip.id);
      this.fill();
      this.timer = setInterval(() => this.fill(), FILL_MS);
    };
  }

  // ---------- живой микшер ----------

  /** Готовые куски микса, которые уже стоят в очереди звуковой карты. */
  private live: { engine: MixEngine; scene: Scene; next: number; queue: Set<Queued>; wide: boolean } | null = null;
  private readonly holds = new Map<string, number>();

  private async stream(ctx: AudioContext, scene: Scene, tick: Tick, rate: number, run: number): Promise<(at: number) => void> {
    const from = Math.floor(tick / TICKS_PER_SAMPLE);
    const engine = await this.engineOf(scene);
    this.holds.forEach((v, k) => engine.held.set(k, v));
    const first = await engine.read(from, STREAM);
    return (at) => {
      if (run !== this.run) return;
      this.timing = { at, tick, rate };
      const live = (this.live = { engine, scene, next: from + STREAM, queue: new Set<Queued>(), wide: scene.mix!.wide });
      this.queue(ctx, live, from, first);
      this.timer = setInterval(() => {}, 1e6);
      void this.pump(ctx, live, run);
    };
  }
  private async pump(ctx: AudioContext, live: NonNullable<AudioMixer['live']>, run: number): Promise<void> {
    while (run === this.run && this.live === live) {
      const ahead = this.timeOf(live.next * TICKS_PER_SAMPLE) - ctx.currentTime;
      if (ahead > STREAM_AHEAD) { await new Promise((r) => setTimeout(r, 40)); continue; }
      // Не успели: догоняем часы, а не тянем опоздание за собой.
      if (ahead < 0.02) live.next = Math.floor((this.timing.tick + (ctx.currentTime + 0.08 - this.timing.at) * this.timing.rate * TICKS_PER_SECOND) / TICKS_PER_SAMPLE);
      const at = live.next;
      const x = await live.engine.read(at, STREAM).catch((e: unknown) => { console.error(e); return null; });
      if (run !== this.run || this.live !== live) return;
      live.next = at + STREAM;
      if (x) this.queue(ctx, live, at, x);
    }
  }
  /** Ставит кусок в очередь. late: взамен того, что уже звучит, с коротким переходом. */
  private queue(ctx: AudioContext, live: NonNullable<AudioMixer['live']>, from: number, x: Float32Array[], late = false): void {
    if (!this.master) return;
    const { rate } = this.timing;
    const at = this.timeOf(from * TICKS_PER_SAMPLE);
    const start = Math.max(at, late ? ctx.currentTime + 0.01 : 0);
    const end = at + x[0]!.length / SAMPLE_RATE / rate;
    if (start >= end) return;
    const node = ctx.createBufferSource();
    const gain = ctx.createGain();
    node.buffer = bufferOf(x);
    node.playbackRate.value = rate;
    node.connect(gain).connect(this.master);
    if (late && start > at) { gain.gain.setValueAtTime(0, start); gain.gain.linearRampToValueAtTime(1, start + SWAP); }
    if (start < ctx.currentTime) node.start(0, (ctx.currentTime - at) * rate);
    else node.start(start, (start - at) * rate);
    const q: Queued = { from, count: x[0]!.length, node, gain, end };
    live.queue.add(q);
    node.onended = () => { live.queue.delete(q); gain.disconnect(); };
  }
  /** Ручку двинули: куски, которые ещё не прозвучали, перемешиваем заново. Эффекты при этом не считаются. */
  private async remix(): Promise<void> {
    const { live, ctx } = this;
    if (!live || !ctx || this.remixing) { this.again = !!this.remixing; return; }
    this.remixing = true;
    const run = this.run;
    try {
      for (const q of [...live.queue].filter((v) => v.end > ctx.currentTime + 0.03).sort((a, b) => a.from - b.from)) {
        const x = await live.engine.read(q.from, q.count);
        if (run !== this.run || this.live !== live || !live.queue.has(q)) return;
        const now = ctx.currentTime + 0.01;
        this.queue(ctx, live, q.from, x, true);
        const begins = this.timeOf(q.from * TICKS_PER_SAMPLE);
        live.queue.delete(q);
        if (begins >= now) { q.node.onended = null; q.node.stop(); q.gain.disconnect(); }
        else { q.gain.gain.setValueAtTime(1, now); q.gain.gain.linearRampToValueAtTime(0, now + SWAP); q.node.stop(now + SWAP); }
      }
    } finally {
      this.remixing = false;
      if (this.again) { this.again = false; void this.remix(); }
    }
  }
  private remixing = false;
  private again = false;

  /** Ручка под пальцем: слышно сразу, в проект попадёт, когда отпустят. null: отпустили. */
  hold(strip: string, param: StripParam, value: number | null): void {
    const key = `${strip}/${param}`;
    for (const m of [this.holds, this.live?.engine.held]) { if (value === null) m?.delete(key); else m?.set(key, value); }
    void this.remix();
  }
  /** Столбик полосы микшера в том месте, которое слышно. */
  stripLevel(strip: string): StripLevel | null {
    return this.live?.engine.levelAt(strip, this.audibleTick / TICKS_PER_SAMPLE) ?? null;
  }
  /** Настоящие сэмплы файла для крупной волны (AU-04). */
  async peek(source: string, from: number, count: number): Promise<Float32Array[] | null> {
    const s = await this.open(source).catch(() => null);
    return s && samples(s, from, count);
  }

  private refresh(scene: Scene): void {
    const { live, ctx } = this;
    if (!live || !ctx) return;
    const same = live.scene.audio!.length === scene.audio!.length && live.wide === scene.mix!.wide && live.scene.audio!.every((c, i) => { const d = scene.audio![i]!; return c === d || (c.track === d.track && c.gain === d.gain && sameSpan(c, d)); });
    if (same && live.engine.update(scene.mix!)) { live.scene = scene; void this.remix(); return; }
    // Поменялись клипы или состав эффектов: новый движок с этого места, старое пока доигрывает.
    clearTimeout(this.rebuild);
    const run = this.run;
    this.rebuild = setTimeout(async () => {
      const engine = await this.engineOf(scene);
      this.holds.forEach((v, k) => engine.held.set(k, v));
      const from = Math.floor((this.timing.tick + (ctx.currentTime + 0.3 - this.timing.at) * this.timing.rate * TICKS_PER_SECOND) / TICKS_PER_SAMPLE);
      const x = await engine.read(from, STREAM).catch(() => null);
      if (!x || run !== this.run || !this.live) return;
      const old = this.live;
      const next = (this.live = { engine, scene, next: from + STREAM, queue: new Set<Queued>(), wide: scene.mix!.wide });
      const swap = Math.max(ctx.currentTime + 0.01, this.timeOf(from * TICKS_PER_SAMPLE));
      for (const q of old.queue) { q.gain.gain.setValueAtTime(1, swap); q.gain.gain.linearRampToValueAtTime(0, swap + SWAP); q.node.stop(swap + SWAP); }
      this.queue(ctx, next, from, x, true);
      void this.pump(ctx, next, run);
    }, 120);
  }
  private rebuild: ReturnType<typeof setTimeout> | undefined;

  /** Часы звука для записи: граф и момент, когда начал звучать тик tick. */
  get clock(): { ctx: AudioContext; at: number; tick: Tick } {
    return { ctx: this.ctx!, at: this.timing.at, tick: this.timing.tick };
  }
  get contextTime(): number {
    return this.ctx!.currentTime;
  }

  private readonly steady = new SteadyLatency();
  /** Задержка от графа до колонок: картинка должна ждать именно слышимый звук. */
  get latency(): number {
    return this.steady.push(this.ctx!.outputLatency, performance.now()) || this.ctx!.baseLatency || 0;
  }

  /**
   * Какое место графа слышно прямо сейчас, в секундах. currentTime прыгает целыми буферами,
   * а метка вывода идёт ровно, поэтому сначала верим ей. Где её нет, считаем через задержку.
   */
  get heard(): number {
    const ctx = this.ctx!;
    const rough = ctx.currentTime - this.latency;
    const { contextTime = 0, performanceTime = 0 } = ctx.getOutputTimestamp?.() ?? {};
    if (!(contextTime > 0 && performanceTime > 0)) return rough;
    const exact = contextTime + (performance.now() - performanceTime) / 1000;
    // Метка застыла или врёт: такое бывает сразу после смены устройства.
    return Math.abs(exact - rough) < 0.15 ? exact : rough;
  }

  /** Тик, который слышно прямо сейчас. */
  get audibleTick(): Tick {
    const { at, tick, rate } = this.timing;
    return tick + (this.heard - at) * rate * TICKS_PER_SECOND;
  }

  /** Правка во время игры: меняются только затронутые клипы. */
  update(scene: Scene): void {
    if (!this.timer) return;
    if (!!scene.mix !== !!this.live) { void this.change(scene); return; }
    if (scene.mix) return this.refresh(scene);
    if (this.timing.rate > 0 && this.timing.rate <= 2) this.clips = audioOf(scene);
    const next = new Map(this.clips.map((c) => [c.id, c]));
    for (const [id, v] of this.voices) {
      const c = next.get(id);
      if (c && !sameSpan(c, v.clip) && sameSpan({ ...c, work: undefined, pitch: undefined }, { ...v.clip, work: undefined, pitch: undefined })) this.rework(id);
      else if (!c || !sameSpan(c, v.clip)) this.drop(id);
      else {
        if (c.gain !== v.clip.gain) v.gain.gain.setTargetAtTime(c.gain, this.contextTime, 0.01);
        v.clip = c;
      }
    }
    this.fill();
  }

  /** Микшер понадобился или стал не нужен на ходу: дальше играет другой способ, часы те же. */
  private async change(scene: Scene): Promise<void> {
    const ctx = this.ctx!;
    const run = this.run;
    if (!(this.timing.rate > 0 && this.timing.rate <= 2)) return;
    if (scene.mix) {
      const engine = await this.engineOf(scene);
      const from = Math.floor((this.timing.tick + (ctx.currentTime + 0.3 - this.timing.at) * this.timing.rate * TICKS_PER_SECOND) / TICKS_PER_SAMPLE);
      const x = await engine.read(from, STREAM);
      if (run !== this.run || this.live) return;
      for (const id of [...this.voices.keys()]) this.drop(id);
      this.clips = [];
      const live = (this.live = { engine, scene, next: from + STREAM, queue: new Set<Queued>(), wide: scene.mix.wide });
      this.queue(ctx, live, from, x, true);
      void this.pump(ctx, live, run);
    } else {
      this.silence();
      clearInterval(this.timer);
      this.clips = audioOf(scene);
      this.fill();
      this.timer = setInterval(() => this.fill(), FILL_MS);
    }
  }
  private silence(): void {
    for (const q of this.live?.queue ?? []) { q.node.onended = null; q.node.stop(); q.gain.disconnect(); }
    this.live = null;
  }

  /** Крутят ручку эффекта: старый звук доигрывает, новый встаёт, когда ручку отпустили на миг. */
  private rework(id: string): void {
    clearTimeout(this.pending.get(id));
    this.pending.set(id, setTimeout(() => {
      this.pending.delete(id);
      if (!this.timer) return;
      this.drop(id);
      this.fill();
    }, 120));
  }
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();

  stop(): void {
    this.run++;
    clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.rebuild);
    this.silence();
    for (const id of [...this.voices.keys()]) this.drop(id);
    this.master?.disconnect();
    this.master = null;
    this.meters.detach();
  }

  dispose(): void {
    this.stop();
    this.made = null;
    this.setSources({});
    void this.ctx?.close();
    this.ctx = null;
  }

  /** Спектр одного клипа для графика эквалайзера. null: сейчас не играет. */
  listen(id: string | null): void {
    if (this.ear?.id === id) return;
    this.ear?.node.disconnect();
    this.ear = null;
    if (!id || !this.ctx) { this.earWants = id; return; }
    this.earWants = id;
    const node = new AnalyserNode(this.ctx, { fftSize: 4096, smoothingTimeConstant: 0.75 });
    this.ear = { id, node };
    this.voices.get(id)?.gain.connect(node);
  }
  private earWants: string | null = null;
  spectrum(into: Float32Array<ArrayBuffer>): boolean {
    if (this.earWants && !this.ear) this.listen(this.earWants);
    if (!this.ear || !this.voices.has(this.ear.id)) return false;
    this.ear.node.getFloatFrequencyData(into);
    return true;
  }

  /** Импульсы комнат из файлов: нужны целиком, не длиннее десяти секунд. */
  private async impulses(clips: readonly AudioClip[]): Promise<Impulses> {
    for (const id of impulsesOf(clips)) {
      if (this.rooms.has(id)) continue;
      const s = await this.open(id).catch(() => null);
      if (!s) continue;
      const length = Math.min(10, await s.input.computeDuration()) * SAMPLE_RATE;
      const x = await samples(s, 0, Math.max(1, Math.floor(length)));
      this.rooms.set(id, level([x[0]!, x[1]!]));
    }
    return this.rooms;
  }

  private async engineOf(scene: Scene): Promise<MixEngine> {
    const mix = scene.mix!;
    const clips = scene.audio ?? [];
    const rooms = await this.impulses([...clips, ...[...mix.tracks, ...mix.buses, mix.master].map((s) => ({ work: { effects: s.effects, pan: { value: 0 } } }) as unknown as AudioClip)]);
    const inputs = new Map(mix.tracks.map((t) => [t.id, () => trackPull(clips.filter((c) => c.track === t.id && c.gain > 0), (id) => this.open(id), (c) => this.impulses(c), mix.wide)] as const));
    return new MixEngine(mix, inputs, rooms);
  }
  private made: { scene: Scene; engine: MixEngine; next: number } | null = null;

  /** Микс участка целиком, быстрее реального времени. Участки подряд продолжают друг друга. */
  async render(scene: Scene, from: Tick, to: Tick): Promise<AudioBuffer | null> {
    if (scene.mix) {
      const at = Math.round(from / TICKS_PER_SAMPLE);
      const count = Math.ceil(ticksToSeconds(to - from) * SAMPLE_RATE);
      if (this.made?.scene !== scene || this.made.next !== at) this.made = { scene, engine: await this.engineOf(scene), next: at };
      const { engine } = this.made;
      const out = Array.from({ length: scene.mix.wide ? 6 : 2 }, () => new Float32Array(count));
      // Кусками по секунде: ленты дорожек не растут вместе с длиной участка.
      for (let a = 0; a < count; a += BLOCK) (await engine.read(at + a, Math.min(BLOCK, count - a))).forEach((x, c) => out[c]!.set(x, a));
      this.made.next = at + count;
      return bufferOf(out);
    }
    const clips = audioOf(scene).filter((c) => c.gain > 0 && shownFrom(c) < to && shownTo(c) > from);
    const ctx = new OfflineAudioContext(2, Math.ceil(ticksToSeconds(to - from) * SAMPLE_RATE), SAMPLE_RATE);
    this.timing = { at: 0, tick: from, rate: 1 };
    let any = false;
    const carry = this.carry;
    this.carry = new Map();
    for (const clip of clips) {
      const voice = this.makeVoice(ctx, ctx.destination, clip);
      this.shape(voice, 0);
      if (isWorked(clip)) {
        const old = carry.get(clip.id);
        const at = Math.floor((Math.max(from, shownFrom(clip)) - clip.start) / TICKS_PER_SAMPLE);
        const last = shownTo(clip) <= to;
        const end = last ? Math.ceil((shownTo(clip) - clip.start) / TICKS_PER_SAMPLE) : Math.floor((to - clip.start) / TICKS_PER_SAMPLE);
        const source = await this.open(sourceOfSpan(clip));
        if (!source || end <= at) continue;
        const work = old && old.at === at && sameSpan(old.clip, clip) ? old.work : worker(source, clip, await this.impulses([clip]));
        any = true;
        for (let a = at; a < end; a += BLOCK) {
          const length = Math.min(BLOCK, end - a);
          this.place(ctx, voice, { buffer: bufferOf(await work(a, length)), timestamp: a / SAMPLE_RATE, duration: length / SAMPLE_RATE });
        }
        if (!last) this.carry.set(clip.id, { clip, at: end, work });
        continue;
      }
      const chunks: WrappedAudioBuffer[] = [];
      let head = await this.begin(voice, clip, from);
      const until = voice.zero + ticksToSeconds(Math.min(to, shownTo(clip)) - clip.start) * voice.speed + 0.1;
      for (; head && !head.done; head = await voice.iterator!.next()) {
        if (head.value.timestamp - voice.origin >= until) break;
        chunks.push(head.value);
      }
      await voice.iterator?.return().catch(() => {});
      // Каждый стык пересчитывает частоту заново, поэтому 44,1 кГц ставим одним куском, а не сотней.
      for (const joined of join(chunks)) {
        any = true;
        this.place(ctx, voice, joined);
      }
    }
    return any ? ctx.startRendering() : null;
  }

  // ---------- голоса ----------

  private makeVoice(ctx: BaseAudioContext, out: AudioNode, clip: AudioClip): Voice {
    const gain = ctx.createGain();
    const fade = ctx.createGain();
    const cross = ctx.createGain();
    gain.gain.value = clip.gain;
    gain.connect(fade).connect(cross).connect(out);
    return { clip, gain, fade, cross, nodes: new Set(), stopped: false, iterator: null, origin: 0, zero: 0, speed: 1 };
  }
  private addVoice(ctx: AudioContext, out: AudioNode, clip: AudioClip): Voice {
    const v = this.makeVoice(ctx, out, clip);
    this.voices.set(clip.id, v);
    if (this.ear?.id === clip.id) v.gain.connect(this.ear.node);
    return v;
  }
  private drop(id: string): void {
    const v = this.voices.get(id);
    if (!v) return;
    this.voices.delete(id);
    v.stopped = true;
    for (const n of v.nodes) {
      n.onended = null;
      n.stop();
      n.disconnect();
    }
    v.gain.disconnect();
    v.fade.disconnect();
    v.cross.disconnect();
    v.iterator?.return().catch(() => {});
  }

  private timeOf(tick: Tick): number {
    const { at, tick: from, rate } = this.timing;
    return at + ticksToSeconds(tick - from) / rate;
  }

  /** Открывает голоса клипов, до которых осталось меньше двух секунд. */
  private fill(): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.timer && !this.voices.size && !this.clips.length) return;
    const now = this.timing.tick + (ctx.currentTime - this.timing.at) * this.timing.rate * TICKS_PER_SECOND;
    const horizon = now + 2 * this.timing.rate * TICKS_PER_SECOND;
    for (const [id, v] of this.voices) if (shownTo(v.clip) < now && !v.nodes.size) this.drop(id);
    for (const c of this.clips) {
      if (shownFrom(c) > horizon || shownTo(c) <= now || this.voices.has(c.id)) continue;
      const voice = this.addVoice(ctx, this.master, c);
      const run = this.run;
      this.begin(voice, c, Math.max(shownFrom(c), now)).then((head) => this.feed(ctx, voice, head, run)).catch(() => {});
    }
  }

  private async begin(voice: Voice, clip: AudioClip, tick: Tick): Promise<IteratorResult<WrappedAudioBuffer, void> | null> {
    const source = await this.open(sourceOfSpan(clip));
    if (!source || voice.stopped) return null;
    const from = Math.max(shownFrom(clip), tick);
    if (isWorked(clip)) {
      const rooms = await this.impulses([clip]);
      if (voice.stopped) return null;
      voice.iterator = pieces(worker(source, clip, rooms), clip, from);
      return voice.iterator.next();
    }
    voice.speed = clip.speed ?? 1;
    voice.zero = ticksToSeconds(clip.sourceIn);
    voice.origin = source.origin;
    const at = (t: Tick) => Math.max(0, voice.zero + ticksToSeconds(t - clip.start) * voice.speed) + source.origin;
    voice.iterator = source.sink.buffers(at(from), at(shownTo(clip)));
    return voice.iterator.next();
  }

  /** Плавные края. now: с какого момента часов можно что-то назначать. */
  private shape(voice: Voice, now: number): void {
    const { clip, fade } = voice;
    const curve = (from: Tick, to: Tick, a: number, b: number, shape?: FadeShape) => {
      if (to <= from) return;
      const [t0, t1] = [this.timeOf(from), this.timeOf(to)];
      if (t1 <= now) return void fade.gain.setValueAtTime(b, now);
      const start = Math.max(t0, now);
      // Начало назначено на долю сэмпла позже первого звука: без этого он проскочит в полную силу.
      if (a === 0 && t0 >= now) fade.gain.value = 0;
      if (shape && shape !== 'linear') {
        const N = 128;
        fade.gain.setValueCurveAtTime(Float32Array.from({ length: N + 1 }, (_, i) => { const x = (start + ((t1 - start) * i) / N - t0) / (t1 - t0); return fadeAt(shape, a ? 1 - x : x); }), start, t1 - start);
        return;
      }
      fade.gain.setValueAtTime(a + ((b - a) * (start - t0)) / (t1 - t0), start);
      fade.gain.linearRampToValueAtTime(b, t1);
    };
    // Под переходом своё затухание не нужно: громкостью там правит переход.
    if (!clip.cross?.in) curve(clip.start, clip.start + clip.fadeIn, 0, 1, clip.fadeInShape);
    if (!clip.cross?.out) curve(endOf(clip) - clip.fadeOut, endOf(clip), 1, 0, clip.fadeOutShape);
    for (const role of ['in', 'out'] as const) {
      const c = clip.cross?.[role];
      if (!c) continue;
      const [t0, t1] = [this.timeOf(c.start), this.timeOf(c.start + c.duration)];
      const { gain } = voice.cross;
      if (t1 <= now) { gain.setValueAtTime(role === 'in' ? 1 : 0, now); continue; }
      const start = Math.max(t0, now);
      if (role === 'in' && t0 >= now) gain.value = 0;
      const N = 64;
      gain.setValueCurveAtTime(Float32Array.from({ length: N + 1 }, (_, i) => crossfade(c.type, (start + ((t1 - start) * i) / N - t0) / (t1 - t0), role === 'in')), start, t1 - start);
    }
  }

  /** Ставит кусок на точный сэмпл. Возвращает момент, когда он кончится. */
  private place(ctx: BaseAudioContext, voice: Voice, chunk: WrappedAudioBuffer): number {
    const { clip } = voice;
    const { rate } = this.timing;
    const { speed, zero } = voice;
    // Кусок кодека может начинаться раньше границы клипа и кончаться позже.
    const time = chunk.timestamp - voice.origin;
    const a = Math.max(time, zero + ticksToSeconds(shownFrom(clip) - clip.start) * speed);
    const b = Math.min(time + chunk.duration, zero + ticksToSeconds(shownTo(clip) - clip.start) * speed);
    const moment = (s: number) => this.timeOf(clip.start + ((s - zero) / speed) * TICKS_PER_SECOND);
    const start = Math.round(moment(a) * ctx.sampleRate) / ctx.sampleRate;
    const end = moment(b);
    // Если декодер опоздал, пропускаем начало куска, а не сдвигаем весь звук.
    const min = ctx === this.ctx ? Math.max(this.timing.at, ctx.currentTime) : this.timing.at;
    const from = Math.max(start, min);
    if (b <= a || from >= end) return end;
    const node = ctx.createBufferSource();
    node.buffer = chunk.buffer;
    node.playbackRate.value = speed * rate;
    node.connect(voice.gain);
    node.start(from, a - time + (from - start) * speed * rate, b - a);
    if (ctx === this.ctx) {
      voice.nodes.add(node);
      node.onended = () => {
        voice.nodes.delete(node);
        node.disconnect();
      };
    }
    return end;
  }

  private async feed(ctx: AudioContext, voice: Voice, head: IteratorResult<WrappedAudioBuffer, void> | null, run: number): Promise<void> {
    if (!head) return;
    if (run !== this.run || voice.stopped) return;
    this.shape(voice, Math.max(ctx.currentTime, this.timing.at));
    for (let item = head; !item.done && run === this.run && !voice.stopped; item = await voice.iterator!.next()) {
      const end = this.place(ctx, voice, item.value);
      while (run === this.run && !voice.stopped && end - ctx.currentTime > LOOKAHEAD_SECONDS) {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
}

// ---------- звук с изменённым ходом времени ----------

/** Секунда исходника номер n, уже в 48 кГц и в двух каналах. Чуть раньше начала декодируем для разгона кодека. */
function block(s: Sound, n: number, wide = 2): Promise<AudioBuffer> {
  const key = wide === 2 ? n : -1 - n;
  let b = s.blocks.get(key);
  if (!b) {
    b = (async () => {
      const ctx = new OfflineAudioContext(wide, BLOCK, SAMPLE_RATE);
      const chunks: WrappedAudioBuffer[] = [];
      for await (const c of s.sink.buffers(Math.max(0, n - 0.15) + s.origin, n + 1.02 + s.origin)) chunks.push(c);
      for (const c of join(chunks)) {
        const node = ctx.createBufferSource();
        node.buffer = c.buffer;
        node.connect(ctx.destination);
        const at = c.timestamp - s.origin - n;
        if (at >= 0) node.start(at);
        else node.start(0, -at);
      }
      return ctx.startRendering();
    })();
    s.blocks.set(key, b);
    b.catch(() => s.blocks.delete(key));
    if (s.blocks.size > 12) s.blocks.delete(s.blocks.keys().next().value!);
  }
  return b;
}
async function samples(s: Sound, from: number, count: number, wide = 2): Promise<Float32Array[]> {
  const out = Array.from({ length: wide }, () => new Float32Array(count));
  for (let n = Math.max(0, Math.floor(from / BLOCK)); n * BLOCK < from + count; n++) {
    const b = await block(s, n, wide);
    const at = n * BLOCK - from;
    for (let c = 0; c < wide; c++) {
      const data = b.getChannelData(c);
      out[c]!.set(data.subarray(Math.max(0, -at), Math.min(BLOCK, count - at)), Math.max(0, at));
    }
  }
  return out;
}

const bufferOf = (x: readonly Float32Array[]): AudioBuffer => {
  const buffer = new AudioBuffer({ numberOfChannels: x.length, length: x[0]!.length, sampleRate: SAMPLE_RATE });
  x.forEach((c, i) => buffer.copyToChannel(c as Float32Array<ArrayBuffer>, i));
  return buffer;
};

/** Готовый звук клипа: ход времени, высота, эффекты. Время в сэмплах от начала клипа. */
function worker(s: Sound, clip: AudioClip, rooms: Impulses): Pull {
  const raw = clip.work ? new Chain(within(clip, timed(s, clip)), clip.work, rooms) : null;
  return raw ? (from, count) => raw.render(from, count) : timed(s, clip);
}
/** За краями клипа тишина: чужой кусок файла не должен попасть в эхо. */
const within = (clip: AudioClip, pull: Pull): Pull => {
  const [first, last] = [Math.floor((shownFrom(clip) - clip.start) / TICKS_PER_SAMPLE), Math.ceil((shownTo(clip) - clip.start) / TICKS_PER_SAMPLE)];
  return async (from, count) => {
    const [a, b] = [Math.max(from, first), Math.min(from + count, last)];
    const out = [new Float32Array(count), new Float32Array(count)];
    if (b > a) (await pull(a, b - a)).forEach((x, c) => out[c]!.set(x, a - from));
    return out;
  };
};
function timed(s: Sound, clip: AudioClip): Pull {
  const straight = !isBent(clip) && (clip.speed ?? 1) === 1;
  if (straight) {
    const base = Math.round(clip.sourceIn / TICKS_PER_SAMPLE);
    return (from, count) => samples(s, base + from, count);
  }
  const total = offsetOf(clip, clip.duration);
  // Обратный ход читаем как обычный, но по исходнику, перевёрнутому задом наперёд.
  const place = (t: number) => {
    const o = offsetOf(clip, t * TICKS_PER_SAMPLE);
    return (clip.reverse ? -(clip.sourceIn + total - o) : clip.sourceIn + o) / TICKS_PER_SAMPLE;
  };
  const read = async (from: number, count: number) => {
    if (!clip.reverse) return samples(s, from, count);
    const got = await samples(s, -from - count + 1, count);
    return got.map((x) => x.reverse());
  };
  const stretch = pitched(read, place, clip.pitch ?? 0, clip.keepPitch !== false);
  return (from, count) => stretch.render(from, count);
}

/** Куски по полсекунды. Время в них отсчитывается от начала клипа. */
async function* pieces(work: Pull, clip: AudioClip, tick: Tick): Iterator {
  const end = Math.ceil((shownTo(clip) - clip.start) / TICKS_PER_SAMPLE);
  for (let at = Math.floor((tick - clip.start) / TICKS_PER_SAMPLE); at < end; at += PIECE) {
    const length = Math.min(PIECE, end - at);
    yield { buffer: bufferOf(await work(at, length)), timestamp: at / SAMPLE_RATE, duration: length / SAMPLE_RATE };
  }
}

// ---------- микшер ----------

/** Звук одной дорожки до её полосы: клипы на своих местах, с громкостью, затуханиями и переходами. */
function trackPull(clips: readonly AudioClip[], open: (id: string) => Promise<Sound | null>, rooms: (c: AudioClip[]) => Promise<Impulses>, wide: boolean): Pull {
  type Part = { clip: AudioClip; from: number; to: number; zero: number; pull: Promise<Pull | null> | null };
  const parts = clips.map((clip): Part => ({ clip, zero: Math.round(clip.start / TICKS_PER_SAMPLE), from: Math.round(shownFrom(clip) / TICKS_PER_SAMPLE), to: Math.round(shownTo(clip) / TICKS_PER_SAMPLE), pull: null }));
  const voice = async (clip: AudioClip): Promise<Pull | null> => {
    const source = await open(sourceOfSpan(clip)).catch(() => null);
    if (!source) return null;
    // Настоящий 5.1 проходит насквозь, пока его не просят обработать.
    if (wide && source.channels === 6 && !isWorked(clip) && (clip.speed ?? 1) === 1) { const base = Math.round(clip.sourceIn / TICKS_PER_SAMPLE); return (from, count) => samples(source, base + from, count, 6); }
    return worker(source, clip, clip.work ? await rooms([clip]) : new Map());
  };
  return async (from, count) => {
    const mine = parts.filter((p) => p.from < from + count && p.to > from);
    for (const p of parts) if (p.pull && p.to < from - SAMPLE_RATE) p.pull = null;
    const got = await Promise.all(mine.map(async (p) => {
      const pull = await (p.pull ??= voice(p.clip));
      const [a, b] = [Math.max(from, p.from), Math.min(from + count, p.to)];
      return pull && { p, a, x: await pull(a - p.zero, b - a) };
    }));
    const out = Array.from({ length: got.some((g) => g && g.x.length === 6) ? 6 : 2 }, () => new Float32Array(count));
    for (const g of got) {
      if (!g) continue;
      const { clip } = g.p;
      const gain = envelope(clip);
      for (let i = 0; i < g.x[0]!.length; i++) {
        const k = gain((g.a + i) * TICKS_PER_SAMPLE);
        for (let c = 0; c < g.x.length; c++) out[c]![g.a - from + i]! += g.x[c]![i]! * k;
      }
    }
    return out;
  };
}
/** Громкость клипа, его затухания и переходы в этот тик. */
function envelope(c: AudioClip): (tick: Tick) => number {
  const end = endOf(c);
  const { in: into, out } = c.cross ?? {};
  return (t) => {
    let k = c.gain;
    if (into) k *= t >= into.start + into.duration ? 1 : crossfade(into.type, Math.max(0, (t - into.start) / into.duration), true);
    else if (c.fadeIn && t < c.start + c.fadeIn) k *= fadeAt(c.fadeInShape, (t - c.start) / c.fadeIn);
    if (out) k *= t <= out.start ? 1 : crossfade(out.type, Math.min(1, (t - out.start) / out.duration), false);
    else if (c.fadeOut && t > end - c.fadeOut) k *= fadeAt(c.fadeOutShape, (end - t) / c.fadeOut);
    return k;
  };
}
