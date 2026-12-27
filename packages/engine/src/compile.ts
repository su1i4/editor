import { defaultCaptionStyle, secondsToTicks, solid, ticksToSeconds, tokensOf, isSoundEffect, transitionDef, type Analysis, type Animatable, type CaptionStyle, type Strip, type Item, type ProjectDoc, type Sequence, type Transition } from '@editor/schema';
import { steadyPath, type Steady } from './vision/steady';
import { MASTER, type Mix, type StripMix } from './dsp/mix';
import { matteId, NEUTRAL_COLOR, shownFrom, shownTo, sourceTickAt, type Art, type AudioClip, type Crossing, type Crossings, type Layer, type Look, type Scene, type Span } from './scene';

type Edges = { in?: Transition; out?: Transition };
type Cached<T> = { lane: number | string; edges: Edges; limit: number | undefined; made: T };
/** Клип не менялся: отдаём тот же объект, и плеер не трогает его декодер. */
const layers = new WeakMap<Item, Cached<Layer>>();
const silhouettes = new WeakMap<Item, Cached<Layer>>();
const sounds = new WeakMap<Item, Cached<AudioClip>>();
const crossings = new WeakMap<Transition, Crossing>();

function cached<T>(store: WeakMap<Item, Cached<T>>, i: Item, lane: number | string, edges: Edges, limit: number | undefined, make: () => T): T {
  const c = store.get(i);
  if (c && c.lane === lane && c.limit === limit && c.edges.in === edges.in && c.edges.out === edges.out) return c.made;
  const made = make();
  store.set(i, { lane, edges, limit, made });
  return made;
}

function crossing(t: Transition): Crossing {
  let c = crossings.get(t);
  if (!c) {
    const image = transitionDef(t.type)?.params.image ? t.params.image?.value : undefined;
    c = { id: t.id, type: t.type, start: t.start, duration: t.duration, seed: t.seed ?? 0, params: t.params, both: !!t.fromItemId && !!t.toItemId, ...(typeof image === 'string' && image ? { map: image } : {}) };
    crossings.set(t, c);
  }
  return c;
}

function span(i: Item, e: Edges, limit: number | undefined): Span & { cross?: Crossings } {
  const { curve } = i.time;
  const head = e.in ? Math.max(0, i.start - e.in.start) : 0;
  const tail = e.out ? Math.max(0, e.out.start + e.out.duration - i.start - i.duration) : 0;
  return {
    id: i.id, sourceId: i.mediaRefId ?? '', start: i.start, duration: i.duration, sourceIn: i.sourceIn, speed: curve.value, reverse: i.time.reverse,
    ...(curve.keys?.length ? { curve } : {}), ...(limit === undefined ? {} : { limit }), ...(head || tail ? { pad: { head, tail } } : {}),
    ...(e.in || e.out ? { cross: { ...(e.in ? { in: crossing(e.in) } : {}), ...(e.out ? { out: crossing(e.out) } : {}) } } : {}),
  };
}

const PLAIN = { x: 0.5, y: 0.5, scale: 1, opacity: 1, volume: 0, color: NEUTRAL_COLOR };
/** У субтитра вид общий на дорожку: сменился он, значит сменился и слой. */
const captionLayers = new WeakMap<Item, { style: CaptionStyle | undefined; lane: number; made: Layer }>();
/** Текст реплики со стилем дорожки, цветом говорящего, выделенными словами и подсветкой слова, которое звучит (TX-23). */
export function captionArt(c: NonNullable<Item['caption']>, s: CaptionStyle, seq: Pick<Sequence, 'width' | 'height'>): Art {
  const voice = c.speaker !== undefined ? s.speakers?.[c.speaker] : undefined;
  const style = voice ? { ...s.style, fill: solid(voice) } : s.style;
  const tokens = tokensOf(c.content);
  const keys = s.keywords ? (c.keys ?? []).filter((k) => k < tokens.length) : [];
  const runs = (fill: string | null) => [...new Set(keys)].sort((a, b) => a - b).flatMap((k) => [{ to: tokens[k]!.from, style: {} }, { to: tokens[k]!.to, style: { fill: solid(fill ?? s.keywords!.color), ...(s.keywords!.weight ? { weight: s.keywords!.weight } : {}) } }]);
  const text = { content: c.content, style, align: s.align, leading: s.leading, width: (s.width * seq.width) / seq.height, ...(keys.length ? { runs: runs(null) } : {}) };
  const art: Art = { text, graphic: { decor: s.decor, plate: s.plate, knockout: false, anim: {} }, dock: { side: s.dock, margin: s.margin } };
  const { active } = s;
  if (!active || !c.words || c.words.length !== tokens.length) return art;
  const lit: Art = {
    byWord: true,
    text: { ...text, style: { ...style, fill: solid(active.color) }, ...(keys.length ? { runs: runs(active.color) } : {}) },
    graphic: { ...art.graphic, plate: null, ...(active.box ? { decor: [] } : {}) },
    ...(active.box ? { chip: { color: active.box, padX: s.style.size * 0.16, padY: s.style.size * 0.04, radius: s.style.size * 0.18 } } : {}),
  };
  return { ...art, spell: { words: c.words, lit, scale: active.scale } };
}

