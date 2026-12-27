import { FADE_SHAPES, formatTimecode, type FadeShape, type Item, type Key, type ProjectDoc, type Tick, type Transition } from '@editor/schema';
import {
  endOf, expand, setFade, setGain, setKeys, setSpeedCurve, updateTransition, moveItems, rollEdit, slideItems, slipItems, splitItems, stretchItems, trimItems, type Command,
} from '@editor/timeline';
import type { EditorSession } from '@/features/editor';
import { byTrack, itemAt, layout, RULER, type Row } from './geometry';
import { fadeY, gainAtY, gainNow, gainY } from './volume';
import { hasSpeed, speedAtY, speedNow, speedY, transitionAt } from './speed';

const EDGE = 8;
const SNAP = 8;
const START = 4;

type Point = { x: number; y: number };
export type Hit = { row: Row | null; item: Item | null; edge: 'start' | 'end' | null; at: Tick };

/** Что под курсором. Координаты от левого верхнего угла канваса. */
export function hitTest(s: EditorSession, p: Point, top: number): Hit {
  const { scale, scroll, trackSize } = s.state;
  const at = scroll + p.x * scale;
  const y = p.y - RULER + top;
  const row = p.y < RULER ? null : (layout(s.sequence, trackSize).rows.find((r) => y >= r.top && y < r.top + r.height) ?? null);
  if (!row) return { row, item: null, edge: null, at };
  const list = byTrack(s.sequence).get(row.track.id);
  let item = itemAt(list, at) ?? null;
  let edge: Hit['edge'] = null;
  const reach = EDGE * scale;
  if (item) {
    // На узком клипе края не должны занять его целиком.
    const zone = Math.min(reach, item.duration / 4);
    edge = at - item.start < zone ? 'start' : endOf(item) - at < zone ? 'end' : null;
  } else {
    const near = list?.find((i) => (i.start > at && i.start - at < reach / 2) || (endOf(i) <= at && at - endOf(i) < reach / 2));
    if (near) { item = near; edge = near.start > at ? 'start' : 'end'; }
  }
  return { row, item, edge, at };
}

export function cursorFor(s: EditorSession, h: Hit, y: number): string {
  const { tool } = s.state;
  if (!h.row) return 'default';
  if (tool === 'select' && !h.row.track.locked) {
    const t = transitionAt(s.sequence, h.row, h.at, y);
    if (t) return crossEdge(s, t, h.at) ? 'col-resize' : 'pointer';
    if (h.item && fadeHit(s, h.row, h.item, h.at, y)) return 'ew-resize';
    if (h.item && !s.state.speedLines && volumeHit(s, h.row, h.item, h.at, y)) return 'ns-resize';
    if (h.item && speedHit(s, h.row, h.item, h.at, y)) return 'ns-resize';
  }
  if (tool === 'razor') return h.item ? 'crosshair' : 'default';
  if (!h.item || h.row.track.locked) return tool === 'forward' ? 'e-resize' : 'default';
  if (['ripple', 'roll', 'rate'].includes(tool)) return h.edge ? 'col-resize' : 'default';
  if (tool === 'slip' || tool === 'slide') return 'ew-resize';
  return h.edge ? 'col-resize' : 'default';
}

/** Точки, к которым прилипает край: склейки, плейхед, вход и выход, маркеры. */
function snapPoints(s: EditorSession, skip: ReadonlySet<string>): Tick[] {
  const out: Tick[] = [0, s.frame];
  for (const i of Object.values(s.sequence.items)) if (!skip.has(i.id)) out.push(i.start, endOf(i));
  for (const m of Object.values(s.sequence.markers)) out.push(m.at);
  if (s.marks.in !== null) out.push(s.marks.in);
  if (s.marks.out !== null) out.push(s.marks.out);
  return [...new Set(out)].sort((a, b) => a - b);
}
export function nearest(points: Tick[], t: Tick, reach: Tick): Tick | null {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  const best = [points[lo - 1], points[lo]].filter((p) => p !== undefined).sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0];
  return best !== undefined && Math.abs(best - t) <= reach ? best : null;
}

