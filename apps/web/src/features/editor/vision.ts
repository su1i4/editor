import { boxCorners, chain, FLAT, isSoundEffect, quadOf, through, ticksToSeconds, valueAt, type Effect, type Item, type Key, type Mask, type Plane, type Spot, type Tick, type Tracker, type TrackMode } from '@editor/schema';
import { compileSequence, geometry, maskOutline, maskPlane, maskShape, runVision, sourceOfSpan, sourceTickAt, steadyOf, steadyPlane, thin, VisionProblem, type FoundFace, type Shot, type SourceSpec, type VisionRequest } from '@editor/engine';
import { editKeys, newEffect, pasteEffects, pinCorners, putTracker, setMaskTrack, setStabilize } from '@editor/timeline';
import { clockwise, follow, unwrap } from './attach.mjs';
import type { EditorSession, Vision } from './session';

const ASSETS = () => `${location.origin}/vision/`;
export type Direction = 'back' | 'stepBack' | 'step' | 'forward' | 'both';

/** Размер клипа и его место в кадре на этом тике клипа. */
export function placeOf(s: EditorSession, item: Item, t: Tick) {
  const { width, height } = s.sequence;
  if (item.kind === 'adjustment') return { width, height, place: { ax: width, ay: 0, bx: 0, by: height, x: 0, y: 0 } };
  const video = s.assetOf(s.doc.document.mediaRefs[item.mediaRefId ?? ''])?.meta?.video;
  const look = { kind: 'media' as const, motion: item.motion, opacity: item.opacity, blend: item.blend, effects: [], masks: [] };
  return geometry({ look } as unknown as Parameters<typeof geometry>[0], t, s.sequence, video?.width ?? width, video?.height ?? height);
}
type Place = ReturnType<typeof placeOf>['place'];
export const toFrame = (c: Place, p: Spot): Spot => ({ x: c.x + c.ax * p.x + c.bx * p.y, y: c.y + c.ay * p.x + c.by * p.y });
export const toClip = (c: Place, p: Spot): Spot => {
  const det = c.ax * c.by - c.bx * c.ay || 1e-9;
  const [x, y] = [p.x - c.x, p.y - c.y];
  return { x: (c.by * x - c.bx * y) / det, y: (-c.ay * x + c.ax * y) / det };
};

/** Как стабилизация сдвинула кадр в этот момент, в долях клипа. null: её нет. */
export function steadyNow(s: EditorSession, item: Item, t: Tick): Plane | null {
  const a = item.stabilize && s.doc.document.analyses?.[item.stabilize.analysis];
  if (!a) return null;
  let kept = steadies.get(item);
  if (!kept) steadies.set(item, (kept = steadyOf(item, a)));
  const at = sourceTickAt({ id: item.id, start: 0, duration: item.duration, sourceIn: item.sourceIn, speed: item.time.curve.value, reverse: item.time.reverse, ...(item.time.curve.keys?.length ? { curve: item.time.curve } : {}) }, t);
  return at === null ? null : steadyPlane(kept, ticksToSeconds(at));
}
const steadies = new WeakMap<Item, ReturnType<typeof steadyOf>>();

/** CL-07. Разбирает движение камеры по видимой части клипа с запасом в секунду и включает стабилизацию. */
export async function stabilize(s: EditorSession, itemId: string, options: Omit<NonNullable<Item['stabilize']>, 'analysis'>): Promise<void> {
  const item = s.sequence.items[itemId]!;
  const plan = shotsOf(s, item, 0, item.duration - s.step);
  if (!plan || !item.mediaRefId) return s.inform('vision.NO_MEDIA');
  const seconds = plan.shots.map((x) => x.seconds);
  const limit = s.doc.document.mediaRefs[item.mediaRefId]?.duration;
  const to = Math.min(limit === undefined ? Infinity : ticksToSeconds(limit), Math.max(...seconds) + 1);
  const r = await analyse(s, { kind: 'camera', itemId }, { type: 'camera', source: plan.source, from: Math.max(0, Math.min(...seconds) - 1), to });
  if (!r || !s.sequence.items[itemId]) return;
  const id = crypto.randomUUID();
  s.run(setStabilize, { itemId, stabilize: { ...options, analysis: id }, analysis: { id, mediaRefId: item.mediaRefId, from: r.from, step: r.step, aspect: r.aspect, data: r.data } });
  s.seek(item.start);
}

