import { frameDuration, frameToTick, TICKS_PER_SECOND, tickToFrame, ticksToSeconds, type Lut, type Tick } from '@editor/schema';
import type { VideoSample } from 'mediabunny';
import { wallNow, type PreviewEvent, type PreviewRequest, type PreviewStats, type SourceSpec } from './protocol';
import { Renderer, type Mix } from './renderer';
import { hasSource, LayerIndex, shownFrom, smoothAt, sourceOfSpan, sourceTickAt, type Layer, type Scene } from './scene';
import type { ScopeKind } from './scopes';
import type { ViewMode } from './shaders';
import { FontBook } from './text';
import { frameLedger, openSource, release, type FrameFeed, type FrameSource, type MediaLocation } from './source';

const post = (e: PreviewEvent) => (self as unknown as Worker).postMessage(e);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Больше двух непосчитанных кадров на GPU: картинку пропускаем, звук не ждёт. */
const MAX_GPU_QUEUE = 2;
const REFINE_DELAY_MS = 120;
/** За сколько до начала клипа запускать его декодер. */
const PRELOAD_SECONDS = 1.2;
const MAX_OPEN_SOURCES = 32;

let renderer: Renderer | null = null;
let scene: Scene | null = null;
let index: LayerIndex | null = null;
let useProxy = true;
let playing = false;
const luts = new Map<string, Lut>();
let book: Promise<FontBook> | null = null;
/** Новый шрифт приехал: титры перерисовываются с ним. */
async function addFont(key: string, bytes: ArrayBuffer) {
  const b = await (book ??= FontBook.open());
  b.add(key, bytes);
  renderer?.setFonts(b);
  if (scene && index && !playing) draw(index.at(currentTick));
}
let scopeCanvas: OffscreenCanvas | null = null;
let scopeKind: ScopeKind | null = null;
let view: ViewMode | null = null;
let currentTick: Tick = 0;

// ---------- файлы: открываются, когда понадобились ----------

let specs: Record<string, SourceSpec> = {};
type Opened = { at: MediaLocation; source: Promise<FrameSource>; ready?: FrameSource; usedAt: number };
const opened = new Map<string, Opened>();

function locate(id: string, original: boolean): MediaLocation | null {
  const s = specs[id];
  if (!s) return null;
  return original || !useProxy ? (s.original ?? s.proxy) : (s.proxy ?? s.original);
}

function close(key: string) {
  const o = opened.get(key);
  opened.delete(key);
  o?.source.then((s) => s.dispose()).catch(() => {});
}

function sourceOf(id: string, original = false): Promise<FrameSource> | null {
  const at = locate(id, original);
  if (!at) return null;
  const key = `${id}/${at === specs[id].proxy ? 'proxy' : 'original'}`;
  let o = opened.get(key);
  // Новая подписанная ссылка на тот же файл не повод открывать его заново, а новый файл с диска повод.
  if (o && typeof o.at !== typeof at) { close(key); o = undefined; }
  if (!o) {
    const source = openSource(at, !!specs[id].image);
    const mine: Opened = { at, source, usedAt: 0 };
    o = mine;
    opened.set(key, o);
    // Не открылся: пусть следующая попытка возьмёт свежую ссылку.
    source.then((s) => { mine.ready = s; }, () => { if (opened.get(key)?.source === source) opened.delete(key); });
    trim();
  }
  o.usedAt = performance.now();
  return o.source;
}

function trim() {
  if (opened.size <= MAX_OPEN_SOURCES) return;
  const busy = new Set([...feeds.values()].map((f) => sourceOfSpan(f.layer)));
  const idle = [...opened].filter(([k]) => !busy.has(k.slice(0, k.lastIndexOf('/')))).sort((a, b) => a[1].usedAt - b[1].usedAt);
  for (const [k] of idle.slice(0, opened.size - MAX_OPEN_SOURCES)) close(k);
}

function forget(id: string) {
  close(`${id}/proxy`);
  close(`${id}/original`);
}

// ---------- кадры на экране ----------