const SAMPLE = 5;
/** Кадр шире 60 точек, и в руках один звук: дальше правим до сэмпла (AU-04). */
const isFine = (s: EditorSession, ids: string[]) => s.state.scale < s.step / 60 && ids.every((i) => s.sequence.tracks[s.sequence.items[i]!.trackId]?.kind === 'audio');

type Plan = { command: Command; args: Record<string, unknown> };
export type Gesture = {
  move(p: Point, e: PointerEvent): void;
  /** commit: false при Escape. */
  end(commit: boolean): void;
};

/** Перетаскивание с прилипанием: считает правку при каждом движении и сохраняет её один раз в конце. */
function editGesture(s: EditorSession, o: {
  from: Point;
  ids: string[];
  /** Точки клипа, которые могут прилипнуть. */
  anchors: Tick[];
  plan: (delta: Tick, p: Point, e: PointerEvent) => Plan;
  /** Правка умеет вставать на сэмпл, а не только на кадр. */
  fine?: boolean;
  /** Какой кадр показать в Program. */
  peek?: (doc: ProjectDoc, delta: Tick) => Tick | null;
  click?: () => void;
}): Gesture {
  const points = snapPoints(s, new Set(o.ids));
  const scroll = s.state.scroll;
  const returnTo = s.frame;
  let plan: Plan | null = null;
  let started = false;
  let peeked = false;
  return {
    move(p, e) {
      if (!started && Math.hypot(p.x - o.from.x, p.y - o.from.y) < START) return;
      started = true;
      const { scale } = s.state;
      let delta = (p.x - o.from.x) * scale + (s.state.scroll - scroll);
      if (s.state.snapping && !e.shiftKey) {
        let best: number | null = null;
        for (const a of o.anchors) {
          const to = nearest(points, a + delta, SNAP * scale);
          if (to !== null && (best === null || Math.abs(to - a - delta) < Math.abs(best))) best = to - a - delta;
        }
        if (best !== null) delta += best;
      }
      const step = o.fine ? SAMPLE : s.step;
      delta = Math.round(delta / step) * step;
      plan = o.plan(delta, p, e);
      const draft = s.preview(plan.command, plan.args as never);
      if (!draft) { plan = null; return; }
      const now = draft.sequences[s.state.sequenceId]!;
      const lead = now.items[o.ids[0]!];
      const was = s.sequence.items[o.ids[0]!];
      if (lead && was) {
        const moved = (lead.start - was.start) || (endOf(lead) - endOf(was)) || (was.sourceIn - lead.sourceIn);
        // Крупно считаем сэмплы, иначе кадры.
        const shift = Math.round(moved / step);
        s.ui.setState({ hint: { at: lead.start, text: `${shift > 0 ? '+' : ''}${shift}${o.fine ? ` / ${(moved / 240).toFixed(2)} ms` : ''}  ${formatTimecode(lead.start, now.fps)}  ${formatTimecode(lead.duration, now.fps)}` } });
      }
      const at = o.peek?.(draft, delta);
      if (at !== undefined && at !== null) { peeked = true; s.peek(draft, at); }
    },
    end(commit) {
      const done = plan;
      s.ui.setState({ draft: null, hint: null });
      if (!started) { if (commit) o.click?.(); }
      else if (commit && done) s.run(done.command, done.args as never);
      if (peeked) s.peek(null, returnTo);
    },
  };
}

export type Down = { p: Point; top: number; shift: boolean; ctrl: boolean; alt: boolean; setMarquee: (m: { x: number; y: number; w: number; h: number } | null) => void };