/** Кадры клипа между двумя его моментами, в том числе в обратную сторону. */
function shotsOf(s: EditorSession, item: Item, from: Tick, to: Tick): { source: SourceSpec; shots: Shot[] } | null {
  const scene = compileSequence(s.doc.document, s.sequence);
  const layer = scene.layers.find((l) => l.id === item.id);
  const source = layer && s.specs()[sourceOfSpan(layer)];
  if (!layer || !source) return null;
  const shots: Shot[] = [];
  const step = from <= to ? s.step : -s.step;
  for (let t = from; step > 0 ? t <= to : t >= to; t += step) shots.push({ t, seconds: ticksToSeconds(sourceTickAt(layer, item.start + t)!) });
  return { source, shots };
}

/** Одна задача за раз. null: отменили или не вышло, причина уже показана. */
async function analyse<R extends VisionRequest>(s: EditorSession, about: Pick<Vision, 'kind' | 'itemId' | 'maskId'>, request: R, base: Plane = FLAT) {
  s.state.vision?.stop();
  const abort = new AbortController();
  const mine: Vision = { ...about, done: 0, total: 1, stop: () => abort.abort() };
  const set = (more: Partial<Vision>) => { const { vision } = s.state; if (vision && vision.stop === mine.stop) s.ui.setState({ vision: { ...vision, ...more } }); };
  s.ui.setState({ vision: mine, retrack: null });
  let shown = 0;
  try {
    return await runVision(request, {
      progress: (done, total) => set({ done, total }),
      step: (live) => {
        set({ live: { ...live, ...(live.plane ? { plane: chain(live.plane, base) } : {}) } });
        // Кадр на мониторе догоняет расчёт, но не тормозит его.
        const now = performance.now();
        const item = s.sequence.items[about.itemId];
        if (item && now - shown > 180) { shown = now; s.seek(item.start + live.t, 'program', false); }
      },
    }, abort.signal);
  } catch (e) {
    if (!abort.signal.aborted) { console.error(e); s.inform(`vision.${e instanceof VisionProblem ? e.code : 'FAILED'}`); }
    return null;
  } finally {
    if (s.state.vision?.stop === mine.stop) s.ui.setState({ vision: null });
  }
}

/** Куда считать от нынешнего кадра. */
function reach(s: EditorSession, item: Item, t: Tick, way: Exclude<Direction, 'both'>): Tick {
  const end = item.duration - s.step;
  return { back: 0, stepBack: Math.max(0, t - s.step), step: Math.min(end, t + s.step), forward: end }[way];
}
/** Допуск прореживания: треть точки на 1080p. */
const TOLERANCE = [0.35 / 1920, 0.35 / 1080];

