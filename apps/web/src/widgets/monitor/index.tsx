'use client';

import { Compare } from './compare';
import { Overlay } from './overlay';
import { Pen } from './pen';
import { formatTimecode, frameToTick, tickToFrame, type Rational, type Tick } from '@editor/schema';
import { sequenceEnd } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { DRAG, Icon, IconButton, keyLabel, parseTimecode, useEditor, useEditorState, useSequence, type Marks } from '@/features/editor';

const QUALITY = [0, 1, 0.5, 0.25, 0.125];
const EMPTY: Marks = { in: null, out: null };

/** Таймкод обновляется мимо React, а по щелчку превращается в поле ввода (TL-37). */
function Timecode({ which, fps }: { which: 'source' | 'program'; fps: Rational }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const typed = useEditorState((x) => (x.typing?.which === which ? x.typing.text : null));
  const editing = typed !== null;
  const setEditing = (on: boolean) => s.ui.setState({ typing: on ? { which, text: '' } : null });
  const el = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (editing) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const text = formatTimecode(s.snapFrame(s[which]?.position() ?? 0), fps);
      if (el.current && el.current.textContent !== text) el.current.textContent = text;
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [editing, fps, s, which]);

  if (!editing) return <button ref={el} type="button" title={t('typeTimecode')} onClick={() => setEditing(true)} className="rounded px-1 text-accent tabular-nums hover:bg-raised">00:00:00:00</button>;
  return (
    <input
      autoFocus aria-label={t('typeTimecode')} defaultValue={typed || el.current?.textContent || ''} onFocus={(e) => !typed && e.target.select()} onBlur={() => setEditing(false)}
      className="w-28 rounded border border-line bg-bg px-1 tabular-nums"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setEditing(false);
        if (e.key !== 'Enter') return;
        const now = tickToFrame(s[which]?.position() ?? 0, fps);
        const frame = parseTimecode(e.currentTarget.value, now, Math.round(fps.num / fps.den));
        if (frame !== null) s.seek(frameToTick(frame, fps), which);
        setEditing(false);
      }}
    />
  );
}

/** Полоса под монитором: положение, вход и выход. */
function Scrubber({ which, length, marks }: { which: 'source' | 'program'; length: Tick; marks: Marks }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (head.current) head.current.style.left = `${Math.min(100, ((s[which]?.position() ?? 0) / Math.max(1, length)) * 100)}%`;
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [length, s, which]);
  const go = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    s.seek(((e.clientX - r.left) / r.width) * length, which);
  };
  const pct = (v: Tick) => `${(v / Math.max(1, length)) * 100}%`;
  return (
    <div
      role="presentation" aria-label={t('position')} className="relative h-4 touch-none cursor-pointer"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); go(e); }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && go(e)}
    >
      <div className="absolute inset-x-0 top-1.5 h-1 rounded bg-raised" />
      {(marks.in !== null || marks.out !== null) && (
        <div className="absolute top-1.5 h-1 bg-accent/60" style={{ left: pct(marks.in ?? 0), right: `calc(100% - ${pct(Math.min(length, marks.out ?? length))})` }} />
      )}
      <div ref={head} className="absolute top-0 -ml-px h-4 w-0.5 bg-accent" />
    </div>
  );
}

const ICONS = {
  play: 'M4 2.500v11l9-5.500z', pause: 'M4 3h3v10H4zM9 3h3v10H9z', back: 'M11 3v10L5 8zM4 3h1v10H4z', forward: 'M5 3v10l6-5zM11 3h1v10h-1z',
  in: 'M9 3H5v10h4v-1.500H6.500v-7H9z', out: 'M7 3h4v10H7v-1.500h2.500v-7H7z',
};