/** Нужны, чтобы перерисовать картинку при движении ползунка на паузе. */
const current = new Map<string, { sample: VideoSample; layer: Layer }>();
/** Вторые кадры для смешивания. */
const mixes = new Map<string, Mix>();
function setMix(id: string, next: Mix | null) {
  release(mixes.get(id)?.sample);
  if (next) mixes.set(id, next);
  else mixes.delete(id);
}
let mapsLoading: Promise<void> | null = null;
/** Карты для шторок по картинке. Пока карта едет, шторка идёт по облакам. */
function loadMaps(layers: readonly Layer[], tick: Tick): Promise<void> | null {
  const ids = renderer?.missingMaps(layers, tick) ?? [];
  if (!ids.length || mapsLoading) return mapsLoading;
  return (mapsLoading = Promise.all(ids.map(async (id) => {
    const s = await (await sourceOf(id))?.frameAt(0);
    if (s) renderer?.setMap(id, s);
    release(s);
  })).then(() => {}, () => {}).finally(() => (mapsLoading = null)));
}

function setCurrent(layer: Layer, sample: VideoSample | null) {
  const old = current.get(layer.id);
  if (old) release(old.sample);
  if (sample) current.set(layer.id, { sample, layer });
  else current.delete(layer.id);
}
function dropCurrent(id: string) {
  const old = current.get(id);
  if (old) release(old.sample);
  setMix(id, null);
  current.delete(id);
}

let quality = 1;
let autoQuality = 1;
let calm = 0;
let patience = 3;
let raised = false;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

function draw(layers: readonly Layer[], tick: Tick = currentTick) {
  if (!renderer || !scene) return;
  const k = playing ? quality || autoQuality : 1;
  renderer.resize(even(scene.width * k), even(scene.height * k));
  renderer.renderFrame(scene, layers, new Map([...current].map(([id, c]) => [id, c.sample])), tick, 'fit', mixes);
}

/** Тот же материал в том же месте: декодер и кадр остаются в силе. */
const sameSpan = (a: Layer, b: Layer) =>
  a === b ||
  (sourceOfSpan(a) === sourceOfSpan(b) && a.start === b.start && a.sourceIn === b.sourceIn &&
    a.speed === b.speed && a.smooth === b.smooth && JSON.stringify(a.curve) === JSON.stringify(b.curve) && a.reverse === b.reverse && (!a.reverse || a.duration === b.duration));

// ---------- воспроизведение ----------

type Feed = { layer: Layer; feed: FrameFeed | null; opening: Promise<void>; stopped: boolean; /** Секунда исходника, которую просили последней. */ at: number };
const feeds = new Map<string, Feed>();

function openFeed(layer: Layer, at: Tick): Feed {
  const f: Feed = { layer, feed: null, opening: Promise.resolve(), stopped: false, at: ticksToSeconds(sourceTickAt(layer, Math.max(at, shownFrom(layer))) ?? 0) };
  const source = sourceOf(sourceOfSpan(layer));
  if (source) {
    f.opening = source.then(
      async (s) => {
        if (f.stopped) return;
        f.feed = s.reader(ticksToSeconds(sourceTickAt(layer, Math.max(at, shownFrom(layer)))!));
        await f.feed.ready;
      },
      () => {},
    );
  }
  feeds.set(layer.id, f);
  return f;
}
async function closeFeed(id: string) {
  const f = feeds.get(id);
  if (!f) return;
  feeds.delete(id);
  f.stopped = true;
  await f.opening;
  await f.feed?.stop();
}
/**
 * Клип правят прямо во время игры: разрезали, сдвинули, отменили. Материал под плейхедом почти тот же, и декодер уже рядом:
 * продолжаем его, а не открываем заново, иначе каждая правка стоила бы трёх кадров.
 */
function carriesOn(f: Feed, layer: Layer, tick: Tick): boolean {
  const { layer: old } = f;
  const wanted = sourceTickAt(layer, tick);
  if (wanted === null || !f.feed || f.feed.error || sourceOfSpan(old) !== sourceOfSpan(layer) || old.reverse || layer.reverse) return false;
  if (old.speed !== layer.speed || old.smooth !== layer.smooth || JSON.stringify(old.curve) !== JSON.stringify(layer.curve)) return false;
  // Чуть назад: постоит прошлый кадр. Чуть вперёд: декодер догонит.
  const ahead = ticksToSeconds(wanted) - f.at;
  return ahead > -0.15 && ahead < 0.5;
}
/** Отдаёт клипу декодер соседа, который больше не нужен: так бывает после разреза под плейхедом. */
function inherit(layer: Layer, keep: ReadonlySet<string>, tick: Tick): Feed | undefined {
  for (const [id, f] of feeds) {
    if (keep.has(id) || !carriesOn(f, layer, tick)) continue;
    feeds.delete(id);
    feeds.set(layer.id, f);
    const shown = current.get(id);
    if (shown && !current.has(layer.id)) { current.delete(id); current.set(layer.id, { ...shown, layer }); }
    return f;
  }
  return undefined;
}
const stopFeeds = () => Promise.all([...feeds.keys()].map(closeFeed));