export function begin(s: EditorSession, d: Down): Gesture | null {
  const h = hitTest(s, d.p, d.top);
  const q = s.sequence;
  const { tool } = s.state;

  // Линейка: двигаем плейхед.
  if (d.p.y < RULER) {
    const move = (p: Point) => {
      let at = s.state.scroll + p.x * s.state.scale;
      if (s.state.snapping && d.shift) at = nearest(snapPoints(s, new Set()), at, SNAP * s.state.scale) ?? at;
      s.seek(at, 'program', false);
    };
    move(d.p);
    return { move, end: () => {} };
  }

  if (tool === 'forward') {
    const list = Object.values(q.items).filter((i) => endOf(i) > h.at && (!d.shift || i.trackId === h.row?.track.id));
    s.select(list.map((i) => i.id));
    if (!list.length) return null;
    return moving(s, d, list.map((i) => i.id));
  }

  const y = d.p.y - RULER + d.top;
  if (tool === 'select' && h.row) {
    const t = transitionAt(q, h.row, h.at, y);
    if (t) {
      s.selectTransition(t.id);
      return h.row.track.locked ? null : crossing(s, d, t, crossEdge(s, t, h.at));
    }
    if (h.item && !h.row.track.locked && h.item.audio) {
      const edge = fadeHit(s, h.row, h.item, h.at, y);
      if (edge) return fading(s, d, h.item, edge);
      if (!s.state.speedLines) {
        const hit = volumeHit(s, h.row, h.item, h.at, y);
        if (hit || (d.ctrl && s.state.volumeLines && s.state.selection.has(h.item.id))) return leveling(s, d, h.row, h.item, h.at, hit);
      }
    }
    const on = h.item && !h.row.track.locked ? speedHit(s, h.row, h.item, h.at, y) : null;
    if (on || (h.item && d.ctrl && s.state.speedLines && hasSpeed(h.item) && !h.row.track.locked)) return speeding(s, d, h.row, h.item!, h.at, on);
  }
  if (!h.item) return empty(s, d, h);
  if (h.row!.track.locked && tool !== 'select') return null;
  const { item } = h;
  const ids = d.alt ? [item.id] : expand(q, [item.id]);
  /** Связанные клипы, у которых тот же край. Остальные подрезать вместе нельзя. */
  const edgeOf = (i: Item, e: 'start' | 'end') => (e === 'start' ? i.start : endOf(i));
  const sameEdge = (e: 'start' | 'end') => [item.id, ...ids.filter((x) => x !== item.id && edgeOf(q.items[x]!, e) === edgeOf(item, e))];
  const { edge } = h;

  switch (tool) {
    case 'razor': {
      const at = s.state.snapping && !d.alt ? (nearest([s.frame], h.at, SNAP * s.state.scale) ?? h.at) : h.at;
      s.run(splitItems, { ids: d.shift ? Object.keys(q.items) : ids, at: s.snapFrame(at) });
      return null;
    }
    case 'slip':
      s.select(ids);
      return editGesture(s, {
        from: d.p, ids, anchors: [], plan: (delta) => ({ command: slipItems, args: { ids, delta } }),
        peek: (doc) => { const i = doc.sequences[s.state.sequenceId]!.items[item.id]!; return i.start; },
      });
    case 'slide':
      s.select(ids);
      return editGesture(s, { from: d.p, ids, anchors: [item.start, endOf(item)], plan: (delta) => ({ command: slideItems, args: { ids, delta } }) });
    case 'ripple':
    case 'rate':
    case 'roll': {
      if (!edge) return null;
      const at = edgeOf(item, edge);
      if (tool === 'roll') {
        const near = (byTrack(q).get(item.trackId) ?? []).find((i) => (edge === 'end' ? i.start === at : endOf(i) === at) && i.id !== item.id);
        if (near) {
          const pair = (i: Item, e: 'start' | 'end') => [i.id, ...(d.alt ? [] : expand(q, [i.id]).filter((x) => x !== i.id && edgeOf(q.items[x]!, e) === at))];
          const [left, right] = edge === 'end' ? [pair(item, 'end'), pair(near, 'start')] : [pair(near, 'end'), pair(item, 'start')];
          s.select([...left, ...right]);
          return editGesture(s, {
            from: d.p, ids: [right[0]!, ...left, ...right.slice(1)], anchors: [at], plan: (delta) => ({ command: rollEdit, args: { left, right, delta } }),
            peek: (doc) => doc.sequences[s.state.sequenceId]!.items[right[0]!]!.start,
          });
        }
      }
      return trimming(s, d, sameEdge(edge), edge, tool === 'ripple' ? 'ripple' : tool === 'rate' ? 'rate' : 'trim');
    }
    default: {
      const chosen = ids.every((x) => s.state.selection.has(x));
      if (d.shift || d.ctrl) {
        s.select(ids, 'toggle');
        return null;
      }
      if (!chosen) s.select(ids);
      if (h.row!.track.locked) return null;
      if (edge) return trimming(s, d, sameEdge(edge), edge, 'trim');
      return moving(s, d, d.alt ? ids : [...s.state.selection], () => s.select(ids));
    }
  }
}