const flat = (a: Animatable<number> | undefined, v: number) => !a || (!a.keys?.length && a.value === v);
const plain = (s: Strip | undefined) => !s || (flat(s.gain, 1) && flat(s.pan, 0) && !s.effects.length && !s.sends.length && !s.out);
const stripOf = (id: string, s: Strip | undefined, muted: boolean): StripMix => ({
  id, muted, gain: s?.gain ?? { value: 1 }, pan: s?.pan ?? { value: 0 }, depth: s?.depth, center: s?.center, lfe: s?.lfe,
  effects: s?.effects.filter((x) => x.enabled && isSoundEffect(x.type)) ?? [], sends: s?.sends ?? [], out: s?.out ?? MASTER,
});
/** Микшер секвенции или null: ручки на нуле, и клипы играют напрямую. */
function mixOf(seq: Sequence, heard: ReadonlySet<string>, always: boolean): Mix | null {
  const tracks = seq.trackOrder.map((t) => seq.tracks[t]!).filter((t) => t.kind === 'audio');
  const wide = seq.audio.layout === '5.1';
  const buses = Object.values(seq.buses ?? {});
  if (!always && !wide && !buses.length && plain(seq.master) && tracks.every((t) => plain(t.mix))) return null;
  // Субмикс стоит раньше тех, в кого он играет.
  const order: StripMix[] = [];
  const all = new Map(buses.map((b) => [b.id, stripOf(b.id, b, b.muted)]));
  const visit = (b: StripMix, path: Set<string>) => {
    if (order.includes(b) || path.has(b.id)) return;
    const from = [...all.values()].filter((x) => x.out === b.id || x.sends.some((s) => s.to === b.id));
    for (const x of from) visit(x, new Set([...path, b.id]));
    if (!order.includes(b)) order.push(b);
  };
  for (const b of all.values()) visit(b, new Set());
  return { wide, tracks: tracks.map((t) => stripOf(t.id, t.mix, !heard.has(t.id))), buses: order, master: { ...stripOf(MASTER, seq.master, false), out: '' } };
}

/** Клип без обработки остаётся на быстром пути: его куски уходят в звуковую карту как есть. */
function workOf(i: Item): Pick<AudioClip, 'work'> {
  const effects = i.effects.filter((x) => x.enabled && isSoundEffect(x.type));
  const a = i.audio;
  const [pan, channels, gain] = [a?.pan ?? { value: 0 }, a?.channels, a?.gain.keys?.length ? a.gain : undefined];
  if (!effects.length && !gain && !pan.keys?.length && pan.value === 0 && (!channels || channels === 'stereo')) return {};
  return { work: { effects, pan, ...(channels ? { channels } : {}), ...(gain ? { gain } : {}) } };
}

/** Поправки для той части файла, которую клип показывает, вместе с запасом под переходы. */
export function steadyOf(i: Item, a: Analysis, e: Edges = {}, limit?: number): Steady {
  const s = span(i, e, limit);
  const [from, to] = [shownFrom(s), shownTo(s) - 1];
  let [lo, hi] = [Infinity, -Infinity];
  for (let k = 0; k <= 64; k++) { const at = ticksToSeconds(sourceTickAt(s, Math.round(from + ((to - from) * k) / 64))!); lo = Math.min(lo, at); hi = Math.max(hi, at); }
  return steadyPath(a, i.stabilize!, lo, hi);
}

