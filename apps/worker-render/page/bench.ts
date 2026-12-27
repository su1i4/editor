import { AudioMixer, FontBook, matteId, Renderer, type AudioClip, type Scene, type Art, type Crossing, type Layer, type Look } from '@editor/engine/render';
import type { Lut } from '@editor/schema';
import { VideoSample } from 'mediabunny';

/** Страница для тестов: рисует кадр из готовых картинок и отдаёт пиксели. */
let renderer: Renderer;
const fonts: Record<string, Uint8Array> = {};
let failure: string | null = null;
type Picture = { width: number; height: number; data: string };
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const pictures = new Map<string, Uint8Array<ArrayBuffer>>();

const bench = {
  async open(o: { width: number; height: number; alpha: boolean; copy: boolean }) {
    renderer?.destroy();
    renderer = await Renderer.create(new OffscreenCanvas(o.width, o.height), o.copy, o.alpha);
    renderer.onError = (m) => (failure ??= m);
    await renderer.prepareCapture(true);
  },
  async font(key: string, data: string) {
    fonts[key] = bytes(data);
    const book = await FontBook.open();
    for (const [k, b] of Object.entries(fonts)) book.add(k, b);
    renderer.setFonts(book);
  },
  lut(id: string, lut: Omit<Lut, 'data'> & { data: number[] }) {
    renderer.setLut(id, { ...lut, data: Float32Array.from(lut.data) });
  },
  async draw(o: { width: number; height: number; tick: number; cross?: Omit<Crossing, 'id' | 'both'>; map?: Picture; layers: { art?: Art; duration?: number; look: Look; role?: 'in' | 'out'; picture?: Picture; next?: { picture: Picture; weight: number; flow?: boolean }; fix?: number[]; steady?: Layer['steady']; silhouette?: Picture; veiled?: boolean; past?: Record<number, Picture> }[] }) {
    const samples = new Map<string, VideoSample>();
    const make = (p: Picture) => {
      if (!pictures.has(p.data)) pictures.set(p.data, bytes(p.data));
      return new VideoSample(pictures.get(p.data)!, { format: 'RGBA', codedWidth: p.width, codedHeight: p.height, timestamp: [...pictures.keys()].indexOf(p.data), duration: 1 });
    };
    const layers = o.layers.map((l, i): Layer => ({
      id: `l${i}`, name: '', start: 0, duration: l.duration ?? 1e9, sourceIn: 0, lane: i, x: 0.5, y: 0.5, scale: 1, opacity: 1, volume: 0, color: { exposure: 0, contrast: 1, saturation: 1, temperature: 0 }, look: l.look, ...(l.art ? { art: l.art } : {}), ...(l.veiled ? { veiled: true } : {}), ...(l.steady ? { steady: { ...l.steady, k: Float32Array.from(l.steady.k) } } : {}),
      ...(o.cross && l.role ? { cross: { [l.role]: { ...o.cross, id: 'x', both: true, ...(o.map ? { map: 'map' } : {}) } } } : {}),
    }));
    renderer.setColors(Object.fromEntries(o.layers.map((l, i) => [`l${i}`, { color: l.fix }])));
    if (o.map) { const s = make(o.map); renderer.setMap('map', s); s.close(); }
    const mixes = new Map(o.layers.flatMap((l, i) => (l.next ? [[`l${i}`, { sample: make(l.next.picture), weight: l.next.weight, flow: !!l.next.flow }] as const] : [])));
    o.layers.forEach((l, i) => {
      if (l.picture) samples.set(`l${i}`, make(l.picture));
      if (l.silhouette) samples.set(matteId(`l${i}`), make(l.silhouette));
      for (const [t, p] of Object.entries(l.past ?? {})) { const s = make(p); renderer.keep(layers[i]!, Number(t), s); s.close(); }
    });
    renderer.renderFrame({ width: o.width, height: o.height, fps: { num: 30, den: 1 } }, layers, samples, o.tick, 'fit', mixes);
    for (const m of mixes.values()) m.sample.close();
    for (const s of samples.values()) s.close();
    const px = await renderer.pixels();
    const { bgra, stride } = renderer.pixelLayout;
    await renderer.finish();
    if (failure) { const f = failure; failure = null; throw new Error(f); }
    const rows = px.length / stride;
    const width = (renderer as unknown as { width: number }).width;
    let out = '';
    for (let y = 0; y < rows; y++) {
      const row = px.slice(y * stride, y * stride + width * 4);
      if (bgra) for (let x = 0; x < row.length; x += 4) [row[x], row[x + 2]] = [row[x + 2]!, row[x]!];
      out += String.fromCharCode(...row);
    }
    return btoa(out);
  },
};
/** Тот же ролик дважды: как слышит человек и как уходит в экспорт. Возвращает оба звука. */
const sound = async (o: { audio: AudioClip[]; files: Record<string, string>; seconds: number; from?: number }) => {
  const mixer = new AudioMixer();
  const scene: Scene = { width: 16, height: 16, fps: { num: 30, den: 1 }, duration: o.seconds * 240_000, layers: [], audio: o.audio };
  mixer.setSources(Object.fromEntries(Object.entries(o.files).map(([k, v]) => [k, new File([bytes(v)], k)])));
  const from = o.from ?? 0;
  const parts: [Float32Array, Float32Array] = [new Float32Array(o.seconds * 48_000), new Float32Array(o.seconds * 48_000)];
  // Экспорт идёт участками по 1,7 с: на стыках не должно быть ничего слышно.
  for (let t = from; t < o.seconds * 240_000; t += 408_000) {
    const mix = await mixer.render(scene, t, Math.min(o.seconds * 240_000, t + 408_000));
    if (mix) for (const c of [0, 1]) parts[c]!.set(mix.getChannelData(c), (t - from) / 5);
  }
  await mixer.unlock();
  const { ctx } = mixer.clock;
  const code = "registerProcessor('tap', class extends AudioWorkletProcessor { process([i]) { this.port.postMessage([currentFrame, i[0] ? i[0].slice() : new Float32Array(128), (i[1] ?? i[0]) ? (i[1] ?? i[0]).slice() : new Float32Array(128)]); return true; } });";
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const begin = await mixer.prepare(scene, from);
  const tap = new AudioWorkletNode(ctx, 'tap', { numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
  const live: [Float32Array, Float32Array] = [new Float32Array(o.seconds * 48_000), new Float32Array(o.seconds * 48_000)];
  const at = ctx.currentTime + 0.4;
  const zero = Math.round(at * 48_000);
  // Номер куска иногда отстаёт на один, но никогда не спешит.
  let next = -128;
  tap.port.onmessage = ({ data: [frame, l, r] }) => { next = Math.max(frame, next + 128); [l, r].forEach((x: Float32Array, c) => x.forEach((v, i) => { const k = next + i - zero; if (k >= 0 && k < live[c]!.length) live[c]![k] = v; })); };
  (mixer as unknown as { master: GainNode }).master.connect(tap);
  begin(at);
  const watch = setInterval(() => mixer.meters.read(), 100);
  await new Promise((r) => setTimeout(r, (o.seconds - from / 240_000 + 0.9) * 1000));
  clearInterval(watch);
  const meters = mixer.meters.read();
  mixer.dispose();
  const out = (x: Float32Array) => { let s = ''; const b = new Uint8Array(x.buffer); for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); };
  return { live: live.map(out), made: parts.map(out), meters };
};
Object.assign(globalThis, { bench: { ...bench, sound } });