let anchor = { tick: 0, at: 0 };
let rate = 1;
let endTick: Tick = 0;
let clockErrorMs = 0;
let lastFrame = -1;
let firstFrameSent = false;
let lastStatsAt = 0;
let stats = emptyStats();
let window = { frames: 0, late: 0, costs: [] as number[] };

function emptyStats() {
  return { expected: 0, shown: 0, decoder: 0, gpu: 0, thread: 0 };
}

const clockTick = () => anchor.tick + ((wallNow() - anchor.at) * rate * TICKS_PER_SECOND) / 1000;

/** Главные часы идут от звука. Мелкое дрожание сглаживаем, большое расхождение берём сразу. */
function syncClock(tick: Tick, at: number) {
  const expected = anchor.tick + ((at - anchor.at) * rate * TICKS_PER_SECOND) / 1000;
  const errorMs = ((tick - expected) * 1000) / TICKS_PER_SECOND;
  clockErrorMs = Math.max(clockErrorMs, Math.abs(errorMs));
  const correction = Math.abs(errorMs) > 60 ? errorMs : errorMs * 0.1;
  anchor.tick += (correction * TICKS_PER_SECOND) / 1000;
}

const scope = self as unknown as { requestAnimationFrame?: (cb: () => void) => number };
const nextTurn = (cb: () => void) =>
  scope.requestAnimationFrame ? scope.requestAnimationFrame(cb) : setTimeout(cb, 4);

function finishPlaying() {
  playing = false;
  sendStats(true);
  post({ type: 'ended' });
}
function firstFrame() {
  if (firstFrameSent) return;
  firstFrameSent = true;
  post({ type: 'firstFrame', at: wallNow() });
}

/** Назад и быстрее 2x декодер подряд не успеет: показываем ближайший к часам кадр, сколько получится. */
async function scrubLoop() {
  while (playing && scene) {
    const tick = clockTick();
    if (rate > 0 ? tick >= endTick : tick <= 0) {
      currentTick = rate > 0 ? endTick : 0;
      return finishPlaying();
    }
    if (rate < 0 ? tick <= anchor.tick : tick >= anchor.tick) {
      await showFrame(frameToTick(tickToFrame(tick, scene.fps), scene.fps), false, () => playing).catch(() => {});
      firstFrame();
    }
    await new Promise<void>((r) => nextTurn(r));
  }
}

