import { fadeAt, formatTimecode, frameDuration, type Asset, type Item, type ProjectDoc, type Sequence, type ShapeKind, type Tick, type Transition } from '@editor/schema';
import { endOf, isFrozen, keyTimes, sourceAt, usedOf } from '@editor/timeline';
import { fadeY, gainNow, gainY } from './volume';
import { crossBox, hasSpeed, speedNow, speedY } from './speed';
import type { EditorState, Marks } from '@/features/editor';
import { byTrack, firstVisible, RULER, rulerStep, type Row } from './geometry';
import type { MediaCache } from './media-cache';

const COLOR = {
  bg: '#191919', row: '#212121', rowOff: '#1b1b1b', ruler: '#232323', line: '#3a3a3a', tick: '#6b6b6b', text: '#e6e6e6', muted: '#a8a8a8',
  adjustment: '#6b5a86', title: '#7a4b5f', shape: '#6d5a36', caption: '#3f5f63', accent: '#f0a83c', bad: '#f08a7e',
  video: '#3e5266', image: '#57496a', audio: '#37574b', wave: '#8fc4ad', head: 'rgba(0,0,0,.45)',
};
export const MARKER_COLORS: Record<string, string> = { amber: '#f0a83c', red: '#f08a7e', green: '#7fc98f', blue: '#79aee0', violet: '#b79be0' };

export type Scene = {
  g: CanvasRenderingContext2D;
  width: number;
  height: number;
  rows: Row[];
  top: number;
  doc: ProjectDoc;
  sequence: Sequence;
  state: Pick<EditorState, 'scale' | 'scroll' | 'selection' | 'gap' | 'untargeted' | 'transition' | 'speedLines' | 'volumeLines'>;
  marks: Marks;
  offsets: Map<string, Tick>;
  assetOf: (refId: string | undefined) => Asset | undefined;
  posterOf: (refId: string | undefined) => string | undefined;
  offline: (refId: string | undefined) => boolean;
  cache: MediaCache;
  adjustmentName: string;
  transitionName: (type: string) => string;
  shapeName: (kind: ShapeKind) => string;
  drop: { at: Tick; row: Row | null } | null;
  marquee: { x: number; y: number; w: number; h: number } | null;
};

export function draw(s: Scene): void {
  const { g, width, height, state: { scale, scroll }, sequence: q } = s;
  const x = (t: Tick) => (t - scroll) / scale;
  const right = scroll + width * scale;
  g.fillStyle = COLOR.bg;
  g.fillRect(0, 0, width, height);
  g.textBaseline = 'middle';

  g.save();
  g.beginPath();
  g.rect(0, RULER, width, height - RULER);
  g.clip();
  g.translate(0, RULER - s.top);
  const tracks = byTrack(q);
  for (const row of s.rows) {
    if (row.top + row.height < s.top || row.top > s.top + height) continue;
    g.fillStyle = s.state.untargeted.has(row.track.id) ? COLOR.rowOff : COLOR.row;
    g.fillRect(0, row.top, width, row.height);
    const list = tracks.get(row.track.id) ?? [];
    for (let k = firstVisible(list, scroll); k < list.length && list[k]!.start < right; k++) clip(s, row, list[k]!, x);
    if (row.track.locked) hatch(g, 0, row.top, width, row.height, 'rgba(255,255,255,.07)');
    if (s.state.gap?.trackId === row.track.id) {
      const next = list[firstVisible(list, s.state.gap.at)];
      const prev = list[firstVisible(list, s.state.gap.at) - 1];
      if (next) {
        const from = prev ? endOf(prev) : 0;
        g.strokeStyle = COLOR.accent;
        g.setLineDash([4, 3]);
        g.strokeRect(x(from) + 1, row.top + 1.5, (next.start - from) / scale - 2, row.height - 3);
        g.setLineDash([]);
      }
    }
  }
  for (const c of Object.values(s.sequence.transitions)) {
    if (c.start + c.duration < s.state.scroll || c.start > right) continue;
    const row = s.rows.find((r) => r.track.id === c.trackId);
    if (row) crossing(s, row, c, x);
  }
  if (s.drop?.row) {
    g.fillStyle = 'rgba(240,168,60,.18)';
    g.fillRect(x(s.drop.at), s.drop.row.top, width, s.drop.row.height);
  }
  g.restore();

  if (s.marks.in !== null || s.marks.out !== null) {
    const a = s.marks.in === null ? 0 : x(s.marks.in);
    const b = s.marks.out === null ? width : x(s.marks.out);
    g.fillStyle = 'rgba(255,255,255,.06)';
    g.fillRect(a, RULER, b - a, height - RULER);
  }
  ruler(s, x, right);
  if (s.drop) {
    g.fillStyle = COLOR.accent;
    g.fillRect(x(s.drop.at) - 1, 0, 2, height);
  }
  if (s.marquee) {
    const m = s.marquee;
    g.fillStyle = 'rgba(240,168,60,.12)';
    g.strokeStyle = COLOR.accent;
    g.fillRect(m.x, m.y, m.w, m.h);
    g.strokeRect(m.x + 0.5, m.y + 0.5, m.w, m.h);
  }
}