/** Переводит секвенцию проекта в то, что понимает плеер. */
export function compileSequence(doc: ProjectDoc, seq: Sequence, o: { captions?: boolean; /** Титр, который сейчас набирают: показываем его без анимации. */ calm?: string | undefined; /** Открыт микшер: столбики нужны всем полосам, даже нетронутым. */ mixer?: boolean } = {}): Scene {
  const videos = seq.trackOrder.map((t) => seq.tracks[t]!).filter((t) => t.kind === 'video');
  const captions = seq.trackOrder.map((t) => seq.tracks[t]!).filter((t) => o.captions !== false && t.kind === 'caption' && !t.hidden && !t.muted);
  const audios = seq.trackOrder.map((t) => seq.tracks[t]!).filter((t) => t.kind === 'audio');
  const solo = audios.some((t) => t.solo);
  // Дорожка, которая служит формой, нужна даже скрытой: в других редакторах её привыкли прятать руками.
  const shapes = new Set(Object.values(seq.items).flatMap((i) => (i.enabled && i.matte ? [i.matte.trackId] : [])));
  const off = (t: { hidden: boolean; muted: boolean }) => t.hidden || t.muted;
  const lanes = new Map(videos.filter((t) => !off(t) || shapes.has(t.id)).map((t) => [t.id, videos.indexOf(t)]));
  const veiled = new Set(videos.filter(off).map((t) => t.id));
  const heard = new Set(audios.filter((t) => !t.muted && (!solo || t.solo)).map((t) => t.id));
  const edges = new Map<string, Edges>();
  const at = (id: string) => edges.get(id) ?? edges.set(id, {}).get(id)!;
  for (const t of Object.values(seq.transitions)) {
    // Выключенный сосед не виден, и переход на этой стороне идёт из пустоты.
    if (t.fromItemId) at(t.fromItemId).out = t;
    if (t.toItemId) at(t.toItemId).in = t;
  }
  const mix = mixOf(seq, heard, !!o.mixer);
  const audible = o.mixer ? new Set(audios.map((t) => t.id)) : heard;
  const none: Edges = {};

  const scene: Scene = { width: seq.width, height: seq.height, fps: seq.fps, duration: 0, layers: [], audio: [], ...(mix ? { mix } : {}) };
  for (const i of Object.values(seq.items)) {
    scene.duration = Math.max(scene.duration, i.start + i.duration);
    if (!i.enabled) continue;
    const spoken = captions.findIndex((t) => t.id === i.trackId);
    if (i.caption) {
      if (spoken < 0 || !i.caption.content.trim()) continue;
      const style = captions[spoken]!.captions;
      const top = videos.length + spoken;
      let c = captionLayers.get(i);
      if (!c || c.style !== style || c.lane !== top) {
        const look: Look = { kind: 'graphic', motion: i.motion, opacity: i.opacity, blend: i.blend, effects: i.effects.filter((x) => x.enabled), masks: i.masks };
        captionLayers.set(i, (c = { style, lane: top, made: { ...span(i, none, undefined), name: '', lane: top, ...PLAIN, look, art: captionArt(i.caption, style ?? defaultCaptionStyle(), seq) } }));
      }
      scene.layers.push(c.made);
      continue;
    }
    const adjustment = i.kind === 'adjustment';
    const drawn = (i.text || i.shape) && i.graphic;
    const ref = i.mediaRefId ? doc.mediaRefs[i.mediaRefId] : undefined;
    if (!adjustment && !drawn && (i.kind !== 'media' || !ref)) continue;
    const limit = ref && ref.kind !== 'image' ? ref.duration : undefined;
    const lane = lanes.get(i.trackId);
    const e = edges.get(i.id) ?? none;
    if (lane !== undefined) {
      const calm = i.id === o.calm;
      const by = i.matte && lanes.get(i.matte.trackId);
      const hidden = veiled.has(i.trackId);
      const place = `${lane}/${by ?? ''}/${hidden}/${i.stabilize && doc.analyses?.[i.stabilize.analysis] ? 1 : 0}`;
      const shaky = i.stabilize && doc.analyses?.[i.stabilize.analysis];
      const cutter = i.effects.find((x) => x.enabled && x.type === 'removeBackground');
      const file = cutter && doc.mediaRefs[String(cutter.params.matte?.value ?? '')];
      const layer = (): Layer => {
        const look: Look = { kind: adjustment ? 'adjustment' : drawn ? 'graphic' : 'media', motion: i.motion, opacity: i.opacity, blend: i.blend, effects: i.effects.filter((x) => x.enabled), masks: i.masks, ...(i.matte && by !== undefined ? { matte: { lane: by, by: i.matte.by, inverted: i.matte.inverted } } : {}) };
        return {
          ...span(i, e, limit), name: '', lane, ...PLAIN, look,
          ...(hidden ? { veiled: true } : {}), ...(shaky ? { steady: steadyOf(i, shaky, e, limit) } : {}),
          ...(drawn ? { art: { graphic: calm ? { ...i.graphic!, anim: {} } : i.graphic!, ...(i.text ? { text: i.text } : {}), ...(i.shape ? { shape: i.shape } : {}) } } : {}),
          ...(i.time.interpolation === 'nearest' || limit === undefined ? {} : { smooth: i.time.interpolation }),
        };
      };
      scene.layers.push(calm ? layer() : cached(layers, i, place, e, limit, layer));
      // Силуэт идёт по тому же времени, что и сам клип, только из своего файла.
      if (file) scene.layers.push(cached(silhouettes, i, `${place}/${file.id}`, e, file.duration, () => ({
        ...span(i, e, file.duration), id: matteId(i.id), sourceId: file.id, sourceIn: i.sourceIn - secondsToTicks(Number(cutter.params.from?.value ?? 0)), name: '', lane: lane + 0.5, helper: true, ...PLAIN,
      })));
    } else if (audible.has(i.trackId)) {
      scene.audio!.push(cached(sounds, i, 0, e, limit, () => ({
        track: i.trackId,
        ...span(i, e, limit), gain: i.audio?.gain.keys?.length ? 1 : (i.audio?.gain.value ?? 1), fadeIn: i.audio?.fadeIn ?? 0, fadeOut: i.audio?.fadeOut ?? 0, keepPitch: i.time.keepPitch ?? true,
        ...(i.audio?.fadeInShape ? { fadeInShape: i.audio.fadeInShape } : {}), ...(i.audio?.fadeOutShape ? { fadeOutShape: i.audio.fadeOutShape } : {}), ...(i.audio?.pitch ? { pitch: i.audio.pitch } : {}),
        ...workOf(i),
      })));
    }
  }
  scene.layers.sort((a, b) => a.lane! - b.lane! || a.start - b.start);
  return scene;
}