function trimming(s: EditorSession, d: Down, ids: string[], edge: 'start' | 'end', how: 'trim' | 'ripple' | 'rate'): Gesture {
  const lead = s.sequence.items[ids[0]!]!;
  s.select(ids);
  const fine = how === 'trim' && isFine(s, ids);
  return editGesture(s, {
    from: d.p, ids, fine, anchors: [edge === 'start' ? lead.start : endOf(lead)],
    plan: (delta) => (how === 'rate' ? { command: stretchItems, args: { ids, edge, delta } } : { command: trimItems, args: { ids, edge, delta, ripple: how === 'ripple', fine } }),
    peek: (doc) => {
      const i = doc.sequences[s.state.sequenceId]!.items[ids[0]!]!;
      return edge === 'start' ? i.start : endOf(i) - s.step;
    },
  });
}

// ---------- переход: длина за края, место за середину ----------

function crossEdge(s: EditorSession, t: Transition, at: Tick): 'start' | 'end' | null {
  const zone = Math.min(EDGE * s.state.scale, t.duration / 4);
  return at - t.start < zone ? 'start' : t.start + t.duration - at < zone ? 'end' : null;
}
function crossing(s: EditorSession, d: Down, t: Transition, edge: 'start' | 'end' | null): Gesture {
  const cut = t.toItemId ? s.sequence.items[t.toItemId]!.start : t.start + t.duration;
  const free = !t.fromItemId || !t.toItemId;
  let args: { transitionId: string; start?: Tick; duration: Tick } | null = null;
  return {
    move(p) {
      if (!args && Math.abs(p.x - d.p.x) < START) return;
      const by = Math.round(((p.x - d.p.x) * s.state.scale) / s.step) * s.step;
      if (!edge && free) return;
      if (free) args = { transitionId: t.id, duration: Math.max(s.step, t.duration + (edge === 'end' ? by : -by)) };
      else if (edge === 'start') { const start = Math.min(cut, t.start + by); args = { transitionId: t.id, start, duration: Math.max(s.step, t.start + t.duration - start) }; }
      else if (edge === 'end') args = { transitionId: t.id, start: t.start, duration: Math.max(s.step, cut - t.start, t.duration + by) };
      else args = { transitionId: t.id, start: Math.min(cut, Math.max(cut - t.duration, t.start + by)), duration: t.duration };
      const next = s.preview(updateTransition, args)?.sequences[s.state.sequenceId]!.transitions[t.id];
      if (next) s.ui.setState({ hint: { at: next.start, text: formatTimecode(next.duration, s.sequence.fps) } });
    },
    end(commit) {
      s.ui.setState({ draft: null, hint: null });
      if (commit && args) s.run(updateTransition, args);
    },
  };
}

// ---------- кривая скорости на клипе ----------