function ruler(s: Scene, x: (t: Tick) => number, right: Tick): void {
  const { g, width, sequence: q, state: { scale, scroll } } = s;
  g.fillStyle = COLOR.ruler;
  g.fillRect(0, 0, width, RULER);
  if (s.marks.in !== null || s.marks.out !== null) {
    const a = s.marks.in === null ? 0 : x(s.marks.in);
    const b = s.marks.out === null ? width : x(s.marks.out);
    g.fillStyle = 'rgba(240,168,60,.35)';
    g.fillRect(a, RULER - 6, b - a, 6);
  }
  const frame = frameDuration(q.fps);
  const { major, minor, fine } = rulerStep(scale, frame, q.fps.num / q.fps.den);
  g.font = '11px system-ui, sans-serif';
  g.textAlign = 'left';
  for (let t = Math.floor(scroll / minor) * minor; t < right; t += minor) {
    const main = Math.round(t / minor) % Math.round(major / minor) === 0;
    const at = Math.round(x(t));
    g.fillStyle = main ? COLOR.tick : COLOR.line;
    g.fillRect(at, main ? 14 : 22, 1, RULER - (main ? 14 : 22));
    if (main) {
      g.fillStyle = COLOR.muted;
      g.fillText(fine ? (t / 240_000).toFixed(5) : formatTimecode(t, q.fps), at + 4, 9);
    }
  }
  for (const m of Object.values(q.markers)) {
    if (m.at + m.duration < scroll || m.at > right) continue;
    const at = Math.round(x(m.at));
    g.fillStyle = MARKER_COLORS[m.color] ?? COLOR.accent;
    // Удары стоят часто: вместо флажка короткая черта.
    if (m.kind === 'beat') { g.fillRect(at, 17, 2, 10); continue; }
    if (m.duration) g.fillRect(at, 16, m.duration / scale, 4);
    g.beginPath();
    g.moveTo(at - 5, 13);
    g.lineTo(at + 5, 13);
    g.lineTo(at + 5, 20);
    g.lineTo(at, 26);
    g.lineTo(at - 5, 20);
    g.fill();
  }
  g.fillStyle = COLOR.line;
  g.fillRect(0, RULER - 1, width, 1);
}

function hatch(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  g.strokeStyle = color;
  g.beginPath();
  for (let i = Math.floor((x - h) / 10) * 10; i < x + w; i += 10) {
    g.moveTo(i, y + h);
    g.lineTo(i + h, y);
  }
  g.stroke();
  g.restore();
}

const drawnColor = (i: Item): string | undefined => (i.text ? COLOR.title : i.shape ? COLOR.shape : i.caption ? COLOR.caption : undefined);