/** MK-05. Ведёт маску от нынешнего кадра. */
export async function trackMask(s: EditorSession, itemId: string, maskId: string, mode: TrackMode, way: Direction): Promise<void> {
  const start = Math.min(s.sequence.items[itemId]!.duration - s.step, Math.max(0, s.frame - s.sequence.items[itemId]!.start));
  for (const part of way === 'both' ? (['forward', 'back'] as const) : [way]) {
    const item = s.sequence.items[itemId];
    const mask = item?.masks.find((m) => m.id === maskId);
    if (!item || !mask) return;
    const to = reach(s, item, start, part);
    if (to === start) continue;
    const plan = shotsOf(s, item, start, to);
    if (!plan) return s.inform('vision.NO_MEDIA');
    const g = placeOf(s, item, start);
    const aspect = g.width / g.height;
    const base = maskPlane(mask, start);
    const r = await analyse(s, { kind: 'mask', itemId, maskId }, { type: 'track', ...plan, mode, outline: maskOutline(mask, start, aspect) }, base);
    const now = s.sequence.items[itemId]?.masks.find((m) => m.id === maskId);
    if (!r || !now) return;
    s.run(setMaskTrack, { itemId, maskId, track: joined(now, start, aspect, base, r.planes, part, mode) });
    settleAt(s, item, r.lostAt, part === 'step' || part === 'stepBack' ? to : way === 'both' ? null : start);
    if (r.lostAt !== null) return;
  }
}
/** Склеивает новый кусок с тем, что уже посчитано с другой стороны. */
function joined(mask: Mask, start: Tick, aspect: number, base: Plane, planes: { t: Tick; plane: readonly number[] }[], part: string, mode: TrackMode): NonNullable<Mask['track']> {
  const shape = mask.kind === 'linear' ? [{ x: 0, y: 0 }, { x: 1, y: 1 }] : maskShape(mask, start, aspect);
  const [xs, ys] = [shape.map((p) => p.x), shape.map((p) => p.y)];
  const box: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const corners = boxCorners(box);
  const quad = (plane: Plane) => quadOf(chain(plane, base), corners);
  const ahead = part === 'forward' || part === 'step';
  const [near, far] = [Math.min(...planes.map((p) => p.t)), Math.max(...planes.map((p) => p.t))];
  // По одному кадру: то, что дальше, уже посчитано раньше и остаётся. Заново целиком: старое дальше не нужно.
  const single = part === 'step' || part === 'stepBack';
  const old = (mask.track?.quad.keys ?? []).filter((k) => (ahead ? k.t < near || (single && k.t > far) : k.t > far || (single && k.t < near)));
  const kept = old.map((k): Key<number[]> => ({ ...k, v: quadOf(maskPlane(mask, k.t), corners) }));
  const fresh = thin([...planes].sort((a, b) => a.t - b.t).map((p) => ({ t: p.t, v: quad(p.plane) })), TOLERANCE);
  const keys = [...kept, ...fresh].sort((a, b) => a.t - b.t);
  return { mode, box, quad: { value: keys[0]!.v, keys } };
}
/** Потеряли объект: встаём на этот кадр и говорим об этом. */
function settleAt(s: EditorSession, item: Item, lostAt: Tick | null, otherwise: Tick | null): void {
  if (lostAt !== null) { s.seek(item.start + lostAt); s.inform('vision.lost'); }
  else if (otherwise !== null) s.seek(item.start + otherwise);
}

/** MK-06. Ведёт точки в обе стороны и сохраняет их в клипе. */
export async function trackPoints(s: EditorSession, itemId: string, placed: Spot[], name: string): Promise<void> {
  const item = s.sequence.items[itemId]!;
  const spots = placed.length === 4 ? clockwise(placed) : placed;
  const start = Math.min(item.duration - s.step, Math.max(0, s.frame - item.start));
  const all = new Map<Tick, number[]>();
  let lostAt: Tick | null = null;
  for (const part of ['forward', 'back'] as const) {
    const to = reach(s, item, start, part);
    if (to === start && all.size) continue;
    const plan = shotsOf(s, item, start, to);
    if (!plan) { s.ui.setState({ tracker: null }); return s.inform('vision.NO_MEDIA'); }
    const r = await analyse(s, { kind: 'points', itemId }, { type: 'points', ...plan, spots });
    if (!r) { s.ui.setState({ tracker: null }); return; }
    for (const p of r.points) all.set(p.t, p.v);
    lostAt = r.lostAt ?? lostAt;
  }
  if (!s.sequence.items[itemId]) return;
  const keys = thin([...all].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v })), TOLERANCE);
  const tracker: Tracker = { id: crypto.randomUUID(), name, points: keys.length > 1 ? { value: keys[0]!.v, keys } : { value: keys[0]!.v } };
  if (s.run(putTracker, { itemId, tracker })) s.ui.setState({ tracker: { itemId, id: tracker.id } });
  settleAt(s, item, lostAt, start);
}
export const spotsAt = (tracker: Tracker, t: Tick): Spot[] => { const v = valueAt(tracker.points, t); return Array.from({ length: v.length / 2 }, (_, i) => ({ x: v[i * 2]!, y: v[i * 2 + 1]! })); };

