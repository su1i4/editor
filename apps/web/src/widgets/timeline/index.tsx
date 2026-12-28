'use client';

import { isSoundEffect, FRAME_RATE_KEYS, PRESET_KEYS, transitionDef, type Tick, type Track, type TransitionType } from '@editor/schema';
import { addSequence, addTrack, cutsOf, markersToChapters, markersToCsv, nearestCut, removeSequence, removeTrack, renameSequence, sequenceEnd, syncOffsets, updateTrack } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useAiHidden } from '@/entities/assistant';
import { ShotsDialog } from '../assistant/shots-dialog';
import { clipsOnBeats, copySequence, DRAG, duplicateSequence, pasteSequence, DRAG_EFFECT, DRAG_TRANSITION, isSound, transitionPrefs, Icon, IconButton, TOOLS, useEditor, useEditorState, useSequence, type Tool } from '@/features/editor';
import { useUploads } from '@/features/upload';
import { Button, Dialog, Menu, SelectField, TextField } from '@/shared/ui';
import { draw } from './draw';
import { begin, cursorFor, hitTest, nearest, type Gesture } from './gestures';
import { HEADER, layout, RULER, type Row } from './geometry';
import { MeterStrip } from './meter';
import { MediaCache } from './media-cache';
import { transitionAt } from './speed';

const TOOL_ICON: Record<Tool, string> = {
  select: 'M4 1.500 13 9H8.500l2 4.500-2 1-2-4.500L4 13z', forward: 'M2 3h2v10H2zM6 7h5V4l4 4-4 4V9H6z',
  ripple: 'M7 2h2v12H7zM2 5h3v6H2zM11 7h2V5l3 3-3 3V9h-2z', roll: 'M7 2h2v12H7zM5 5v2H3V5L0 8l3 3V9h2v2zM11 5v2h2V5l3 3-3 3V9h-2z',
  rate: 'M2 4h12v2H2zm0 6h12v2H2zM8 1v3H7V1zm1 11v3H8v-3z', razor: 'M3 2h10v6H9v6H7V8H3zm2 2v2h6V4z',
  slip: 'M1 3h1.500v10H1zM13.500 3H15v10h-1.500zM5 5v2h6V5l3 3-3 3V9H5v2L2 8z', slide: 'M5 3h6v10H5zM3 5v6L0 8zM13 5v6l3-3z',
};
const TOOL_KEY: Record<Tool, string> = { select: 'KeyV', forward: 'KeyA', ripple: 'KeyB', roll: 'KeyN', rate: 'KeyR', razor: 'KeyC', slip: 'KeyY', slide: 'KeyU' };