function clip(s: Scene, row: Row, i: Item, x: (t: Tick) => number): void {
  const { g, width, state: { scale, selection } } = s;
  const left = x(i.start);
  const w = i.duration / scale;
  const y = row.top;
  const h = row.height;
  const ref = i.mediaRefId ? s.doc.mediaRefs[i.mediaRefId] : undefined;
  const sound = row.track.kind === 'audio';
  const chosen = selection.has(i.id);
  const a = Math.max(-2, left);
  const b = Math.min(width + 2, left + w);

  // Мелкие клипы при сильном отдалении: только цвет, иначе тысячи подписей тормозят прокрутку.
  if (w < 4) {
    g.fillStyle = chosen ? COLOR.accent : sound ? COLOR.audio : drawnColor(i) ?? COLOR.video;
    g.fillRect(left, y, Math.max(1, w - 0.5), h);
    return;
  }
  g.save();
  g.beginPath();
  g.rect(a, y, b - a - 1, h);
  g.clip();
  if (!i.enabled) g.globalAlpha = 0.4;
  g.fillStyle = sound ? COLOR.audio : i.kind === 'adjustment' ? COLOR.adjustment : drawnColor(i) ?? (ref?.kind === 'image' ? COLOR.image : COLOR.video);
  g.fillRect(a, y, b - a, h);

  const asset = s.assetOf(i.mediaRefId);
  const label = h >= 40 ? 17 : h;
  if (sound) wave(s, i, asset, a, b, y + (h >= 40 ? 17 : 0), h - (h >= 40 ? 17 : 0), x);
  else if (h >= 40 && !drawnColor(i)) frames(s, i, asset, left, a, b, y + label, h - label);

  if (w > 24) {
    if (h < 40) { g.fillStyle = COLOR.head; g.fillRect(a, y, b - a, 0); }
    g.font = '12px system-ui, sans-serif';
    g.textAlign = 'left';
    g.fillStyle = COLOR.text;
    const average = usedOf(i) / i.duration;
    const speed = i.kind !== 'media' || ref?.kind === 'image' ? '' : isFrozen(i) ? 'II  ' : `${i.time.reverse ? '◀  ' : ''}${i.time.curve.keys?.length ? '~' : ''}${Math.abs(average - 1) > 0.002 || i.time.curve.keys?.length ? `${Math.round(average * 1000) / 10}%  ` : ''}`;
    const fx = !sound && i.effects.some((e) => e.enabled) ? 'fx  ' : '';
    g.fillText(fx + speed + (i.kind === 'adjustment' ? s.adjustmentName : i.shape ? s.shapeName(i.shape.kind) : (i.text?.content ?? i.caption?.content ?? ref?.name ?? '').replace(/\s+/g, ' ').slice(0, 300)), Math.max(left, 0) + 6, y + label / 2 + 0.5);
    const off = s.offsets.get(i.id);
    if (off) {
      const frame = Math.round(off / frameDuration(s.sequence.fps));
      const text = frame ? `${frame > 0 ? '+' : ''}${frame}` : '±0';
      const tw = g.measureText(text).width + 8;
      g.fillStyle = COLOR.bad;
      g.fillRect(b - tw - 3, y + 2, tw, 14);
      g.fillStyle = '#2a0f0b';
      g.fillText(text, b - tw + 1, y + 9.5);
    }
  }
  if (chosen && w > 40) {
    // Ключи выбранного клипа: ромбики вдоль нижнего края.
    g.fillStyle = COLOR.text;
    for (const t of new Set(keyTimes(i))) {
      const at = x(i.start + t);
      if (t < 0 || t > i.duration || at < a - 5 || at > b + 5) continue;
      g.beginPath();
      g.moveTo(at, y + h - 10);
      g.lineTo(at + 4, y + h - 6);
      g.lineTo(at, y + h - 2);
      g.lineTo(at - 4, y + h - 6);
      g.fill();
    }
  }
  if (sound && i.audio && h >= 28 && w > 16) loudness(s, row, i, a, b, x, chosen);
  if (s.state.speedLines && hasSpeed(i) && w > 16) speedLine(s, row, i, a, b, x);
  if (i.mediaRefId && s.offline(i.mediaRefId)) hatch(g, a, y, b - a, h, 'rgba(240,138,126,.55)');
  g.restore();
  if (chosen) {
    g.strokeStyle = COLOR.accent;
    g.lineWidth = 2;
    g.strokeRect(left + 1, y + 1, w - 3, h - 2);
    g.lineWidth = 1;
  }
}

function crossing(s: Scene, row: Row, c: Transition, x: (t: Tick) => number): void {
  const { g } = s;
  const box = crossBox(row);
  const [left, w] = [x(c.start) + 0.5, Math.max(3, c.duration / s.state.scale - 1)];
  const chosen = s.state.transition === c.id;
  g.fillStyle = chosen ? 'rgba(240,168,60,.85)' : 'rgba(214,202,232,.78)';
  g.fillRect(left, box.top, w, box.height);
  g.strokeStyle = chosen ? COLOR.accent : 'rgba(40,30,60,.8)';
  g.beginPath();
  g.moveTo(left, box.top + box.height);
  g.lineTo(left + w, box.top);
  g.stroke();
  g.strokeRect(left, box.top + 0.5, w, box.height - 1);
  const name = s.transitionName(c.type);
  g.font = '11px system-ui, sans-serif';
  if (w > 40) {
    g.save();
    g.beginPath();
    g.rect(left, box.top, w, box.height);
    g.clip();
    g.textAlign = 'left';
    g.fillStyle = '#231a33';
    g.fillText(name, Math.max(left, 0) + 5, box.top + box.height / 2 + 0.5);
    g.restore();
  }
}

