'use client';

import { openRun, RUN_PRICE, type AiQuality, type Project, type Run } from '@editor/schema';
import { formatTimecode } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { assistantKeys, createRun, setAssistant, useAssistant, useRuns, useThreads } from '@/entities/assistant';
import { mine } from './apply';
import { useEditor, useEditorState, useSequence } from '@/features/editor';
import { ApiError } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, FormError, Menu } from '@/shared/ui';
import { Material } from './material';
import { Memory } from './memory';
import { RunCard } from './run';

/** Панель помощника (AS-10): разговор, ход работы и список сделанного. */
export function Assistant({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const t = useTranslations('assistant');
  const s = useEditor();
  const state = useAssistant(project.id).data;
  const threads = useThreads(project.id);
  const [fresh, setFresh] = useState<string | null>(null);
  const [page, setPage] = useState<'talk' | 'material' | 'memory'>('talk');
  const thread = fresh ?? threads.data?.[0]?.id ?? null;
  const runs = useRuns(project.id, thread && (threads.data?.some((x) => x.id === thread) || mine.size) ? thread : null);
  const list = useRef<HTMLDivElement>(null);
  const last = runs.data?.at(-1);
  useEffect(() => { if (last) list.current?.scrollTo({ top: list.current.scrollHeight }); }, [runs.data?.length, last?.status, page]);
  // Ушли из панели: монитор снова показывает документ, а не черновик.
  useEffect(() => () => s.showDraft(null), [s]);
  if (!state) return null;
  return (
    <div className="flex h-full min-h-0 flex-col" data-assistant>
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-1.5">
        {(['talk', 'material', 'memory'] as const).map((p) => <button key={p} type="button" aria-pressed={page === p} onClick={() => setPage(p)} className="h-8 rounded px-2.5 text-sm text-muted hover:bg-raised aria-pressed:bg-raised aria-pressed:text-text">{t(`pages.${p}`)}</button>)}
        <span className="ml-auto text-sm text-muted tabular-nums" title={t('creditsHint')} data-credits>{t('credits', { count: state.credits })}</span>
        <Menu label={t('menu')} items={[
          { label: t('newThread'), onSelect: () => { setFresh(crypto.randomUUID()); setPage('talk'); } },
          ...(threads.data ?? []).filter((x) => x.id !== thread).slice(0, 8).map((x) => ({ label: x.title.length > 40 ? `${x.title.slice(0, 39)}…` : x.title, onSelect: () => { setFresh(x.id); setPage('talk'); } })),
        ]} />
      </div>
      {page === 'material' && <Material project={project} readOnly={readOnly} vendors={state.vendors} />}
      {page === 'memory' && <Memory project={project} readOnly={readOnly} />}
      {page === 'talk' && (
        <>
          <div ref={list} className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto p-3" role="log" aria-label={t('pages.talk')}>
            {!runs.data?.length && (
              <div className="grid gap-2 py-4 text-sm text-muted">
                <p>{t('hello')}</p>
                <ul className="grid gap-1">{(['pauses', 'captions', 'transition', 'price'] as const).map((k) => <li key={k}>«{t(`examples.${k}`)}»</li>)}</ul>
              </div>
            )}
            {runs.data?.map((r) => <RunCard key={r.id} project={project} run={r} readOnly={readOnly} last={r.id === last?.id} />)}
          </div>
          {!state.available ? <p className="border-t border-line p-3 text-sm text-muted">{t('off')}</p>
            : !readOnly && <Composer project={project} quality={state.quality} thread={thread} busy={!!last && openRun(last.status)} onSent={(id) => setFresh(id)} />}
        </>
      )}
    </div>
  );
}

function Composer({ project, quality, thread, busy, onSent }: { project: Project; quality: AiQuality; thread: string | null; busy: boolean; onSent: (threadId: string) => void }) {
  const t = useTranslations('assistant');
  const errorText = useErrorText();
  const s = useEditor();
  const client = useQueryClient();
  const { sequence } = useSequence();
  const selection = useEditorState((x) => x.selection);
  const marks = useEditorState((x) => x.marks[x.sequenceId]);
  const [text, setText] = useState('');
  const [guard, setGuard] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = useMemo(() => [...selection].filter((i) => sequence.items[i]), [selection, sequence.items]);
  const kept = useMemo(() => [...guard].filter((i) => sequence.items[i]), [guard, sequence.items]);
  const range = marks?.in !== null && marks?.in !== undefined && marks.out !== null && marks.out > marks.in ? { from: marks.in, to: marks.out } : null;
  const send = async () => {
    const words = text.trim();
    if (!words || busy || sending) return;
    setSending(true);
    setError(null);
    const [id, threadId] = [crypto.randomUUID(), thread ?? crypto.randomUUID()];
    try {
      s.showDraft(null);
      // Помощник работает с тем, что уже на сервере: дожидаемся сохранения.
      await s.doc.settled();
      mine.add(id);
      const run = await createRun(project.id, { id, threadId, text: words, baseVersion: s.doc.version, quality, credits: RUN_PRICE[quality], focus: { sequenceId: sequence.id, selection: picked, playhead: s.frame, range, protect: kept } });
      client.setQueryData<Run[]>(assistantKeys.runs(project.id, threadId), (l) => [...(l ?? []).filter((x) => x.id !== id), run]);
      onSent(threadId);
      setText('');
      void client.invalidateQueries({ queryKey: assistantKeys.threads(project.id) });
      void client.invalidateQueries({ queryKey: assistantKeys.state(project.id) });
    } catch (e) {
      mine.delete(id);
      const d = e instanceof ApiError && e.code === 'CREDITS_EXHAUSTED' ? (e.details as { need: number; left: number; cap: number | null }) : null;
      setError(d ? t(d.cap === null ? 'noCredits' : 'overCap', { need: d.need, left: d.left, cap: d.cap ?? 0 }) : errorText(e));
    } finally { setSending(false); }
  };
  return (
    <div className="grid gap-2 border-t border-line p-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted" data-focus>
        <span>{t('about')}</span>
        <span className="rounded bg-raised px-1.5 py-0.5 text-text">{picked.length ? t('aboutClips', { count: picked.length }) : t('aboutPlayhead')}</span>
        {range && <span className="rounded bg-raised px-1.5 py-0.5 text-text tabular-nums">{formatTimecode(range.from, sequence.fps)}–{formatTimecode(range.to, sequence.fps)}</span>}
        {kept.length > 0 ? <button type="button" className="rounded bg-raised px-1.5 py-0.5 text-accent hover:bg-raised-hover" onClick={() => setGuard(new Set())}>{t('guarded', { count: kept.length })}</button>
          : picked.length > 0 && <button type="button" className="rounded px-1.5 py-0.5 hover:bg-raised hover:text-text" onClick={() => { setGuard(new Set(picked)); s.select([]); }}>{t('guard')}</button>}
      </div>
      <textarea
        value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={4000} aria-label={t('ask')} placeholder={t('placeholder')} className="w-full resize-none rounded-md border border-line bg-bg px-3 py-2"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
      />
      <FormError>{error}</FormError>
      <div className="flex items-center gap-2">
        <select aria-label={t('quality')} value={quality} className="h-8 rounded bg-raised px-1.5 text-sm" onChange={(e) => { setAssistant(project.id, { quality: e.target.value as AiQuality }).then((x) => client.setQueryData(assistantKeys.state(project.id), x), s.report); }}>
          {(['fast', 'careful'] as const).map((q) => <option key={q} value={q}>{t(`qualities.${q}`, { count: RUN_PRICE[q] })}</option>)}
        </select>
        <Button variant="primary" className="ml-auto" disabled={!text.trim() || busy || sending} onClick={() => void send()}>{t('send')}</Button>
      </div>
    </div>
  );
}