function loop() {
  if (!playing || !scene || !renderer || !index) return;
  nextTurn(loop);
  const tick = clockTick();
  if (tick < currentTick) return; // звук ещё не начался
  if (tick >= endTick) return finishPlaying();

  const frame = tickToFrame(tick, scene.fps);
  if (frame === lastFrame) return;

  // Быстрее обычного часть кадров пропускается намеренно, это не сбой.
  const skipped = lastFrame < 0 || rate > 1 ? 0 : frame - lastFrame - 1;
  stats.expected += skipped + 1;
  stats.thread += skipped;
  // Кадр считался дольше, чем живёт на экране: опоздали из-за видеокарты, а не из-за файла.
  const lifeMs = (1000 * scene.fps.den) / scene.fps.num / Math.max(1, rate);
  window.costs.push(renderer.lastGpuMs / lifeMs);
  if (renderer.lastGpuMs > lifeMs) window.late += Math.max(1, skipped);
  lastFrame = frame;
  currentTick = frameToTick(frame, scene.fps);

  const active = index.at(currentTick);
  void loadMaps(active, currentTick);
  const soon = index.soon(currentTick, PRELOAD_SECONDS * TICKS_PER_SECOND * rate);
  const keep = new Set([...active, ...soon].map((l) => l.id));
  for (const l of active) if (hasSource(l) && !feeds.has(l.id)) inherit(l, keep, currentTick);
  for (const id of [...feeds.keys()]) if (!keep.has(id)) void closeFeed(id);
  for (const id of [...current.keys()]) if (!active.some((l) => l.id === id)) dropCurrent(id);

  let starved = false;
  for (const layer of [...active, ...soon].filter(hasSource)) {
    let f = feeds.get(layer.id);
    if (f && !sameSpan(f.layer, layer) && !carriesOn(f, layer, currentTick)) {
      void closeFeed(layer.id);
      f = undefined;
    }
    if (f?.feed?.error) {
      // Ссылка могла протухнуть: закрываем файл, следующая попытка возьмёт новую.
      void closeFeed(layer.id);
      forget(sourceOfSpan(layer));
      f = undefined;
    }
    if (f) f.layer = layer;
    else if (locate(sourceOfSpan(layer), false)) f = openFeed(layer, currentTick);
    if (!f || currentTick < shownFrom(layer)) continue;
    if (!f.feed) {
      starved = true;
      continue;
    }
    f.at = ticksToSeconds(sourceTickAt(layer, currentTick)!);
    const got = f.feed.take(f.at);
    if (got.sample) setCurrent(layer, got.sample);
    if (layer.smooth) {
      const s = opened.get(`${sourceOfSpan(layer)}/${locate(sourceOfSpan(layer), false) === specs[sourceOfSpan(layer)]?.proxy ? 'proxy' : 'original'}`)?.ready;
      const first = current.get(layer.id)?.sample;
      const how = s && first ? smoothAt(layer, currentTick, frameDuration(scene.fps), s.step) : null;
      const next = how && f.feed.peek(how.seconds);
      setMix(layer.id, next && how ? { sample: next, flow: how.flow, weight: how.weight ?? s!.phase(first!, ticksToSeconds(sourceTickAt(layer, currentTick)!)) } : null);
    } else if (mixes.has(layer.id)) setMix(layer.id, null);
    starved ||= got.starved;
  }

  window.frames += skipped + 1;
  if (renderer.pending >= MAX_GPU_QUEUE) {
    stats.gpu++;
    window.late++;
  } else {
    draw(active);
    if (starved) stats.decoder++;
    else stats.shown++;
    firstFrame();
  }
  // Окно меряем временем ролика, а не нарисованными кадрами: на слабой машине тридцать кадров рисовались бы полминуты.
  if (window.frames >= scene.fps.num / scene.fps.den) {
    if (!quality) {
      // Во сколько раз обычный кадр дороже своего времени на экране. Берём середину: редкий рывок, пока собирается шейдер, мельче картинкой не лечится.
      const cost = window.costs.sort((a, b) => a - b)[window.costs.length >> 1] ?? 0;
      if (window.late >= 3 && cost > 0.6) {
        // Вдвое мельче стоит вчетверо дешевле. Отстали в десять раз, значит ступеней сразу две.
        autoQuality = Math.max(1 / 8, autoQuality / 2 ** Math.max(1, Math.ceil(Math.log2(Math.max(1, cost)) / 2)));
        // Вернули качество, и снова тяжело: следующий раз ждём дольше, чтобы картинка не прыгала туда и обратно.
        if (raised) patience = Math.min(30, patience * 2);
        raised = false;
        calm = 0;
      }
      // Спокойно и с большим запасом: тяжёлое место прошло. Вдвое крупнее стоит вчетверо дороже.
      else if (autoQuality < 1 && cost < 0.15) { if (++calm >= patience) { autoQuality *= 2; raised = true; calm = 0; } }
      else calm = 0;
    }
    window = { frames: 0, late: 0, costs: [] as number[] };
  }
  sendStats();
}

function sendStats(force = false) {
  const now = performance.now();
  if (!force && now - lastStatsAt < 250) return;
  lastStatsAt = now;
  const value: PreviewStats = {
    expected: stats.expected,
    shown: stats.shown,
    dropped: { decoder: stats.decoder, gpu: stats.gpu, thread: stats.thread },
    gpuMs: renderer?.lastGpuMs ?? 0,
    openFrames: frameLedger.open,
    peakFrames: frameLedger.peak,
    clockErrorMs,
    quality: quality || autoQuality,
  };
  post({ type: 'stats', stats: value });
}

async function prepare(tick: Tick) {
  cancelRefine();
  await seekIdle();
  await stopFeeds();
  if (!scene || !index) throw new Error('Сцена не загружена');
  currentTick = tick;
  const opening = index.at(tick).filter(hasSource).map((l) => openFeed(l, tick));
  // Один медленный файл не должен держать старт: через секунду играем с тем, что есть.
  await Promise.race([Promise.all([...opening.map((f) => f.opening), renderer?.ready(index.at(tick))]), new Promise((r) => setTimeout(r, 1000))]);
}

// ---------- перемотка ----------

type Seek = { reqId: number | null; tick: Tick; refine: boolean };
let nextSeek: Seek | null = null;
let seeking: Promise<void> | null = null;
let refineTimer: ReturnType<typeof setTimeout> | undefined;
let refineToken = 0;