/** Затухания и линия громкости (AU-01, AU-02). */
function loudness(s: Scene, row: Row, i: Item, a: number, b: number, x: (t: Tick) => number, chosen: boolean): void {
  const { g, state: { scale } } = s;
  const audio = i.audio!;
  const [top, bottom] = [fadeY(row) - 4, row.top + row.height];
  for (const [length, shape, out] of [[audio.fadeIn, audio.fadeInShape, false], [audio.fadeOut, audio.fadeOutShape, true]] as const) {
    if (!length) continue;
    const from = out ? x(i.start + i.duration) : x(i.start);
    const w = (length / scale) * (out ? -1 : 1);
    g.beginPath();
    g.moveTo(from, top);
    for (let k = 0; k <= 16; k++) g.lineTo(from + (w * k) / 16, bottom - fadeAt(shape, k / 16) * (bottom - top));
    g.closePath();
    g.fillStyle = 'rgba(15,25,20,.55)';
    g.fill();
    g.strokeStyle = 'rgba(230,240,235,.7)';
    g.stroke();
  }
  if (chosen) {
    g.fillStyle = COLOR.text;
    for (const at of [x(i.start + audio.fadeIn), x(i.start + i.duration - audio.fadeOut)]) g.fillRect(Math.min(b - 8, Math.max(a + 1, at - 3.5)), top, 7, 7);
  }
  if (!s.state.volumeLines || row.height < 40) return;
  g.strokeStyle = chosen ? '#ffe08a' : 'rgba(255,224,138,.45)';
  g.lineWidth = chosen ? 1.5 : 1;
  g.beginPath();
  if (!audio.gain.keys?.length) { g.moveTo(a, gainY(row, audio.gain.value)); g.lineTo(b, gainY(row, audio.gain.value)); }
  else for (let px = Math.floor(a); px <= b; px += 2) g.lineTo(px, gainY(row, gainNow(i, Math.min(i.duration, Math.max(0, (px - x(i.start)) * scale)))));
  g.stroke();
  g.lineWidth = 1;
  if (!chosen) return;
  g.fillStyle = '#ffe08a';
  for (const k of audio.gain.keys ?? []) {
    const at = x(i.start + k.t);
    if (k.t < 0 || k.t > i.duration || at < a - 5 || at > b + 5) continue;
    g.beginPath();
    g.arc(at, gainY(row, k.v), 4, 0, 7);
    g.fill();
  }
}

/** Кривая скорости прямо на клипе (CL-05). */
function speedLine(s: Scene, row: Row, i: Item, a: number, b: number, x: (t: Tick) => number): void {
  const { g, state: { scale } } = s;
  g.strokeStyle = 'rgba(255,255,255,.25)';
  g.beginPath();
  g.moveTo(a, speedY(row, 1));
  g.lineTo(b, speedY(row, 1));
  g.stroke();
  g.strokeStyle = '#ffe08a';
  g.lineWidth = 1.5;
  g.beginPath();
  for (let px = Math.floor(a); px <= b; px += 2) g.lineTo(px, speedY(row, speedNow(i, Math.min(i.duration, Math.max(0, (px - x(i.start)) * scale)))));
  g.stroke();
  g.lineWidth = 1;
  g.fillStyle = '#ffe08a';
  for (const k of i.time.curve.keys ?? []) {
    const at = x(i.start + k.t);
    if (k.t < 0 || k.t > i.duration || at < a - 5 || at > b + 5) continue;
    g.beginPath();
    g.arc(at, speedY(row, k.v), 4, 0, 7);
    g.fill();
  }
}

