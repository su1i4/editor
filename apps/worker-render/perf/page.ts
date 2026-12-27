import { compileSequence, maskOutline, measureEffects, Player, runVision, startExport, type PreviewStats, type SourceSpec } from '@editor/engine';
import { defaultExport, resolveExport, type ProjectDoc } from '@editor/schema';
import { addEffect, apply, diff, execute, invert, moveItems, setMaskTrack, setProperty, splitItems, type Change } from '@editor/timeline';
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import { BLOCK, makeProject } from './project';

/** Замер нынешнего плеера: тот же класс, те же воркеры и та же сборка сцены, что в редакторе. */
const S = 240_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pick = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.max(0, Math.ceil(s.length * p) - 1)]! : NaN; };
const files: Record<string, File> = {};
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

async function sources(): Promise<Record<string, SourceSpec>> {
  // Файлы читаются с диска кусками, как выбранные человеком: память браузера не засоряет замер.
  const dir = await navigator.storage.getDirectory();
  for (const n of ['cam1', 'cam2', 'hd', 'cam1.proxy', 'cam2.proxy', 'hd.proxy', 'hevc']) {
    if (files[n]) continue;
    const h = await dir.getFileHandle(`${n}.mp4`, { create: true });
    await (await fetch(`/media/${n}.mp4`)).body!.pipeTo(await h.createWritable());
    files[n] = await h.getFile();
  }
  return Object.fromEntries(['cam1', 'cam2', 'hd'].map((n) => [n, { original: files[n]!, proxy: files[`${n}.proxy`]! }]));
}

let player: Player;
type ClockEvent = { at: number; wallMs: number; contextMs: number; stampMs: number; latencyMs: number; wasMs: number; usedMs: number; stampAt: number; state: string };
let events: ClockEvent[] = [];
/** Часы звука раз в 50 мс. Запоминаем места, где они пошли не вровень с настоящим временем или сменилась задержка. */
function probe() {
  const { ctx } = player.mixer.clock;
  const read = () => { const s = ctx.getOutputTimestamp(); return { wall: performance.now(), context: ctx.currentTime * 1000, stamp: s.contextTime! * 1000 - s.performanceTime!, latency: ctx.outputLatency * 1000, stampAt: s.performanceTime! }; };
  events = [];
  let last = read();
  setInterval(() => {
    const now = read();
    const [wall, context, stamp] = [now.wall - last.wall, now.context - last.context, now.stamp - last.stamp];
    if (events.length < 400 && (Math.abs(stamp) > 5 || Math.abs(now.latency - last.latency) > 25 || wall > 200)) {
      const r = (x: number) => Math.round(x * 10) / 10;
      events.push({ at: r(player.position() / S), wallMs: r(wall), contextMs: r(context), stampMs: r(stamp), latencyMs: r(now.latency), wasMs: r(last.latency), usedMs: r(player.mixer.latency * 1000), stampAt: r(now.stampAt), state: ctx.state });
    }
    last = now;
  }, 50);
}
let failure = '';
const open = async () => {
  const specs = await sources();
  if (!player) {
    player = new Player(document.querySelector('canvas')!, false);
    player.onFatal = (m) => { failure ||= m; };
    await Promise.race([player.initialized, wait(30_000)]);
    if (!player.info) throw new Error(failure || 'Плеер не запустился');
    player.setFont('g:golostext/0', await (await fetch('/font.ttf')).arrayBuffer());
    player.setSources(specs);
    await player.mixer.unlock();
  }
  return specs;
};
const use = (doc: ProjectDoc) => { const scene = compileSequence(doc, doc.sequences[doc.sequenceOrder[0]!]!); player.setScene(scene); return scene; };
const check = () => { if (failure) throw new Error(failure); };