export function Monitor({ which, onSnapshot, snapshotBusy, readOnly = false }: { readOnly?: boolean; which: 'source' | 'program'; onSnapshot?: () => void; snapshotBusy?: boolean }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const host = useRef<HTMLDivElement>(null);
  const playing = useEditorState((x) => x.playing[which]);
  const focus = useEditorState((x) => x.focus);
  const sourceId = useEditorState((x) => x.source);
  const marks = useEditorState((x) => (which === 'source' ? x.sourceMarks[x.source ?? ''] : x.marks[x.sequenceId])) ?? EMPTY;
  const loop = useEditorState((x) => x.loop);
  const guides = useEditorState((x) => x.guides);
  const quality = useEditorState((x) => x.quality);
  const stats = useEditorState((x) => x.stats);
  const fatal = useEditorState((x) => x.fatal);
  const ref = sourceId ? doc.mediaRefs[sourceId] : undefined;

  // Канвас отдаётся воркеру насовсем, поэтому создаём его руками, а не через React.
  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    canvas.className = 'absolute inset-0 size-full object-contain';
    host.current!.append(canvas);
    const detach = s.attach(which, canvas);
    return () => { detach(); canvas.remove(); };
  }, [s, which]);

  const length = which === 'source' ? (ref ? s.sourceLength(ref.id) : 0) : sequenceEnd(sequence);
  const idle = which === 'source' ? !ref : !length;
  const active = focus === which;
  const act = (f: () => void) => () => { s.ui.setState({ focus: which }); f(); };
  const lost = stats ? stats.dropped.decoder + stats.dropped.gpu + stats.dropped.thread : 0;
  const reason = stats && (['gpu', 'decoder', 'thread'] as const).reduce((a, b) => (stats.dropped[b] > stats.dropped[a] ? b : a));

  return (
    <section
      data-panel={which} tabIndex={-1} aria-label={t(which)}
      onPointerDownCapture={() => (which === 'program' || ref) && s.ui.setState({ focus: which })}
      onDragOver={(e) => which === 'source' && e.dataTransfer.types.includes(DRAG) && e.preventDefault()}
      onDrop={(e) => {
        const { ids } = JSON.parse(e.dataTransfer.getData(DRAG) || '{}') as { ids?: string[] };
        if (which === 'source' && ids?.[0]) s.openSource(ids[0]);
      }}
      className={`flex min-h-0 min-w-0 flex-col bg-panel outline-none ${active ? 'shadow-[inset_0_2px_0_var(--color-accent)]' : ''}`}
    >
      <h2 className="truncate px-3 pt-2 pb-1 text-sm text-muted">{which === 'source' ? (ref?.name ?? t('source')) : `${t('program')}: ${sequence.name}`}</h2>
      <div className="relative min-h-0 flex-1 bg-black">
        <div ref={host} className="absolute inset-0" />
        {which === 'program' && <Compare />}
        {which === 'program' && guides && <Guides width={sequence.width} height={sequence.height} />}
        {which === 'program' && !idle && !fatal && <Overlay readOnly={readOnly} />}
        {which === 'program' && !fatal && <Pen readOnly={readOnly} />}
        {idle && !fatal && <p className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-muted">{t(which === 'source' ? 'sourceEmpty' : 'programEmpty')}</p>}
        {fatal && <p role="alert" className="absolute inset-0 grid place-items-center bg-black/80 p-4 text-center text-sm text-bad">{t('noGpu')}<br />{fatal}</p>}
      </div>
      <div className="px-3 pt-1"><Scrubber which={which} length={length} marks={marks} /></div>
      <div className="flex flex-wrap items-center gap-x-1 px-2 pb-1.5 text-sm">
        <Timecode which={which} fps={sequence.fps} />
        <span className="mr-auto pl-1 text-muted tabular-nums">{formatTimecode(marks.in !== null && marks.out !== null ? marks.out - marks.in : length, sequence.fps)}</span>
        <IconButton label={t('keys.markIn')} hot="KeyI" disabled={idle} onClick={act(() => s.mark('in'))}><Icon d={ICONS.in} /></IconButton>
        <IconButton label={t('keys.markOut')} hot="KeyO" disabled={idle} onClick={act(() => s.mark('out'))}><Icon d={ICONS.out} /></IconButton>
        <IconButton label={t('keys.frameBack')} hot="ArrowLeft" disabled={idle} onClick={act(() => s.nudge(-1))}><Icon d={ICONS.back} /></IconButton>
        <IconButton label={t(playing ? 'pause' : 'play')} hot="Space" disabled={idle} onClick={act(() => s.toggle(which))}><Icon d={playing ? ICONS.pause : ICONS.play} /></IconButton>
        <IconButton label={t('keys.frameForward')} hot="ArrowRight" disabled={idle} onClick={act(() => s.nudge(1))}><Icon d={ICONS.forward} /></IconButton>
        {which === 'source' ? (
          <span className="flex gap-1 pl-1">
            <button type="button" disabled={!ref} title={keyLabel('Comma')} onClick={() => s.insertSource('insert')} className="h-8 rounded bg-raised px-2.5 hover:bg-raised-hover disabled:opacity-40">{t('insert')}</button>
            <button type="button" disabled={!ref} title={keyLabel('Period')} onClick={() => s.insertSource('overwrite')} className="h-8 rounded bg-raised px-2.5 hover:bg-raised-hover disabled:opacity-40">{t('overwrite')}</button>
          </span>
        ) : (
          <>
            <IconButton label={t('loop')} on={loop} onClick={() => s.ui.setState({ loop: !loop })}><Icon d="M4 4h7V2l3 3-3 3V6H5v3H3V5a1 1 0 0 1 1-1zm8 8H5v2l-3-3 3-3v2h6V7h2v4a1 1 0 0 1-1 1z" /></IconButton>
            <IconButton label={t('guides')} on={guides} onClick={() => s.ui.setState({ guides: !guides })}><Icon d="M2 2h12v12H2zm1.500 1.500v9h9v-9zM5 5h6v6H5zm1 1v4h4V6z" /></IconButton>
            <IconButton label={t('snapshot')} disabled={idle || snapshotBusy} onClick={() => onSnapshot?.()}><Icon d="M5.500 3 6.500 1.500h3l1 1.500H14v10H2V3zM8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0 1.500a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3z" /></IconButton>
            <select aria-label={t('quality')} title={t('quality')} value={quality} onChange={(e) => s.setQuality(Number(e.target.value))} className="h-8 rounded bg-raised px-1">
              {QUALITY.map((q) => <option key={q} value={q}>{q === 0 ? (which === 'program' && quality === 0 && stats && stats.quality < 1 ? `${t('auto')} 1/${1 / stats.quality}` : t('auto')) : q === 1 ? t('full') : `1/${1 / q}`}</option>)}
            </select>
          </>
        )}
      </div>
      {which === 'program' && lost > 0 && reason && <p className="px-3 pb-1.5 text-xs text-accent">{t('dropped', { lost, total: stats.expected, reason: t(`lost.${reason}`) })}</p>}
    </section>
  );
}

/** MN-07: безопасные поля и сетка третей. У вертикального кадра снизу и справа место занимает интерфейс Reels и TikTok. */
function Guides({ width, height }: { width: number; height: number }) {
  const line = { className: 'fill-none stroke-white/60', vectorEffect: 'non-scaling-stroke' as const };
  const box = (k: number) => <rect x={width * k} y={height * k} width={width * (1 - 2 * k)} height={height * (1 - 2 * k)} {...line} />;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="pointer-events-none absolute inset-0 size-full" aria-hidden>
      {box(0.05)}{box(0.1)}
      {[1, 2].map((n) => <path key={n} d={`M${(width * n) / 3} 0V${height}M0 ${(height * n) / 3}H${width}`} className="fill-none stroke-white/25" vectorEffect="non-scaling-stroke" />)}
      {height > width && <path d={`M0 0H${width}V${height * 0.12}H0zM0 ${height * 0.8}H${width}V${height}H0zM${width * 0.86} ${height * 0.45}H${width}V${height * 0.8}H${width * 0.86}z`} className="fill-bad/25" />}
    </svg>
  );
}