/** Привязывает другой клип к точкам: одна даёт место, две ещё поворот и масштаб, четыре натягивают картинку на углы. */
export function attachClip(s: EditorSession, from: Item, tracker: Tracker, to: Item): boolean {
  const first = Math.max(from.start, to.start);
  const last = Math.min(from.start + from.duration, to.start + to.duration) - s.step;
  if (last < first) { s.inform('vision.apart'); return false; }
  const here = s.frame >= first && s.frame <= last ? s.frame : first;
  const { width: W, height: H } = s.sequence;
  const at = (tick: Tick) => { const { place } = placeOf(s, from, tick - from.start); const steady = steadyNow(s, from, tick - from.start); return spotsAt(tracker, tick - from.start).map((p) => toFrame(place, steady ? through(steady, p.x, p.y) : p)); };
  const ticks: Tick[] = [];
  for (let t = first; t <= last; t += s.step) ticks.push(t);
  const start = at(here);
  const line = (read: (i: number) => number[], tolerance: number[]) => thin(ticks.map((t, i) => ({ t: t - to.start, v: read(i) })), tolerance);
  if (start.length === 4) {
    const all = ticks.map((t) => at(t));
    const corner = (k: number): Key[] => line((i) => [all[i]![k]!.x / W, all[i]![k]!.y / H], TOLERANCE).map((q) => ({ ...q, v: { x: q.v[0]!, y: q.v[1]! } }));
    return s.run(pinCorners, { itemId: to.id, corners: { topLeft: corner(0), topRight: corner(1), bottomRight: corner(2), bottomLeft: corner(3) } });
  }
  const m = to.motion;
  const read = (a: { value: number }) => valueAt(a, here - to.start);
  const [x, y, sx, sy, r] = [read(m.x), read(m.y), read(m.scaleX), read(m.scaleY), read(m.rotation)];
  const moved = ticks.map((t) => follow(start, at(t), { x: x * W, y: y * H }));
  const turns = unwrap(moved.map((q) => q.turn));
  const one = (path: string, value: (i: number) => number, tolerance: number) => ({ path: ['motion', path], keys: line((i) => [value(i)], [tolerance]).map((q) => ({ ...q, v: q.v[0]! })) });
  return s.run(editKeys, { itemId: to.id, edits: [
    one('x', (i) => moved[i]!.x / W, 0.35 / W), one('y', (i) => moved[i]!.y / H, 0.35 / H),
    ...(start.length > 1 ? [one('scaleX', (i) => moved[i]!.zoom * sx, 0.0005 * sx), one('scaleY', (i) => moved[i]!.zoom * sy, 0.0005 * sy), one('rotation', (i) => r + turns[i]!, 0.03)] : []),
  ] });
}
/** Привязывает точку эффекта того же клипа: блик, увеличительное стекло, центр размытия. */
export function attachEffect(s: EditorSession, item: Item, tracker: Tracker, effect: Effect, param: string): boolean {
  const keys = (tracker.points.keys ?? [{ t: 0, v: tracker.points.value, interp: 'linear' as const }]).map((k): Key => ({ ...k, v: { x: k.v[0]!, y: k.v[1]! } }));
  return s.run(editKeys, { itemId: item.id, edits: [{ path: ['effects', effect.id, 'params', param], keys }] });
}