async function play(seconds: number) {
  await player.seek(0, false);
  const gpu: number[] = [];
  const places: Record<string, number> = {};
  let last: PreviewStats | null = null;
  player.onStats = (s) => {
    gpu.push(s.gpuMs);
    // Начало воспроизведения обнуляет счётчики.
    const was = last && last.expected <= s.expected ? last.dropped : { decoder: 0, gpu: 0, thread: 0 };
    for (const k of ['decoder', 'gpu', 'thread'] as const) {
      const d = s.dropped[k] - was[k];
      if (d > 0) { const key = `${Math.floor(player.position() / S)}с ${k}`; places[key] = (places[key] ?? 0) + d; }
    }
    last = s;
  };
  performance.mark('play');
  await player.play(0);
  performance.mark('shown');
  const t0 = performance.now();
  while (performance.now() - t0 < seconds * 1000 && player.playing) await wait(100);
  await player.pause();
  delete player.onStats;
  check();
  const s = player.lastStats!;
  const lost = s.dropped.decoder + s.dropped.gpu + s.dropped.thread;
  return { expected: s.expected, dropped: s.dropped, lostPercent: (100 * lost) / Math.max(1, s.expected), gpuMsMedian: pick(gpu, 0.5), gpuMsP95: pick(gpu, 0.95), driftMs: s.clockErrorMs, peakFrames: s.peakFrames, quality: s.quality, places };
}

/** Сколько кадров в секунду отдаёт сам декодер, без рисования, и согласен ли браузер отдать работу железу. */
async function decoder(name: string) {
  const input = new Input({ source: new BlobSource(files[name]!), formats: ALL_FORMATS });
  try {
    const track = (await input.getPrimaryVideoTrack())!;
    const config = (await track.getDecoderConfig())!;
    const [width, height] = [config.codedWidth!, config.codedHeight!];
    const info = await navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { contentType: `video/mp4; codecs="${config.codec}"`, width, height, bitrate: 45e6, framerate: 30 } });
    const speed = async (hardwareAcceleration: HardwareAcceleration) => {
      const c = { ...config, hardwareAcceleration };
      if (!(await VideoDecoder.isConfigSupported(c).catch(() => ({ supported: false }))).supported) return null;
      let [n, first, bad] = [0, 0, ''];
      const d = new VideoDecoder({ output: (f) => { n++; first ||= performance.now(); f.close(); }, error: (e) => { bad = e.message; } });
      d.configure(c);
      const t0 = performance.now();
      let fed = 0;
      for await (const p of new EncodedPacketSink(track).packets()) {
        if (bad || fed++ >= 120 || performance.now() - t0 > 15_000) break;
        while (d.decodeQueueSize > 8 && !bad) await wait(1);
        if (!bad) d.decode(p.toEncodedVideoChunk());
      }
      if (!bad) await d.flush().catch((e: unknown) => { bad = String(e); });
      const fps = (n * 1000) / (performance.now() - t0);
      if (d.state !== 'closed') d.close();
      return bad ? { error: bad } : { fps, firstMs: first - t0 };
    };
    return { codec: config.codec, size: `${width}×${height}`, supported: info.supported, powerEfficient: info.powerEfficient, hardware: await speed('prefer-hardware'), software: await speed('prefer-software'), auto: await speed('no-preference') };
  } finally {
    input.dispose();
  }
}

/** Сцена с маской, которую провёл трекер. Без него маска стоит на месте. */
let tracked: ProjectDoc | null = null;

/** Правки, как их делает человек, пока ролик играет: ползунок, эффект, рез, сдвиг, отмена. Те же команды и та же сборка сцены. */
function edits(start: ProjectDoc, everyMs: number) {
  let doc = start;
  const undo: Change[][] = [];
  const state = { made: 0, refused: 0, buildMs: [] as number[], stop: () => clearInterval(timer) };
  const sequenceId = doc.sequenceOrder[0]!;
  const timer = setInterval(() => {
    if (!player.playing) return;
    const s = doc.sequences[sequenceId]!;
    const at = Math.round(player.position() / 8000) * 8000;
    const here = Object.values(s.items).filter((i) => i.start <= at && i.start + i.duration > at && s.tracks[i.trackId]!.kind === 'video');
    const i = here[Math.floor(random() * here.length)];
    if (!i) return;
    const t0 = performance.now();
    const n = state.made + state.refused;
    try {
      let next = doc;
      const run = (c: Parameters<typeof execute>[1], a: object) => { next = execute(doc, c, { sequenceId, ...a } as never, `e${n}`); };
      // Каждую вторую правку отменяем: документ не разрастается, и отмена тоже под нагрузкой.
      if (n % 2 && undo.length) next = apply(doc, undo.pop()!);
      else if (n % 8 === 0) run(addEffect, { ids: [i.id], type: ['vignette', 'sharpen', 'glow', 'grain'][Math.floor(random() * 4)]! });
      else if (n % 8 === 2) run(splitItems, { ids: [i.id], at: at + 240_000 });
      else if (n % 8 === 4) run(moveItems, { ids: [i.id], delta: 8000, lanes: { video: 0, audio: 0 }, mode: 'overwrite' });
      else run(setProperty, { ids: [i.id], path: ['opacity'], value: 0.5 + random() / 2, at });
      if (n % 2 === 0) undo.push(invert(diff(doc, next)));
      doc = next;
      player.setScene(compileSequence(doc, doc.sequences[sequenceId]!));
      state.made++;
    } catch { state.refused++; }
    if (state.buildMs.length < 20_000) state.buildMs.push(performance.now() - t0);
  }, everyMs);
  return state;
}
let edited: ReturnType<typeof edits> | null = null;