/** Кадры вдоль клипа. Каждый взят из того места исходника, над которым стоит. */
function frames(s: Scene, i: Item, asset: Asset | undefined, left: number, a: number, b: number, y: number, h: number): void {
  const { g, state: { scale } } = s;
  const ref = i.mediaRefId ? s.doc.mediaRefs[i.mediaRefId] : undefined;
  const img = s.cache.image(asset, ref, s.posterOf(i.mediaRefId));
  if (!img) return;
  const sp = asset?.sprite;
  const [cw, ch] = sp ? [img.naturalWidth / sp.columns, img.naturalHeight / sp.rows] : [img.naturalWidth, img.naturalHeight];
  const w = (cw / ch) * h;
  if (!(w > 1)) return;
  const total = asset?.meta?.duration ?? ref?.duration ?? 0;
  for (let k = Math.max(0, Math.floor((a - left) / w)); left + k * w < b; k++) {
    let cell = 0;
    if (sp && total) cell = Math.min(sp.count - 1, Math.max(0, Math.floor((sourceAt(i, i.start + Math.min(i.duration, k * w * scale)) / total) * sp.count)));
    g.drawImage(img, sp ? (cell % sp.columns) * cw : 0, sp ? Math.floor(cell / sp.columns) * ch : 0, cw, ch, left + k * w, y, w, h);
  }
}

/** Очень крупно: настоящие сэмплы линией, с точками, когда они уже видны по отдельности (AU-04). */
function samplesOf(s: Scene, i: Item, a: number, b: number, y: number, h: number, x: (t: Tick) => number): boolean {
  const { g, state: { scale } } = s;
  const rate = usedOf(i) / i.duration;
  if (!i.mediaRefId || (scale * rate) / 5 > 60) return false;
  const middle = y + h / 2;
  const start = x(i.start);
  const dots = 5 / (scale * rate) >= 6;
  const from = Math.max(0, (a - start) * scale);
  const to = Math.min(i.duration, (b - start) * scale);
  const step = Math.max(5 / rate, scale / 4);
  g.strokeStyle = COLOR.wave;
  g.fillStyle = COLOR.wave;
  g.beginPath();
  let first = true;
  const spots: [number, number][] = [];
  for (let t = Math.floor(from / step) * step; t <= to + step; t += step) {
    const n = Math.round(sourceAt(i, i.start + Math.min(i.duration, Math.max(0, t))) / 5);
    const v = s.cache.sample(i.mediaRefId, n);
    if (v === null) return false;
    const [px, py] = [start + t / scale, Math.min(y + h, Math.max(y, middle - v * gainNow(i, Math.min(i.duration, Math.max(0, t))) * (h / 2)))];
    if (first) g.moveTo(px, py); else g.lineTo(px, py);
    first = false;
    if (dots) spots.push([px, py]);
  }
  g.stroke();
  for (const [px, py] of spots) g.fillRect(px - 1.5, py - 1.5, 3, 3);
  return true;
}

function wave(s: Scene, i: Item, asset: Asset | undefined, a: number, b: number, y: number, h: number, x: (t: Tick) => number): void {
  const { g, state: { scale } } = s;
  if (samplesOf(s, i, a, b, y, h, x)) return;
  const w = s.cache.wave(asset);
  const middle = y + h / 2;
  if (!w) {
    g.fillStyle = 'rgba(143,196,173,.35)';
    g.fillRect(a, middle, b - a, 1);
    return;
  }
  // Сэмплов исходника в одном пикселе: 240 000 тиков в секунде.
  const rate = w.sampleRate / 240_000;
  const perPixel = Math.max(1e-3, (scale * usedOf(i) * rate) / i.duration);
  const level = w.levels.findLast((l) => l.samplesPerBucket <= perPixel) ?? w.levels[0]!;
  const steady = !i.audio?.gain.keys?.length;
  const flat = ((i.audio?.gain.value ?? 1) * h) / 2 / 32768;
  const start = x(i.start);
  g.fillStyle = COLOR.wave;
  g.beginPath();
  for (let px = Math.floor(a); px < b; px++) {
    const [p, q] = [sourceAt(i, i.start + (px - start) * scale) * rate, sourceAt(i, i.start + (px + 1 - start) * scale) * rate];
    const sample = Math.min(p, q);
    const span = Math.abs(q - p);
    const from = Math.max(0, Math.floor(sample / level.samplesPerBucket));
    const to = Math.min(level.count, Math.max(from + 1, Math.ceil((sample + span) / level.samplesPerBucket)));
    let min = 0;
    let max = 0;
    for (let k = from; k < to; k++) {
      min = Math.min(min, level.data[k * 3]!);
      max = Math.max(max, level.data[k * 3 + 1]!);
    }
    const gain = steady ? flat : (gainNow(i, Math.min(i.duration, Math.max(0, (px - start) * scale))) * h) / 2 / 32768;
    const top = Math.max(y, middle - max * gain);
    g.rect(px, top, 1, Math.max(1, Math.min(y + h, middle - min * gain) - top));
  }
  g.fill();
}