type SpeedHit = { key: number | null };
/** Попали ли в точку кривой или в саму линию. */
function speedHit(s: EditorSession, row: Row, i: Item, at: Tick, y: number): SpeedHit | null {
  if (!s.state.speedLines || !hasSpeed(i) || !i.time.curve.keys?.length) return null;
  const near = i.time.curve.keys.findIndex((k) => Math.hypot((i.start + k.t - at) / s.state.scale, speedY(row, k.v) - y) < 8);
  if (near >= 0) return { key: near };
  return Math.abs(speedY(row, speedNow(i, at - i.start)) - y) < 5 ? { key: null } : null;
}
/** Ctrl и щелчок ставит точку, Alt и щелчок убирает, точка тянется, линия поднимается целым отрезком. */
function speeding(s: EditorSession, d: Down, row: Row, i: Item, at: Tick, on: SpeedHit | null): Gesture | null {
  const ids = [i.id, ...expand(s.sequence, [i.id]).filter((x) => x !== i.id && s.sequence.items[x]!.start === i.start)];
  if (!s.state.selection.has(i.id)) s.select(ids);
  let keys = [...(i.time.curve.keys ?? [])] as Key<number>[];
  let own = on?.key ?? null;
  const save = (k: Key<number>[]) => ({ ids, keys: k as never });
  if (d.alt && own !== null) {
    s.run(setSpeedCurve, save(keys.filter((_, n) => n !== own)));
    return null;
  }
  const from = d.p.y - RULER + d.top;
  let fresh = false;
  if (d.ctrl && own === null) {
    const t = Math.min(i.duration, Math.max(0, s.snapFrame(at - i.start)));
    keys = [...keys.filter((k) => k.t !== t), { t, v: Math.round(speedNow(i, t) * 100) / 100, interp: 'bezier' as const, out: { x: 0.42, y: 0 }, in: { x: 0.58, y: 1 } }].sort((a, b) => a.t - b.t);
    own = keys.findIndex((k) => k.t === t);
    fresh = true;
  }
  const next = own ?? keys.findIndex((k) => k.t > at - i.start);
  const moved = own !== null ? [own] : [next - 1, next < 0 ? keys.length - 1 : next].filter((n) => n >= 0);
  let result: Key<number>[] | null = fresh ? keys : null;
  return {
    move(p) {
      if (Math.hypot(p.x - d.p.x, p.y - d.p.y) < START && !result) return;
      const y = p.y - RULER + d.top;
      const by = own === null ? 0 : s.snapFrame((p.x - d.p.x) * s.state.scale);
      result = keys.map((k, n) => {
        if (!moved.includes(n)) return k;
        const v = own !== null ? speedAtY(row, y) : Math.min(100, Math.max(0.05, k.v * (speedAtY(row, y) || 0.05) / (speedAtY(row, from) || 0.05)));
        const [lo, hi] = [(keys[n - 1]?.t ?? -s.step) + s.step, (keys[n + 1]?.t ?? i.duration + s.step) - s.step];
        return { ...k, v: Math.round(v * 100) / 100, t: own === null ? k.t : Math.min(hi, Math.max(lo, k.t + by)) };
      });
      if (s.preview(setSpeedCurve, save(result))) s.ui.setState({ hint: { at: i.start + result[moved[0]!]!.t, text: `${Math.round(result[moved[0]!]!.v * 100)}%` } });
    },
    end(commit) {
      s.ui.setState({ draft: null, hint: null });
      if (commit && result) s.run(setSpeedCurve, save(result));
    },
  };
}

// ---------- затухания и громкость на клипе ----------

/** Ручки видны только у выбранного клипа, поэтому и ловим их только у него. */
function fadeHit(s: EditorSession, row: Row, i: Item, at: Tick, y: number): 'in' | 'out' | null {
  if (!i.audio || !s.state.selection.has(i.id) || Math.abs(y - fadeY(row)) > 8 || i.duration / s.state.scale < 24) return null;
  const near = (t: Tick) => Math.abs(at - t) / s.state.scale < 7;
  if (near(Math.max(i.start + 4 * s.state.scale, i.start + i.audio.fadeIn))) return 'in';
  return near(Math.min(endOf(i) - 4 * s.state.scale, endOf(i) - i.audio.fadeOut)) ? 'out' : null;
}
function fading(s: EditorSession, d: Down, i: Item, edge: 'in' | 'out'): Gesture {
  const was = edge === 'in' ? i.audio!.fadeIn : i.audio!.fadeOut;
  const ids = [...s.state.selection].filter((x) => s.sequence.items[x]?.audio);
  let args: { ids: string[]; edge: 'in' | 'out'; duration?: Tick; shape?: FadeShape } | null = null;
  return {
    move(p) {
      if (!args && Math.abs(p.x - d.p.x) < 2) return;
      const by = (p.x - d.p.x) * s.state.scale * (edge === 'in' ? 1 : -1);
      args = { ids, edge, duration: Math.max(0, s.snapFrame(was + by)) };
      const next = s.preview(setFade, args)?.sequences[s.state.sequenceId]!.items[i.id]?.audio;
      if (next) s.ui.setState({ hint: { at: edge === 'in' ? i.start : endOf(i), text: formatTimecode(edge === 'in' ? next.fadeIn : next.fadeOut, s.sequence.fps) } });
    },
    end(commit) {
      s.ui.setState({ draft: null, hint: null });
      if (!commit) return;
      if (args) s.run(setFade, args);
      else if (d.alt) {
        // Alt и щелчок по ручке: следующая форма кривой.
        const now = (edge === 'in' ? i.audio!.fadeInShape : i.audio!.fadeOutShape) ?? 'linear';
        s.run(setFade, { ids, edge, shape: FADE_SHAPES[(FADE_SHAPES.indexOf(now) + 1) % FADE_SHAPES.length]! });
      }
    },
  };
}