const seekIdle = () => seeking ?? Promise.resolve();
const answer = (reqId: number | null, extra: { shown?: boolean; error?: string }) => {
  if (reqId !== null) post({ type: 'reply', reqId, ...extra });
};

function cancelRefine() {
  clearTimeout(refineTimer);
  refineToken++;
}

/** Новая перемотка заменяет ту, что ещё ждёт. */
function requestSeek(seek: Seek) {
  cancelRefine();
  if (nextSeek) answer(nextSeek.reqId, { shown: false });
  nextSeek = seek;
  seeking ??= runSeeks().finally(() => (seeking = null));
}

async function runSeeks() {
  while (nextSeek) {
    const seek: Seek = nextSeek;
    nextSeek = null;
    try {
      await showFrame(seek.tick, false);
      answer(seek.reqId, { shown: true });
      if (seek.refine && useProxy && !nextSeek) {
        const token = refineToken;
        refineTimer = setTimeout(() => {
          showFrame(seek.tick, true, () => token === refineToken && !playing).catch(() => {});
        }, REFINE_DELAY_MS);
      }
    } catch (e) {
      answer(seek.reqId, { error: messageOf(e) });
    }
  }
}

async function showFrame(tick: Tick, original: boolean, stillWanted: () => boolean = () => true) {
  if (!scene || !renderer || !index) return;
  const layers = index.at(tick).filter(hasSource);
  let failed: unknown;
  await loadMaps(layers, tick);
  const seconds = new Map<string, Mix>();
  const frames = await Promise.all(
    layers.map(async (layer) => {
      const id = sourceOfSpan(layer);
      try {
        // Оригинал бывает в формате, который браузер не читает: остаёмся на прокси.
        const source = await (original ? sourceOf(id, true)?.catch(() => sourceOf(id)) : sourceOf(id));
        if (source && renderer) {
          for (const t of renderer.missing(layer, tick, scene!.fps)) {
            const past = await source.frameAt(ticksToSeconds(sourceTickAt(layer, t)!));
            if (past && stillWanted()) renderer.keep(layer, t, past);
            release(past);
          }
        }
        const first = (await source?.frameAt(ticksToSeconds(sourceTickAt(layer, tick)!))) ?? null;
        const how = first && smoothAt(layer, tick, frameDuration(scene!.fps), source!.step);
        const next = how && (await source!.frameAt(how.seconds));
        if (next) seconds.set(layer.id, { sample: next, flow: how.flow, weight: how.weight ?? source!.phase(first, ticksToSeconds(sourceTickAt(layer, tick)!)) });
        return first;
      } catch (e) {
        failed = e;
        forget(id);
        return null;
      }
    }),
  );
  if (!stillWanted()) {
    frames.forEach(release);
    seconds.forEach((m) => release(m.sample));
    return;
  }
  // Пока файл читался, могли подвинуть ползунок: рисуем по сцене, которая есть сейчас, а не по той, с которой начали.
  const now = index.at(tick);
  for (const id of [...current.keys()]) if (!now.some((l) => l.id === id && hasSource(l))) dropCurrent(id);
  layers.forEach((layer, i) => {
    const same = now.find((l) => l.id === layer.id && sameSpan(l, layer));
    if (same) { setCurrent(same, frames[i]); setMix(layer.id, seconds.get(layer.id) ?? null); }
    else { release(frames[i]); release(seconds.get(layer.id)?.sample); }
  });
  currentTick = tick;
  draw(now);
  if (!original) await renderer.finish();
  if (failed && !original) throw failed;
}

// ---------- сообщения ----------

function setScene(next: Scene) {
  scene = next;
  index = new LayerIndex(next);
  // Шейдеры собираем до того, как эффект дойдёт до экрана.
  renderer?.warm(next.layers, currentTick);
  if (playing || !renderer) return;
  const layers = index.at(currentTick);
  const files = layers.filter(hasSource);
  // Эхо и шлейф просят прошлые кадры, их надо достать из файла.
  const ready = files.every((l) => { const c = current.get(l.id); return c && sameSpan(c.layer, l) && !renderer!.missing(l, currentTick, next.fps).length; }) && files.length === current.size;
  // Подвинули ползунок: материал тот же, хватает перерисовки. Иначе берём новые кадры.
  if (ready) draw(layers);
  else requestSeek({ reqId: null, tick: currentTick, refine: true });
}