export function Timeline({ workspaceId }: { workspaceId: string }) {
  const [shots, setShots] = useState<'frame' | 'cuts' | null>(null);
  const hidden = useAiHidden(workspaceId);
  const t = useTranslations('editor');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const focus = useEditorState((x) => x.focus);
  const tool = useEditorState((x) => x.tool);
  const snapping = useEditorState((x) => x.snapping);
  const trackSize = useEditorState((x) => x.trackSize);
  const readOnly = s.doc.readOnly;

  return (
    <section
      data-panel="timeline" tabIndex={-1} aria-label={t('timeline')} onPointerDownCapture={() => s.ui.setState({ focus: 'timeline' })}
      className={`flex h-full min-h-0 min-w-0 flex-col bg-panel outline-none ${focus === 'timeline' ? 'shadow-[inset_0_2px_0_var(--color-accent)]' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-x-1 px-2 pt-1.5 pb-1">
        {TOOLS.map((x) => (
          <IconButton key={x} label={t(`tools.${x}`)} hot={TOOL_KEY[x]} on={x === tool} onClick={() => s.ui.setState({ tool: x })}><Icon d={TOOL_ICON[x]} /></IconButton>
        ))}
        <span className="mx-1 h-5 w-px bg-line" />
        <IconButton label={t('keys.snap')} hot="KeyS" on={snapping} onClick={() => s.ui.setState({ snapping: !snapping })}><Icon d="M3 2h3v6a2 2 0 0 0 4 0V2h3v6A5 5 0 0 1 3 8zm0 2h3V3H3zm7 0h3V3h-3z" /></IconButton>
        <Tabs workspaceId={workspaceId} readOnly={readOnly} onFrame={() => setShots('frame')} />
        <select aria-label={t('trackSize')} title={t('trackSize')} value={trackSize} onChange={(e) => s.ui.setState({ trackSize: e.target.value as typeof trackSize })} className="ml-auto h-8 rounded bg-raised px-1.5 text-sm">
          {(['small', 'medium', 'large'] as const).map((v) => <option key={v} value={v}>{t(`sizes.${v}`)}</option>)}
        </select>
        <IconButton label={t('keys.zoomOut')} hot="Minus" onClick={() => s.zoom(1.5)}>−</IconButton>
        <IconButton label={t('keys.zoomIn')} hot="Equal" onClick={() => s.zoom(1 / 1.5)}>+</IconButton>
        <IconButton label={t('keys.fit')} hot="Backslash" onClick={() => s.fit()}><Icon d="M1 3h1.500v10H1zM13.500 3H15v10h-1.500zM6 5v2h4V5l3 3-3 3V9H6v2L3 8z" /></IconButton>
        <Menu label={t('timelineMenu')} items={[
          ...(readOnly ? [] : [
            ...(hidden ? [] : [{ label: t('findCuts'), onSelect: () => setShots('cuts') }]),
            { label: t('addVideo'), onSelect: () => void s.run(addTrack, { kind: 'video' }) },
            { label: t('addAudio'), onSelect: () => void s.run(addTrack, { kind: 'audio' }) },
            { label: t('keys.transition'), onSelect: () => s.applyTransition(transitionPrefs().video) },
            { label: t('keys.freeze'), onSelect: () => s.freeze() },
            { label: t('freezeRest'), onSelect: () => s.freeze(true) },
            { label: t('keys.speedLines'), onSelect: () => s.ui.setState((x) => ({ speedLines: !x.speedLines })) },
            { label: t('keys.volumeLines'), onSelect: () => s.ui.setState((x) => ({ volumeLines: !x.volumeLines })) },
            { label: t('addAdjustment'), onSelect: () => s.addAdjustment() },
            ...[1, 2, 4].map((n) => ({ label: t(`onBeats.${n}`), onSelect: () => clipsOnBeats(s, n) })),
            { label: t('closeGaps'), onSelect: () => s.closeAllGaps() },
          ]),
          { label: t('exportCsv'), onSelect: () => save(`${sequence.name}.csv`, `\ufeff${markersToCsv(sequence)}`, 'text/csv') },
          { label: t('exportChapters'), onSelect: () => { const text = markersToChapters(sequence, t('intro')); if (text) save(`${sequence.name}.txt`, text, 'text/plain'); else s.inform('noChapters'); } },
          { label: t('keys.keys'), onSelect: () => s.ui.setState({ dialog: { kind: 'keys' } }) },
        ]} />
      </div>
      <div className="flex min-h-0 flex-1"><Lanes key={doc.sequenceOrder.join()} readOnly={readOnly} /><MeterStrip /></div>
      <ShotsDialog kind={shots} workspaceId={workspaceId} onClose={() => setShots(null)} />
    </section>
  );
}

function save(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name.replace(/[\\/:*?"<>|]/g, '_') });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function Lanes({ readOnly }: { readOnly: boolean }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const look = useTranslations('look');
  const titles = useTranslations('titles');
  const canvas = useRef<HTMLCanvasElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const top = useRef(0);
  const headers = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 800, height: 200 });
  const marquee = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const dropAt = useRef<{ at: Tick; row: Row | null } | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const trackSize = useEditorState((x) => x.trackSize);
  const hint = useEditorState((x) => x.hint);
  const uploads = useUploads((x) => x.items);
  const { rows, height } = useMemo(() => layout(sequence, trackSize), [sequence, trackSize]);
  const offsets = useMemo(() => syncOffsets(sequence), [sequence]);
  const queued = useRef(0);
  const [cache] = useState(() => new MediaCache(() => redraw.current(), async (id, from, count) => (await s.program?.mixer.peek(id, from, count)) ?? null));
  const redraw = useRef<() => void>(() => {});

  const paint = () => {
    queued.current = 0;
    const c = canvas.current;
    if (!c) return;
    const k = devicePixelRatio || 1;
    const [w, h] = [Math.round(box.width * k), Math.round(box.height * k)];
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext('2d', { alpha: false })!;
    g.setTransform(k, 0, 0, k, 0, 0);
    const refOf = (id: string | undefined) => (id ? doc.mediaRefs[id] : undefined);
    draw({
      g, width: box.width, height: box.height, rows, top: top.current, doc, sequence, state: s.state, marks: s.marks, offsets, cache,
      assetOf: (id) => s.assetOf(refOf(id)),
      posterOf: (id) => (id ? uploads[id]?.info.poster : undefined),
      offline: (id) => { const r = refOf(id); return !r || (!s.localFile(r.id) && !s.assetOf(r)?.urls); },
      drop: dropAt.current, marquee: marquee.current, adjustmentName: t('adjustment'), shapeName: (k) => titles(`kinds.${k}`), transitionName: (type) => (transitionDef(type) ? look(`transitions.${type as TransitionType}`) : type),
    });
    if (bar.current) {
      const end = Math.max(sequenceEnd(sequence) * 1.1, s.state.scroll + box.width * s.state.scale);
      bar.current.style.left = `${(s.state.scroll / end) * 100}%`;
      bar.current.style.width = `${Math.max(2, ((box.width * s.state.scale) / end) * 100)}%`;
    }
  };
  const latest = useRef(paint);
  latest.current = paint;
  redraw.current = useCallback(() => { queued.current ||= requestAnimationFrame(() => latest.current()); }, []);

  // Прокрутка, масштаб и выделение меняются часто: перерисовываем канвас, не трогая React.
  useEffect(() => s.ui.subscribe(() => redraw.current()), [s]);
  useEffect(() => { redraw.current(); });
  useEffect(() => {
    const timer = setInterval(() => redraw.current(), 2000); // статусы файлов приходят мимо этого компонента
    return () => clearInterval(timer);
  }, []);

  useLayoutEffect(() => {
    const el = area.current!;
    const o = new ResizeObserver(() => {
      s.viewport = el.clientWidth;
      setBox({ width: el.clientWidth, height: el.clientHeight });
    });
    o.observe(el);
    return () => o.disconnect();
  }, [s]);

  // Плейхед живёт отдельной полоской поверх канваса.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const { scale, scroll } = s.state;
      const at = s.program?.playing ? s.playhead : s.frame;
      const x = (at - scroll) / scale;
      if (s.program?.playing && !gesture.current && (x > s.viewport || x < 0)) s.ui.setState({ scroll: at });
      if (line.current) {
        line.current.style.transform = `translateX(${x}px)`;
        line.current.style.visibility = x < 0 || x > s.viewport ? 'hidden' : 'visible';
      }
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [s]);

  const scrollTo = useCallback((y: number) => {
    top.current = Math.max(0, Math.min(y, height - (area.current!.clientHeight - RULER)));
    if (headers.current) headers.current.style.transform = `translateY(${-top.current}px)`;
    redraw.current();
  }, [height]);
  useEffect(() => scrollTo(top.current), [scrollTo, box.height]);

  useEffect(() => {
    const el = area.current!.parentElement!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const { scale, scroll } = s.state;
      const unit = e.deltaMode === 1 ? 24 : 1;
      if (e.ctrlKey || e.metaKey || e.altKey) {
        const x = e.clientX - area.current!.getBoundingClientRect().left;
        s.zoom(Math.exp(e.deltaY * unit * 0.004), scroll + x * scale);
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        s.ui.setState({ scroll: Math.max(0, scroll + (e.deltaX || e.deltaY) * unit * scale) });
      } else if (height > el.clientHeight - RULER) scrollTo(top.current + e.deltaY * unit);
      else s.ui.setState({ scroll: Math.max(0, scroll + e.deltaY * unit * scale) });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [height, s, scrollTo]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = area.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const finish = (commit: boolean) => {
    const g = gesture.current;
    gesture.current = null;
    g?.end(commit);
    redraw.current();
  };
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && gesture.current) finish(false); };
    addEventListener('keydown', esc, true);
    return () => removeEventListener('keydown', esc, true);
  });

  /** Склейка, к которой ближе всего несут переход. */
  const cutUnder = (e: React.DragEvent) => {
    const h = hitTest(s, local(e), top.current);
    const cut = h.row && !h.row.track.locked ? nearestCut(sequence, h.row.track.id, h.at) : null;
    if (cut && Math.abs(cut.at - h.at) < 40 * s.state.scale) return cut;
    const i = h.item;
    if (!i || !h.row || h.row.track.locked) return null;
    const start = h.at - i.start < i.duration / 2;
    return cutsOf(sequence, [i.id], { open: true }).find((c) => c.at === (start ? i.start : i.start + i.duration)) ?? null;
  };

  const drag = (e: React.DragEvent) => {
    const effect = e.dataTransfer.types.includes(DRAG_EFFECT);
    if (!readOnly && e.dataTransfer.types.includes(DRAG_TRANSITION)) {
      const cut = cutUnder(e);
      if (cut) e.preventDefault();
      s.ui.setState({ hint: cut ? { at: cut.at, text: '⋈' } : null });
      return;
    }
    if (readOnly || (!effect && !e.dataTransfer.types.includes(DRAG))) return;
    e.preventDefault();
    const h = hitTest(s, local(e), top.current);
    // Эффект ложится на клип под курсором, его и подсвечиваем.
    if (effect) return void (h.item && h.row && h.row.track.kind !== 'caption' && !s.state.selection.has(h.item.id) && s.ui.setState({ selection: new Set([h.item.id]) }));
    let at = h.at;
    if (s.state.snapping) {
      const points = Object.values(s.sequence.items).flatMap((i) => [i.start, i.start + i.duration]).concat(0, s.frame).sort((a, b) => a - b);
      at = nearest(points, at, 10 * s.state.scale) ?? at;
    }
    dropAt.current = { at: s.snapFrame(at), row: h.row };
    redraw.current();
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="relative shrink-0 overflow-hidden border-r border-line" style={{ width: HEADER }}>
        <div className="absolute inset-x-0 top-0 z-1 bg-panel" style={{ height: RULER }} />
        <div ref={headers} className="absolute inset-x-0" style={{ top: RULER }}>
          {rows.map((r) => <Header key={r.track.id} row={r} readOnly={readOnly} />)}
        </div>
      </div>
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div ref={area} className="relative min-h-0 flex-1 overflow-hidden">
          <canvas
            ref={canvas} role="img" aria-label={t('canvasLabel', { clips: Object.keys(sequence.items).length })} className="absolute inset-0 size-full touch-none"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const p = local(e);
              if (readOnly && p.y >= RULER) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              gesture.current = begin(s, { p, top: top.current, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, setMarquee: (m) => { marquee.current = m; redraw.current(); } });
            }}
            onPointerMove={(e) => {
              const p = local(e);
              if (!gesture.current) { e.currentTarget.style.cursor = cursorFor(s, hitTest(s, p, top.current), p.y - RULER + top.current); return; }
              // У края таймлайн подъезжает сам.
              const over = p.x > box.width - 24 ? p.x - box.width + 24 : p.x < 24 && s.state.scroll > 0 ? p.x - 24 : 0;
              if (over && p.y >= RULER) s.ui.setState({ scroll: Math.max(0, s.state.scroll + over * s.state.scale * 0.6) });
              gesture.current.move(p, e.nativeEvent);
            }}
            onPointerUp={() => finish(true)}
            onPointerCancel={() => finish(false)}
            onDoubleClick={(e) => {
              const p = local(e);
              if (p.y < RULER) {
                const at = s.state.scroll + p.x * s.state.scale;
                const m = Object.values(s.sequence.markers).find((x) => Math.abs(x.at - at) < 8 * s.state.scale);
                if (m) s.ui.setState({ dialog: { kind: 'marker', id: m.id } });
                return;
              }
              const { item, row, at } = hitTest(s, p, top.current);
              if (row && transitionAt(sequence, row, at, p.y - RULER + top.current)) return s.setSide('props');
              if (item?.mediaRefId) s.openSource(item.mediaRefId);
              else if (item?.caption) s.setSide('captions');
              else if (item) {
                s.setSide('props');
                if (item.text && !readOnly && !row?.track.locked) {
                  if (at < item.start || s.frame < item.start || s.frame >= item.start + item.duration) s.seek(at);
                  s.write({ id: item.id, from: 0, to: item.text.content.length });
                }
              }
            }}
            onDragOver={drag}
            onDragLeave={() => { dropAt.current = null; redraw.current(); }}
            onDrop={(e) => {
              const type = e.dataTransfer.getData(DRAG_TRANSITION);
              if (type) {
                e.preventDefault();
                const cut = readOnly ? null : cutUnder(e);
                s.ui.setState({ hint: null });
                if (cut && isSound(type) === (sequence.tracks[cut.trackId]?.kind === 'audio')) s.applyTransition(type, [cut]);
                else if (cut) s.inform(isSound(type) ? 'soundOnly' : 'pictureOnly');
                return;
              }
              const effect = e.dataTransfer.getData(DRAG_EFFECT);
              const over = hitTest(s, local(e), top.current);
              if (effect && !readOnly) {
                e.preventDefault();
                if (over.item && isSoundEffect(effect) === (over.row?.track.kind === 'audio')) s.applyEffect(effect, [over.item.id]);
                else if (over.item) s.inform(isSoundEffect(effect) ? 'soundOnly' : 'pictureOnly');
                return;
              }
              const at = dropAt.current;
              dropAt.current = null;
              const { ids } = JSON.parse(e.dataTransfer.getData(DRAG) || '{}') as { ids?: string[] };
              if (!ids || !at || readOnly) return;
              e.preventDefault();
              s.drop(ids, at.at, at.row?.track.id ?? null, e.ctrlKey || e.metaKey ? 'insert' : 'overwrite');
            }}
          />
          <div ref={line} className="pointer-events-none absolute inset-y-0 left-0 w-px bg-accent will-change-transform">
            <div className="absolute top-0 -left-[5px] h-3 w-[11px] bg-accent [clip-path:polygon(0_0,100%_0,100%_50%,50%_100%,0_50%)]" />
          </div>
          {hint && (
            <p className="pointer-events-none absolute z-1 rounded bg-black/85 px-2 py-0.5 text-xs whitespace-pre tabular-nums" style={{ left: Math.min(Math.max(4, (hint.at - s.state.scroll) / s.state.scale), box.width - 210), top: RULER + 4 }}>{hint.text}</p>
          )}
          {!Object.keys(sequence.items).length && <p className="pointer-events-none absolute inset-x-0 bottom-4 text-center text-sm text-muted">{t('timelineEmpty')}</p>}
        </div>
        <div
          className="relative m-1 h-2.5 touch-none rounded-full bg-bg"
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const end = Math.max(sequenceEnd(sequence) * 1.1, s.state.scroll + box.width * s.state.scale);
            s.ui.setState({ scroll: Math.max(0, s.state.scroll + (e.movementX / box.width) * end) });
          }}
        >
          <div ref={bar} className="absolute inset-y-0 rounded-full bg-raised-hover" />
        </div>
      </div>
    </div>
  );
}

const FLAG = {
  locked: 'M5 7V5a3 3 0 0 1 6 0v2h1v7H4V7zm1.500 0h3V5a1.500 1.500 0 0 0-3 0z', syncLock: 'M6 5H4a3 3 0 0 0 0 6h2V9.500H4a1.500 1.500 0 0 1 0-3h2zm4 0h2a3 3 0 0 1 0 6h-2V9.500h2a1.500 1.500 0 0 0 0-3h-2zM5 7.250h6v1.500H5z',
  hidden: 'M8 3.500C4.500 3.500 2 6 1 8c1 2 3.500 4.500 7 4.500S14 10 15 8c-1-2-3.500-4.500-7-4.500zM8 11a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm0-1.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3z',
};

function Header({ row, readOnly }: { row: Row; readOnly: boolean }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const { track, top, height } = row;
  const untargeted = useEditorState((x) => x.untargeted.has(track.id));
  useEditorState((x) => x.patch);
  const kind = track.kind === 'audio' ? 'audio' : 'video';
  const spoken = track.kind === 'caption';
  const recording = useEditorState((x) => x.record?.trackId === track.id);
  const patched = s.patched()[kind] === track.id;
  const set = (patch: Partial<Track>) => s.run(updateTrack, { trackId: track.id, patch });
  const flag = (key: 'locked' | 'syncLock' | 'hidden', on: boolean) => (
    <button type="button" disabled={readOnly} title={t(`flags.${key}`)} aria-label={`${track.name}: ${t(`flags.${key}`)}`} aria-pressed={on} onClick={() => set({ [key]: !track[key] })} className="grid h-6 w-5 place-items-center rounded text-muted/60 hover:bg-raised aria-pressed:text-text"><Icon d={FLAG[key]} /></button>
  );
  const letter = (key: 'muted' | 'solo', text: string) => (
    <button type="button" disabled={readOnly} title={t(`flags.${key}`)} aria-label={`${track.name}: ${t(`flags.${key}`)}`} aria-pressed={track[key]} onClick={() => set({ [key]: !track[key] })} className="h-6 w-5 rounded text-xs text-muted hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent">{text}</button>
  );
  return (
    <div className="absolute inset-x-0 flex items-center gap-0.5 bg-panel pr-0.5 pl-1.5" style={{ top, height }}>
      {spoken ? <span className="w-2.5" /> : <button
        type="button" title={t('patch')} aria-label={`${track.name}: ${t('patch')}`} aria-pressed={patched}
        onClick={() => s.ui.setState((x) => ({ patch: { ...x.patch, [x.sequenceId]: { ...s.patched(), [kind]: patched ? null : track.id } } }))}
        className="h-5 w-2.5 rounded-sm border border-line hover:bg-raised aria-pressed:border-accent aria-pressed:bg-accent"
      />}
      <button
        type="button" title={t('target')} aria-pressed={!untargeted}
        onClick={() => s.ui.setState((x) => { const next = new Set(x.untargeted); if (!next.delete(track.id)) next.add(track.id); return { untargeted: next }; })}
        className="h-6 min-w-8 flex-1 truncate rounded px-1 text-left text-sm text-muted/60 hover:bg-raised aria-pressed:text-text"
      >{track.name}</button>
      {flag('locked', track.locked)}
      {flag('syncLock', track.syncLock)}
      {kind === 'video' ? flag('hidden', !track.hidden) : <>{!readOnly && <button type="button" title={t('record')} aria-label={`${track.name}: ${t('record')}`} aria-pressed={recording} disabled={track.locked} onClick={() => s.ui.setState({ record: recording ? null : { trackId: track.id } })} className="grid h-6 w-5 place-items-center rounded text-muted/60 hover:bg-raised hover:text-bad aria-pressed:text-bad"><svg viewBox="0 0 10 10" className="size-2.5 fill-current" aria-hidden><circle cx="5" cy="5" r="4.500" /></svg></button>}{letter('muted', 'M')}{letter('solo', 'S')}</>}
      {!readOnly && height > 28 && (
        <div className="-mr-1 scale-90"><Menu label={t('trackMenu', { name: track.name })} items={[
          { label: t('addVideo'), onSelect: () => void s.run(addTrack, { kind: 'video' }) },
          { label: t('addAudio'), onSelect: () => void s.run(addTrack, { kind: 'audio' }) },
          { label: t('removeTrack'), danger: true, onSelect: () => void s.run(removeTrack, { trackId: track.id }) },
        ]} /></div>
      )}
    </div>
  );
}

function Tabs({ workspaceId, readOnly, onFrame }: { workspaceId: string; readOnly: boolean; onFrame: () => void }) {
  const t = useTranslations('editor');
  const p = useTranslations('projects');
  const app = useTranslations('app');
  const s = useEditor();
  const { doc } = useSequence();
  const current = useEditorState((x) => x.sequenceId);
  const [ask, setAsk] = useState<'new' | 'rename' | null>(null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    if (!f.name?.trim()) return;
    try {
      if (ask === 'rename') void s.doc.run(renameSequence, { id: current, name: f.name });
      else {
        const id = crypto.randomUUID();
        void s.doc.run(addSequence, { id, name: f.name, preset: f.preset as never, frameRate: f.frameRate as never });
        s.openSequence(id);
      }
      setAsk(null);
    } catch (x) { s.report(x); }
  };
  return (
    <div className="ml-2 flex min-w-0 items-center gap-0.5 overflow-x-auto">
      {doc.sequenceOrder.map((id) => (
        <button key={id} type="button" aria-current={id === current || undefined} onClick={() => id !== current && s.openSequence(id)} className="h-8 max-w-44 truncate rounded px-2.5 text-sm text-muted hover:bg-raised aria-[current]:bg-raised aria-[current]:text-text">{doc.sequences[id]!.name}</button>
      ))}
      {!readOnly && (
        <Menu label={t('sequenceMenu')} items={[
          { label: t('newSequence'), onSelect: () => setAsk('new') },
          { label: t('renameSequence'), onSelect: () => setAsk('rename') },
          { label: t('duplicateSequence'), onSelect: () => duplicateSequence(s, t('copyName', { name: doc.sequences[current]!.name })) },
          { label: t('otherFrame'), onSelect: onFrame },
          { label: t('copySequence'), onSelect: () => void copySequence(s, workspaceId).catch((e) => s.report(e)) },
          { label: t('pasteSequence'), onSelect: () => void pasteSequence(s, workspaceId) },
          { label: t('removeSequence'), danger: true, onSelect: () => { try { void s.doc.run(removeSequence, { id: current }); } catch (e) { s.report(e); } } },
        ]} />
      )}
      <Dialog open={ask !== null} title={t(ask === 'rename' ? 'renameSequence' : 'newSequence')} onClose={() => setAsk(null)}>
        <form className="grid gap-5" onSubmit={submit}>
          <TextField label={p('name')} name="name" maxLength={200} required autoFocus defaultValue={ask === 'rename' ? doc.sequences[current]?.name : ''} />
          {ask === 'new' && (
            <>
              <SelectField label={p('format')} name="preset">{PRESET_KEYS.map((k) => <option key={k} value={k}>{p(`preset.${k}`)}</option>)}</SelectField>
              <SelectField label={p('frameRate')} name="frameRate" defaultValue="30">{FRAME_RATE_KEYS.map((k) => <option key={k}>{k}</option>)}</SelectField>
            </>
          )}
          <div className="flex justify-end gap-2"><Button onClick={() => setAsk(null)}>{app('cancel')}</Button><Button type="submit" variant="primary">{app('save')}</Button></div>
        </form>
      </Dialog>
    </div>
  );
}