/** MK-08. Находит всех людей в клипе. */
export async function findFaces(s: EditorSession, itemId: string): Promise<FoundFace[] | null> {
  const item = s.sequence.items[itemId]!;
  const plan = shotsOf(s, item, 0, item.duration - s.step);
  if (!plan) { s.inform('vision.NO_MEDIA'); return null; }
  const r = await analyse(s, { kind: 'faces', itemId }, { type: 'faces', ...plan, assets: ASSETS() });
  return r && r.faces;
}
/** Размывает выбранные лица одним эффектом: у каждого своя маска, которая едет за ним. */
export function coverFaces(s: EditorSession, item: Item, faces: readonly FoundFace[], type: 'gaussian' | 'mosaic'): boolean {
  if (!faces.length) return false;
  if (item.masks.length + faces.length > 32) { s.inform('vision.manyFaces'); return false; }
  const end = item.duration - s.step;
  const masks = faces.map((f): Mask => {
    // Рамка модели от бровей до подбородка. Берём с запасом, чтобы закрыть лоб и уши.
    const wide = f.boxes.map(({ t, box: b }) => ({ t, v: boxCorners([b.x - b.w * 0.2, b.y - b.h * 0.25, b.x + b.w * 1.2, b.y + b.h * 1.12]) }));
    const [a] = wide;
    const box: [number, number, number, number] = [a!.v[0]!, a!.v[1]!, a!.v[4]!, a!.v[5]!];
    const [from, to] = [f.boxes[0]!.t, f.boxes.at(-1)!.t];
    const seen: Key<number>[] = [...(from > 0 ? [{ t: 0, v: 0, interp: 'hold' as const }] : []), { t: from, v: 1, interp: 'hold' }, ...(to < end ? [{ t: to + s.step, v: 0, interp: 'hold' as const }] : [])];
    const keys = thin(wide, [TOLERANCE[0]! * 3, TOLERANCE[1]! * 3]);
    return {
      id: crypto.randomUUID(), kind: 'ellipse', mode: 'add', inverted: false, opacity: seen.length > 1 ? { value: 1, keys: seen } : { value: 1 }, feather: { value: 0.01 }, expansion: { value: 0 },
      params: { x: { value: (box[0] + box[2]) / 2 }, y: { value: (box[1] + box[3]) / 2 }, width: { value: box[2] - box[0] }, height: { value: box[3] - box[1] }, rotation: { value: 0 } },
      track: { mode: 'similarity', box, quad: { value: keys[0]!.v, keys } },
    };
  });
  const effect = newEffect(type, 'faces', 1);
  effect.params[type === 'mosaic' ? 'size' : 'radius'] = { value: type === 'mosaic' ? 4 : 5 };
  return s.run(pasteEffects, { ids: [item.id], effects: [{ ...effect, maskIds: masks.map((m) => m.id) }], masks });
}

/** MK-10. Считает силуэт для видимой части клипа и по секунде запаса с каждой стороны. */
export async function findPerson(s: EditorSession, item: Item): Promise<{ file: Blob; from: number; device: 'gpu' | 'cpu' } | null> {
  const plan = shotsOf(s, item, 0, item.duration - s.step);
  if (!plan) { s.inform('vision.NO_MEDIA'); return null; }
  const ref = s.doc.document.mediaRefs[item.mediaRefId ?? ''];
  const seconds = plan.shots.map((x) => x.seconds);
  const from = Math.max(0, Math.min(...seconds) - 1);
  const to = Math.min(ref?.duration === undefined ? Infinity : ticksToSeconds(ref.duration), Math.max(...seconds) + 1 + ticksToSeconds(s.step));
  return analyse(s, { kind: 'person', itemId: item.id }, { type: 'person', source: plan.source, from, to, assets: ASSETS() });
}
/** Клип вытянули дальше, чем посчитан силуэт. */
export function silhouetteShort(s: EditorSession, item: Item, effect: Effect): boolean {
  const matte = s.doc.document.mediaRefs[String(effect.params.matte?.value ?? '')];
  if (!matte || matte.duration === undefined) return false;
  const plan = shotsOf(s, item, 0, item.duration - s.step);
  const from = Number(effect.params.from?.value ?? 0);
  return !!plan && plan.shots.some((x) => x.seconds < from - 0.05 || x.seconds > from + ticksToSeconds(matte.duration!) + 0.05);
}
/** Точки эффектов, которые можно привязать к трекингу. */
export const pointParams = (item: Item, def: (type: string) => { space?: string; params: Record<string, { type: string; wheel?: boolean }> } | null) =>
  item.effects.filter((e) => !isSoundEffect(e.type) && e.type !== 'cornerPin').flatMap((e) => Object.entries(def(e.type)?.params ?? {}).filter(([, p]) => p.type === 'point' && !p.wheel).map(([param]) => ({ effect: e, param })));