/** Долгие команды идут строго по очереди, чтобы пауза не обогнала подготовку. */
let chain: Promise<unknown> = Promise.resolve();
function queued(reqId: number, task: () => Promise<Partial<{ openFrames: number }> | void>) {
  chain = chain.then(async () => {
    try {
      post({ type: 'reply', reqId, ...(await task()) });
    } catch (e) {
      post({ type: 'reply', reqId, error: messageOf(e) });
    }
  });
}

self.onmessage = async ({ data }: MessageEvent<PreviewRequest>) => {
  switch (data.type) {
    case 'init':
      try {
        renderer = await Renderer.create(data.canvas, data.forceCopy);
        renderer.onError = (message) => post({ type: 'fatal', message });
        renderer.onBroken = () => { if (!playing && scene) requestSeek({ reqId: null, tick: currentTick, refine: true }); };
        for (const [id, lut] of luts) renderer.setLut(id, lut);
        void book?.then((b) => { renderer?.setFonts(b); if (scene && !playing) setScene(scene); });
        renderer.setColors(specs);
        if (view) renderer.setView(view);
        if (scopeCanvas) renderer.setScopes(scopeCanvas);
        renderer.setScopeKind(scopeKind);
        post({ type: 'initialized', adapter: renderer.adapter, path: renderer.path });
        if (scene) setScene(scene);
      } catch (e) {
        post({ type: 'fatal', message: messageOf(e) });
      }
      break;
    case 'sources': {
      const old = specs;
      specs = data.sources;
      let changed = false;
      renderer?.setColors(specs);
      for (const id of new Set([...Object.keys(old), ...Object.keys(specs)])) {
        const [a, b] = [old[id], specs[id]];
        const kind = (x: MediaLocation | null | undefined) => (typeof x === 'string' ? 'url' : x);
        if (JSON.stringify(a?.color) !== JSON.stringify(b?.color)) changed = true;
        if (a && b && kind(a.original) === kind(b.original) && kind(a.proxy) === kind(b.proxy)) continue;
        changed = true;
        if (a && (!b || (a.original instanceof Blob && a.original !== b.original))) forget(id);
      }
      if (changed && !playing && scene) requestSeek({ reqId: null, tick: currentTick, refine: true });
      break;
    }
    case 'openAll':
      queued(data.reqId, async () => {
        await Promise.all(Object.keys(specs).flatMap((id) => [sourceOf(id, true), sourceOf(id)]));
      });
      break;
    case 'scene':
      setScene(data.scene);
      break;
    case 'lut':
      renderer?.setLut(data.id, data.lut);
      luts.set(data.id, data.lut);
      if (scene && !playing) draw(index!.at(currentTick));
      break;
    case 'font':
      addFont(data.key, data.bytes).catch((e) => post({ type: 'fatal', message: messageOf(e) }));
      break;
    case 'scopes':
      scopeKind = data.kind;
      if (data.canvas) scopeCanvas = data.canvas;
      if (scopeCanvas) renderer?.setScopes(scopeCanvas);
      renderer?.setScopeKind(scopeKind);
      if (scene && !playing) draw(index!.at(currentTick));
      break;
    case 'view':
      view = data.view;
      renderer?.setView(view);
      if (scene && !playing) draw(index!.at(currentTick));
      break;
    case 'useProxy':
      useProxy = data.value;
      break;
    case 'quality':
      quality = data.value;
      autoQuality = 1;
      break;
    case 'prepare':
      queued(data.reqId, () => prepare(data.tick));
      break;
    case 'start':
      anchor = { tick: data.tick, at: data.at };
      rate = data.rate;
      endTick = data.end;
      currentTick = data.tick;
      stats = emptyStats();
      window = { frames: 0, late: 0, costs: [] as number[] };
      clockErrorMs = 0;
      lastFrame = -1;
      lastStatsAt = 0;
      firstFrameSent = false;
      playing = true;
      if (rate > 0 && rate <= 2) loop();
      else void scrubLoop();
      break;
    case 'clock':
      if (playing) syncClock(data.tick, data.at);
      break;
    case 'pause':
      queued(data.reqId, async () => {
        if (playing) sendStats(true);
        playing = false;
        await stopFeeds();
      });
      break;
    case 'seek':
      requestSeek(data);
      break;
    case 'flush':
      queued(data.reqId, async () => {
        playing = false;
        cancelRefine();
        await seekIdle();
        await stopFeeds();
        for (const id of [...current.keys()]) dropCurrent(id);
        return { openFrames: frameLedger.open };
      });
      break;
  }
};