function volumeHit(s: EditorSession, row: Row, i: Item, at: Tick, y: number): { key: number | null } | null {
  if (!i.audio || !s.state.volumeLines || row.height < 40 || !s.state.selection.has(i.id)) return null;
  const near = i.audio.gain.keys?.findIndex((k) => Math.hypot((i.start + k.t - at) / s.state.scale, gainY(row, k.v) - y) < 7) ?? -1;
  if (near >= 0) return { key: near };
  return Math.abs(gainY(row, gainNow(i, at - i.start)) - y) < 4 ? { key: null } : null;
}
/** Линия тянется целиком или отрезком между точками. Ctrl и щелчок ставит точку, Alt и щелчок убирает. */
function leveling(s: EditorSession, d: Down, row: Row, i: Item, at: Tick, on: { key: number | null } | null): Gesture | null {
  const path = ['audio', 'gain'];
  let keys = [...(i.audio!.gain.keys ?? [])];
  let own = on?.key ?? null;
  const save = (k: typeof keys) => s.run(setKeys, { itemId: i.id, path, keys: k });
  if (d.alt && own !== null) { save(keys.filter((_, n) => n !== own)); return null; }
  let fresh = false;
  if (d.ctrl && own === null) {
    const t = Math.min(i.duration, Math.max(0, s.snapFrame(at - i.start)));
    keys = [...keys.filter((k) => k.t !== t), { t, v: gainNow(i, t), interp: 'linear' as const }].sort((a, b) => a.t - b.t);
    own = keys.findIndex((k) => k.t === t);
    fresh = true;
  }
  const from = d.p.y - RULER + d.top;
  const next = own ?? keys.findIndex((k) => k.t > at - i.start);
  const moved = own !== null ? [own] : !keys.length ? [] : [next - 1, next < 0 ? keys.length - 1 : next].filter((n) => n >= 0);
  let result: { keys: typeof keys } | { value: number } | null = fresh ? { keys } : null;
  const text = (g: number) => (g < 0.001 ? '−∞ дБ' : `${g >= 1 ? '+' : '−'}${Math.abs(20 * Math.log10(g)).toFixed(1)} дБ`);
  return {
    move(p) {
      if (!result && Math.hypot(p.x - d.p.x, p.y - d.p.y) < 2) return;
      const y = p.y - RULER + d.top;
      if (!keys.length) {
        const value = gainAtY(row, gainY(row, i.audio!.gain.value) + y - from);
        result = { value };
        if (s.preview(setGain, { ids: [i.id], gain: value })) s.ui.setState({ hint: { at: Math.max(i.start, at), text: text(value) } });
        return;
      }
      const by = own === null ? 0 : s.snapFrame(Math.abs(p.x - d.p.x) * s.state.scale) * Math.sign(p.x - d.p.x);
      const list = keys.map((k, n) => {
        if (!moved.includes(n)) return k;
        const [lo, hi] = [(keys[n - 1]?.t ?? -s.step) + s.step, (keys[n + 1]?.t ?? i.duration + s.step) - s.step];
        return { ...k, v: gainAtY(row, gainY(row, k.v) + y - from), t: own === null ? k.t : Math.min(hi, Math.max(lo, k.t + by)) };
      });
      result = { keys: list };
      if (s.preview(setKeys, { itemId: i.id, path, keys: list })) s.ui.setState({ hint: { at: i.start + list[moved[0]!]!.t, text: text(list[moved[0]!]!.v) } });
    },
    end(commit) {
      s.ui.setState({ draft: null, hint: null });
      if (!commit || !result) return;
      if ('keys' in result) save(result.keys);
      else s.run(setGain, { ids: [i.id], gain: result.value });
    },
  };
}

