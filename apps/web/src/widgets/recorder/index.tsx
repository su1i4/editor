'use client';

import { Recorder, wavOf } from '@editor/engine';
import { can, toDb, type Project, type Tick } from '@editor/schema';
import { endOf, placeClips, removeItems } from '@editor/timeline';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { useEditor, useEditorState, useSequence } from '@/features/editor';
import { addTake } from '@/features/upload';
import { Button } from '@/shared/ui';

type Prefs = { device: string; count: number; shift: number };
const KEY = 'record';
const readPrefs = (): Prefs => { try { const x = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return { device: typeof x.device === 'string' ? x.device : '', count: [0, 3, 5].includes(x.count) ? x.count : 3, shift: Math.abs(x.shift) <= 1000 ? Number(x.shift) : 0 }; } catch { return { device: '', count: 3, shift: 0 }; } };

/** Запись голоса на дорожку (AU-07): отсчёт, дубли, поправка на задержку. */
export function RecordBar({ project }: { project: Project }) {
  const track = useEditorState((x) => x.record?.trackId ?? null);
  return track && can(project.role, 'edit') ? <Bar key={track} trackId={track} project={project} /> : null;
}

function Bar({ trackId, project }: { trackId: string; project: Project }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const queries = useQueryClient();
  const { sequence } = useSequence();
  const [prefs, setPrefs] = useState(readPrefs);
  const [mic, setMic] = useState<Recorder | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [phase, setPhase] = useState<'opening' | 'ready' | 'count' | 'rec' | 'saving' | 'denied'>('opening');
  const [left, setLeft] = useState(0);
  const level = useRef<HTMLDivElement>(null);
  const run = useRef({ cancel: false, from: 0 as Tick });
  const save = (p: Partial<Prefs>) => { const next = { ...prefs, ...p }; setPrefs(next); try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* помним до закрытия вкладки */ } };

  useEffect(() => {
    let on = true;
    let opened: Recorder | null = null;
    void (async () => {
      try {
        await s.program!.mixer.unlock();
        const ctx = s.program!.mixer.clock.ctx;
        opened = await Recorder.open(ctx, prefs.device || undefined).catch((e: unknown) => {
          // Запомненный микрофон могли отключить: берём обычный.
          if (prefs.device && (e as DOMException).name === 'OverconstrainedError') return Recorder.open(ctx);
          throw e;
        });
        if (!on) return opened.close();
        opened.onLost(() => on && setPhase('denied'));
        setMic(opened);
        setPhase('ready');
        setDevices((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'));
      } catch (e) {
        console.warn(e);
        if (on) setPhase('denied');
      }
    })();
    return () => { on = false; run.current.cancel = true; opened?.close(); setMic(null); };
  }, [s, prefs.device]);
  useEffect(() => {
    if (!mic) return;
    let raf = 0;
    const tick = () => { raf = requestAnimationFrame(tick); const db = toDb(mic.level()); if (level.current) { level.current.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`; level.current.style.background = db > -1 ? 'var(--color-bad)' : db > -9 ? '#f0c23c' : '#7fc98f'; } };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [mic]);

  const beep = (high: boolean) => {
    const { ctx } = s.program!.mixer.clock;
    const [osc, gain] = [ctx.createOscillator(), ctx.createGain()];
    osc.frequency.value = high ? 1320 : 880;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.13);
  };

  const start = async () => {
    if (!mic) return;
    await s.stop();
    const own = (run.current = { cancel: false, from: s.frame });
    setPhase('count');
    for (let n = prefs.count; n > 0; n--) {
      setLeft(n);
      beep(n === 1);
      await new Promise((r) => setTimeout(r, 1000));
      if (own.cancel) return setPhase('ready');
    }
    mic.start();
    setPhase('rec');
    try {
      await s.program!.play(own.from, { beyond: true });
    } catch (e) {
      console.error(e);
      await mic.stop();
      setPhase('ready');
      s.inform('playFailed');
    }
  };
  const stop = async () => {
    if (phase === 'count') { run.current.cancel = true; return; }
    if (phase !== 'rec' || !mic) return;
    setPhase('saving');
    const { mixer } = s.program!;
    const { from } = run.current;
    const { at } = mixer.clock;
    const out = mixer.latency;
    const heard = Math.max(from, mixer.audibleTick);
    // Последние слова ещё идут от микрофона: пишем чуть дольше, чем слышно.
    await new Promise((r) => setTimeout(r, 150));
    const take = await mic.stop();
    await s.program!.pause();
    s.seek(from);
    try {
      // Человек отвечает на то, что слышит: его голос на записи позже графа на обе задержки.
      const head = Math.max(0, Math.round((at + out + mic.latency + prefs.shift / 1000 - take.startedAt) * 240_000));
      const total = Math.floor((take.channels[0]!.length / take.rate) * 240_000);
      const length = Math.floor(Math.min(heard - from, total - head) / s.step) * s.step;
      if (length < s.step) return s.inform('takeEmpty');
      const q = s.sequence;
      const before = Object.values(q.items).filter((i) => i.trackId === trackId && i.start < from + length && endOf(i) > from).map((i) => s.doc.document.mediaRefs[i.mediaRefId ?? '']?.take).find((x) => x && x.at === from);
      const group = before?.group ?? crypto.randomUUID();
      const n = Math.max(0, ...Object.values(s.doc.document.mediaRefs).filter((r) => r.take?.group === group).map((r) => r.take!.n)) + 1;
      const name = `${t('takeName')} ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ${n}.wav`;
      const ref = await addTake({ projectId: project.id, workspaceId: project.workspaceId, store: s.doc, queries }, new File([wavOf(take.channels, take.rate)], name, { type: 'audio/wav' }), { group, n, at: from, head }, t('takeFolder'));
      // Прошлый дубль уходит с дорожки целиком, иначе за коротким новым торчал бы хвост старого. Сам он остаётся в медиатеке.
      const old = Object.values(s.sequence.items).filter((i) => i.trackId === trackId && s.doc.document.mediaRefs[i.mediaRefId ?? '']?.take?.group === group).map((i) => i.id);
      if (old.length) s.run(removeItems, { ids: old, ripple: false });
      s.run(placeClips, { at: from, mode: 'overwrite', clips: [{ mediaRefId: ref, sourceIn: head, duration: length, trackId, audio: true }] });
      s.inform('takeReady', { n });
    } catch (e) {
      s.report(e);
    } finally {
      setPhase('ready');
    }
  };
  const close = () => { run.current.cancel = true; if (phase === 'rec') void stop(); else s.ui.setState({ record: null }); };
  // Пробел во время записи останавливает её, а не просто картинку.
  const latest = useRef(stop);
  latest.current = stop;
  useEffect(() => {
    if (phase !== 'rec' && phase !== 'count') return;
    const down = (e: KeyboardEvent) => { if (e.code !== 'Space' && e.key !== 'Escape') return; e.preventDefault(); e.stopImmediatePropagation(); void latest.current(); };
    addEventListener('keydown', down, true);
    return () => removeEventListener('keydown', down, true);
  }, [phase]);

  const busy = phase === 'rec' || phase === 'count' || phase === 'saving';
  const cls = 'h-8 min-w-0 rounded bg-raised px-1.5 text-sm';
  return (
    <>
      <section aria-label={t('record')} className="flex flex-wrap items-center gap-3 bg-panel px-3 py-1.5 text-sm">
        <span>{t('recordOn', { track: sequence.tracks[trackId]?.name ?? '' })}</span>
        {phase === 'denied' ? <p className="text-bad">{t('micDenied')}</p> : (
          <>
            <Button variant={busy ? 'danger' : 'primary'} disabled={!mic || phase === 'saving'} onClick={() => void (busy ? stop() : start())}>{t(phase === 'saving' ? 'saving' : busy ? 'recordStop' : 'recordStart')}</Button>
            <div className="h-2 w-32 overflow-hidden rounded bg-bg" role="img" aria-label={t('micLevel')}><div ref={level} className="h-full" /></div>
            <select aria-label={t('mic')} value={prefs.device || mic?.deviceId || ''} disabled={busy} onChange={(e) => save({ device: e.target.value })} className={`${cls} max-w-52`}>{devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `${t('mic')} ${i + 1}`}</option>)}</select>
            <label className="flex items-center gap-1.5 text-muted">{t('countdown')}<select value={prefs.count} disabled={busy} onChange={(e) => save({ count: Number(e.target.value) })} className={cls}>{[0, 3, 5].map((n) => <option key={n} value={n}>{n || t('off')}</option>)}</select></label>
            <label className="flex items-center gap-1.5 text-muted" title={t('shiftHint')}>{t('shift')}<input type="number" min={-1000} max={1000} step={5} defaultValue={prefs.shift} disabled={busy} onChange={(e) => { const v = Number(e.target.value); if (Math.abs(v) <= 1000) save({ shift: v }); }} className={`${cls} w-20`} /></label>
            <span className="text-muted">{t('recordHint')}</span>
          </>
        )}
        <button type="button" aria-label={t('close')} onClick={close} className="ml-auto grid size-8 place-items-center rounded text-muted hover:bg-raised hover:text-text">×</button>
      </section>
      {phase === 'count' && <div className="pointer-events-none fixed inset-0 z-20 grid place-items-center" role="status"><span className="grid size-40 place-items-center rounded-full bg-black/80 text-7xl font-semibold text-accent tabular-nums">{left}</span></div>}
    </>
  );
}