const bench = {
  /** Трекинг пера по пяти секундам 1080p: сколько кадров в секунду и сколько сцена потом стоит при игре. */
  async track() {
    const specs = await open();
    let doc = makeProject('keyed');
    const s = doc.sequences[doc.sequenceOrder[0]!]!;
    const item = Object.values(s.items).find((i) => i.masks.length)!;
    const mask = item.masks[0]!;
    const shots = Array.from({ length: 150 }, (_, k) => ({ t: k * 8000, seconds: 1 + k / 30 }));
    const t0 = performance.now();
    const r = await runVision({ type: 'track', source: specs.hd!, shots, mode: 'perspective', outline: maskOutline(mask, 0, 16 / 9) }, {}, AbortSignal.timeout(120_000));
    const seconds = (performance.now() - t0) / 1000;
    const move = (m: readonly number[], x: number, y: number) => { const w = m[6]! * x + m[7]! * y + m[8]!; return [(m[0]! * x + m[1]! * y + m[2]!) / w, (m[3]! * x + m[4]! * y + m[5]!) / w]; };
    const [a, b, c, d] = [0.25, 0.2, 0.75, 0.8];
    const keys = r.planes.map((p) => ({ t: p.t, v: [...move(p.plane, a, b), ...move(p.plane, c, b), ...move(p.plane, c, d), ...move(p.plane, a, d)], interp: 'linear' as const }));
    doc = execute(doc, setMaskTrack, { sequenceId: s.id, itemId: item.id, maskId: mask.id, track: { mode: 'perspective', box: [a, b, c, d], quad: { value: keys[0]!.v, keys } } }, 'track');
    tracked = doc;
    return { frames: r.planes.length, lostAt: r.lostAt, framesPerSecond: r.planes.length / seconds };
  },
  async info() {
    await open();
    const { ctx } = player.mixer.clock;
    return { userAgent: navigator.userAgent, adapter: player.info!.adapter, path: player.info!.path, threads: navigator.hardwareConcurrency, isolated: crossOriginIsolated, screen: `${screen.width}×${screen.height}@${devicePixelRatio}`, audioLatencyMs: ((ctx as AudioContext).baseLatency + ((ctx as AudioContext).outputLatency || 0)) * 1000 };
  },
  /** Сколько раз в секунду браузер вообще зовёт рисовать: ниже 30 плеер ни при чём. */
  async refresh() {
    let n = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 1000) { await new Promise(requestAnimationFrame); n++; }
    return n;
  },
  async decoders() {
    await open();
    return { h264_4k: await decoder('cam1'), h264_1080: await decoder('hd'), h264_proxy: await decoder('cam1.proxy'), hevc10_4k: await decoder('hevc') };
  },
  /** То же, что редактор делает при первом щелчке. */
  async wake() { await open(); await player.mixer.wake(); await wait(1500); },
  async playback(o: { kind: 'basic' | 'main' | 'cold' | 'flow' | 'mixer' | 'keyed'; proxy: boolean; seconds: number; quality?: number; editsMs?: number }) {
    await open();
    player.setQuality(o.quality ?? 1);
    if (o.editsMs) use(makeProject('main', Math.ceil(o.seconds / BLOCK) + 1));
    else use(o.kind === 'keyed' ? (tracked ?? makeProject('keyed')) : makeProject(o.kind));
    player.setUseProxy(o.proxy);
    if (o.editsMs) {
      const work = edits(makeProject('main', Math.ceil(o.seconds / BLOCK) + 1), o.editsMs);
      try { return { ...(await play(o.seconds)), edits: work.made }; } finally { work.stop(); player.setQuality(1); }
    }
    return play(Math.min(o.seconds, BLOCK - 0.2));
  },
  /** Сколько миллисекунд стоит каждый эффект на кадре 1080p (FX-04). */
  /** Самая первая игра после запуска Chrome. idle: сколько человек смотрел на открытый проект до нажатия. */
  async first(o: { idle: number; seconds: number; mute?: boolean; wake?: boolean }) {
    await open();
    const scene = use(makeProject('basic'));
    if (o.mute) player.setScene({ ...scene, audio: [] });
    if (o.wake) await player.mixer.wake();
    player.setUseProxy(false);
    await player.seek(0, false);
    await wait(o.idle);
    const first = await play(o.seconds);
    return { first, second: await play(o.seconds) };
  },
  async loads() { await open(); return measureEffects(false, AbortSignal.timeout(60_000)); },
  async response(o: { starts: number; seeks: number }) {
    await open();
    seed = 7;
    use(makeProject('main'));
    const place = () => Math.floor(random() * BLOCK * 30 * 0.9) * 8000;
    const seeks = async (count: number) => { const xs: number[] = []; for (let i = 0; i < count; i++) { const t = await player.seek(place(), false); if (t !== null) xs.push(t); } return { median: pick(xs, 0.5), p95: pick(xs, 0.95) }; };
    player.setUseProxy(true);
    const xs: number[] = [];
    for (let i = 0; i < o.starts; i++) { const from = place(); await player.seek(from, false); xs.push(await player.play(from)); await wait(150); await player.pause(); }
    const proxy = await seeks(o.seeks);
    player.setUseProxy(false);
    const original = await seeks(Math.ceil(o.seeks / 2));
    player.setUseProxy(true);
    check();
    return { start: { median: pick(xs, 0.5), p95: pick(xs, 0.95) }, proxy, original };
  },
  async export(o: { seconds: number; forceCopy?: boolean }) {
    const specs = await open();
    const scene = use(makeProject('main', Math.ceil(o.seconds / BLOCK)));
    // Отрезок с переходом внутри.
    const from = o.seconds >= BLOCK ? 0 : Math.round(10 - o.seconds / 2) * S;
    const t0 = performance.now();
    const r = await startExport({ scene, sources: specs, from, to: from + o.seconds * S, settings: resolveExport(defaultExport({ format: 'h264' }), scene), forceCopy: !!o.forceCopy, allowProxy: false, fonts: { 'g:golostext/0': await (await fetch('/font.ttf')).arrayBuffer() }, fileName: `bench-${Date.now()}.mp4` }).done;
    const seconds = (performance.now() - t0) / 1000;
    // Готовый файл уходит в отчёт: по нему видно, что картинка настоящая, а не чёрная.
    await fetch('/save/export.mp4', { method: 'POST', body: r.file });
    const t = r.timings ?? {};
    // Открытие файлов и проверка идут один раз, поэтому на 10 минут их не умножаем.
    const once = (t.open ?? 0) + (t.firstFrame ?? 0) + (t.verify ?? 0) + (t.finalize ?? 0);
    return { timings: t, speed: o.seconds / seconds, tenMinutes: (once + ((seconds * 1000 - once) * 600) / o.seconds) / 60_000, capture: r.capture, frames: r.frames, openFrames: r.openFrames, size: r.file.size };
  },
  /** Долгая игра. Состояние забирает запускающий код, он же меряет память процессов. */
  async longStart(o: { seconds: number; editsMs?: number }) {
    await open();
    const doc = makeProject('main', Math.ceil(o.seconds / BLOCK) + 1);
    use(doc);
    // Как в редакторе по умолчанию: качество «Авто».
    if (o.editsMs) { player.setQuality(0); edited = edits(doc, o.editsMs); }
    player.setUseProxy(true);
    await player.seek(0, false);
    await player.play(0);
    probe();
  },
  clockEvents: () => events,
  longState: () => ({ at: player.position() / S, playing: player.playing, stats: player.lastStats, failure, edits: edited && { made: edited.made, refused: edited.refused, medianMs: pick(edited.buildMs, 0.5), p95Ms: pick(edited.buildMs, 0.95) } }),
  async leaks() { return player.flush(); },
};
Object.assign(globalThis, { bench });