function moving(s: EditorSession, d: Down, ids: string[], click?: () => void): Gesture {
  const q = s.sequence;
  const items = ids.map((i) => q.items[i]!).filter((i) => !q.tracks[i.trackId]!.locked);
  if (!items.length) return { move: () => {}, end: () => {} };
  const anchors = [Math.min(...items.map((i) => i.start)), Math.max(...items.map(endOf))];
  const { rows } = layout(q, s.state.trackSize);
  const rowAt = (y: number) => rows.findIndex((r) => y - RULER + d.top < r.top + r.height);
  const from = rows[rowAt(d.p.y)];
  const fine = isFine(s, items.map((i) => i.id));
  return editGesture(s, {
    from: d.p, ids: items.map((i) => i.id), anchors, click, fine,
    plan: (delta, p, e) => {
      const to = rows[rowAt(p.y)];
      const lanes: { video?: number; audio?: number } = {};
      if (from && to && from.track.kind === to.track.kind && from.track.kind !== 'caption') {
        // Видеодорожки на экране идут снизу вверх, аудио сверху вниз.
        const order = q.trackOrder.filter((t) => q.tracks[t]!.kind === from.track.kind);
        lanes[from.track.kind] = order.indexOf(to.track.id) - order.indexOf(from.track.id);
      }
      return { command: moveItems, args: { ids: items.map((i) => i.id), delta, lanes, mode: e.ctrlKey || e.metaKey ? 'insert' : 'overwrite', fine } };
    },
  });
}

/** Пустое место: щелчок выбирает пробел, протягивание выделяет рамкой. */
function empty(s: EditorSession, d: Down, h: Hit): Gesture {
  const start = { t: h.at, y: d.p.y + d.top };
  const keep = d.shift || d.ctrl ? [...s.state.selection] : [];
  let dragged = false;
  if (!keep.length) s.select([]);
  return {
    move(p) {
      if (!dragged && Math.hypot(p.x - d.p.x, p.y - d.p.y) < START) return;
      dragged = true;
      const { scale, scroll, trackSize } = s.state;
      const now = scroll + p.x * scale;
      const [a, b] = [Math.min(start.t, now), Math.max(start.t, now)];
      const [y0, y1] = [Math.min(start.y, p.y + d.top) - RULER, Math.max(start.y, p.y + d.top) - RULER];
      const q = s.sequence;
      const inside = layout(q, trackSize).rows.filter((r) => r.top < y1 && r.top + r.height > y0);
      const hit = inside.flatMap((r) => (byTrack(q).get(r.track.id) ?? []).filter((i) => i.start < b && endOf(i) > a).map((i) => i.id));
      s.select([...keep, ...(d.alt ? hit : expand(q, hit))]);
      const x0 = (start.t - scroll) / scale;
      d.setMarquee({ x: Math.min(x0, p.x), y: Math.min(start.y - d.top, p.y), w: Math.abs(p.x - x0), h: Math.abs(p.y - start.y + d.top) });
    },
    end() {
      d.setMarquee(null);
      if (dragged || !h.row) return;
      const list = byTrack(s.sequence).get(h.row.track.id) ?? [];
      if (list.some((i) => i.start > h.at)) s.ui.setState({ gap: { trackId: h.row.track.id, at: h.at } });
    },
  };
}
