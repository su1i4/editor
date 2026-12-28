'use client';

import { formatTimecode, openRun, RUN_PRICE, type Dropped, type Project, type Run, type RunPlace } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { acceptRun, answerRun, approveRun, assistantKeys, cancelRun, remember, resumeRun } from '@/entities/assistant';
import { applyRun, docAfter, mine, restore } from './apply';
import { useEditor, useEditorState } from '@/features/editor';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, FormError } from '@/shared/ui';

const seconds = (t: number) => (t / 240_000).toFixed(1);
/** Последние дела помощника, у которых есть своё название. Остальное: «Думаю». */
/** Готовые инструменты правки: человеку довольно того, что таймлайн правится. */
const EDITING = new Set(['add_title', 'overlay', 'set_length', 'move_clip', 'set_transition']);
const DOING = new Set(['read_project', 'read_timeline', 'read_material', 'search', 'look', 'read_history', 'read_styles', 'write_plan', 'edit', 'cut_by_text', 'remove_pauses', 'make_captions', 'reframe', 'mix_audio', 'apply_look', 'check', 'finish']);

export function RunCard({ project, run, readOnly, last }: { project: Project; run: Run; readOnly: boolean; last: boolean }) {
  const t = useTranslations('assistant');
  const checks = useTranslations('export');
  const errorText = useErrorText();
  const s = useEditor();
  const client = useQueryClient();
  const draft = useEditorState((x) => x.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const applied = useRef(false);
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: assistantKeys.runs(project.id, run.threadId) }), client.invalidateQueries({ queryKey: assistantKeys.state(project.id) })]);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await f(); await refresh(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const batch = run.result?.batch ?? null;
  const apply = (how: 'here' | 'version') => act(async () => {
    s.showDraft(null);
    const r = await applyRun(s, project.id, run, how, { label: t('label', { what: batch!.label }), name: t('versionName', { name: s.doc.document.sequences[batch!.sequenceId]?.name ?? '' }) });
    setNote(r === 'again' ? 'again' : r === 'refused' ? 'refused' : null);
  });
  // AS-12. Мелкая правка применяется сразу, если просила эта вкладка.
  useEffect(() => {
    if (applied.current || readOnly || run.status !== 'ready' || batch?.size !== 'small' || !mine.has(run.id)) return;
    applied.current = true;
    void apply('here');
  }, [run.status, batch, readOnly]);
  useEffect(() => { if (run.status !== 'ready') applied.current = false; }, [run.status]);
  const after = last && run.status === 'ready' && draft !== null;
  const go = (p: RunPlace) => {
    if (p.kind === 'timeline') return s.seek(p.at);
    s.openSource(p.mediaRefId!);
    s.seek(p.at, 'source');
  };
  const fps = s.sequence.fps;
  const r = run.result;
  return (
    <article className="grid gap-2" data-run={run.status}>
      <p className="ml-8 justify-self-end rounded-lg bg-raised px-3 py-1.5 whitespace-pre-wrap">{run.text}</p>
      <div className="mr-4 grid gap-2">
        {openRun(run.status) && (
          <div className="flex items-center gap-2 text-sm text-muted" role="status">
            {run.status !== 'waiting' && <span className="size-2 animate-pulse rounded-full bg-accent" aria-hidden />}
            <span className="min-w-0 flex-1">{run.status === 'queued' ? t('queued') : run.wait ? t(`wait.${run.wait}`) : t(!run.doing ? 'thinking' : DOING.has(run.doing) ? `doing.${run.doing}` : EDITING.has(run.doing) ? 'doing.edit' : 'thinking')}</span>
            {!readOnly && <Button variant="quiet" className="min-h-7 px-2" disabled={busy} onClick={() => act(() => cancelRun(project.id, run.id))}>{t('stop')}</Button>}
          </div>
        )}
        {run.wait === 'question' && run.question && (
          <form className="grid gap-2 rounded-md border border-line bg-bg p-3" onSubmit={(e) => { e.preventDefault(); if (answer.trim()) void act(() => answerRun(project.id, run.id, answer.trim())); }}>
            <p>{run.question.text}</p>
            <div className="flex flex-wrap gap-1.5">{run.question.options.map((o) => <Button key={o} disabled={busy} onClick={() => act(() => answerRun(project.id, run.id, o))}>{o}</Button>)}</div>
            <div className="flex gap-1.5"><input value={answer} onChange={(e) => setAnswer(e.target.value)} aria-label={t('answer')} placeholder={t('answer')} maxLength={1000} className="h-9 min-w-0 flex-1 rounded-md border border-line bg-panel px-2.5" /><Button type="submit" disabled={busy || !answer.trim()}>{t('send')}</Button></div>
          </form>
        )}
        {run.wait === 'price' && (
          <div className="grid gap-2 rounded-md border border-line bg-bg p-3">
            <p>{run.question?.text}</p>
            <p className="text-sm text-muted">{t('bigPrice', { count: RUN_PRICE.careful })}</p>
            <div className="flex gap-1.5"><Button variant="primary" disabled={busy} onClick={() => act(() => approveRun(project.id, run.id))}>{t('agree', { count: RUN_PRICE.careful })}</Button><Button disabled={busy} onClick={() => act(() => cancelRun(project.id, run.id))}>{t('no')}</Button></div>
          </div>
        )}
        {r && (
          <>
            {r.text && <p className="whitespace-pre-wrap">{r.text}</p>}
            {r.places.length > 0 && <ul className="flex flex-wrap gap-1.5">{r.places.map((p, n) => <li key={n}><button type="button" onClick={() => go(p)} className="rounded bg-raised px-2 py-1 text-left text-sm hover:bg-raised-hover"><span className="text-muted tabular-nums">{formatTimecode(p.at, fps)}</span> {p.label}</button></li>)}</ul>}
            {r.assumptions.length > 0 && <Notes title={t('assumptions')} list={r.assumptions} />}
            {(r.weak.length > 0 || r.problems.length > 0) && <Notes title={t('weak')} list={[...r.weak.map((w) => (w === 'stopped.LIMIT' || w === 'stopped.STUCK' ? t(w) : w)), ...r.problems.map((p) => `${checks(`checks.${p.key}`, p.values)}${p.at === null ? '' : `, ${formatTimecode(p.at, fps)}`}`)]} warn />}
          </>
        )}
        {batch && (
          <div className="grid gap-2 rounded-md border border-line p-3 text-sm" data-batch={batch.size}>
            <p className="first-letter:uppercase">
              {batch.label}
              <span className="block text-muted">{t('changes', { added: batch.changes.added, removed: batch.changes.removed, changed: batch.changes.changed })}{Math.abs(batch.changes.length) > 2400 && <>, {t(batch.changes.length < 0 ? 'shorter' : 'longer', { n: seconds(Math.abs(batch.changes.length)) })}</>}</span>
            </p>
            {run.status === 'ready' && !readOnly && !busy && (
              <>
                <div className="inline-flex gap-px self-start justify-self-start rounded bg-bg p-0.5" role="group" aria-label={t('compare')}>
                  {([false, true] as const).map((x) => <button key={String(x)} type="button" aria-pressed={after === x} className="rounded px-3 py-1 text-muted aria-pressed:bg-raised aria-pressed:text-text" onClick={() => { if (!x) return s.showDraft(null); if (s.state.sequenceId !== batch.sequenceId) s.openSequence(batch.sequenceId); const d = docAfter(s, batch); if (!d) { setNote('stale'); return; } s.showDraft(d); if (batch.changes.at !== null) s.seek(batch.changes.at); }}>{t(x ? 'after' : 'before')}</button>)}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button variant="primary" onClick={() => void apply('here')}>{t('apply')}</Button>
                  <Button onClick={() => void apply('version')}>{t('asVersion')}</Button>
                  <Button variant="quiet" onClick={() => act(async () => { s.showDraft(null); await acceptRun(project.id, run.id, 'no'); })}>{t('discard')}</Button>
                </div>
              </>
            )}
            {run.accepted === 'no' && <p className="text-muted">{t('notTaken')}</p>}
            {batch.dropped.length > 0 && <DroppedList list={batch.dropped} readOnly={readOnly || run.accepted !== 'here'} />}
          </div>
        )}
        {note && (note !== 'again' || openRun(run.status)) && <p className="text-sm text-accent" role="status">{t(`note.${note}`)}</p>}
        {r?.remember && run.status !== 'ready' && !readOnly && <Remember project={project} text={r.remember} />}
        {run.status === 'failed' && <p className="text-sm text-bad">{t(`failed.${run.error ?? 'FAILED'}`)} <span className="text-muted">{t('free')}</span></p>}
        {run.status === 'canceled' && <p className="text-sm text-muted">{t('canceled')}</p>}
        {last && !readOnly && (run.status === 'failed' || run.status === 'canceled') && (
          <Button className="justify-self-start" disabled={busy} onClick={() => act(async () => { await s.doc.settled(); mine.add(run.id); await resumeRun(project.id, run.id, s.doc.version); })}>{t('resume')}</Button>
        )}
        <FormError>{error}</FormError>
      </div>
    </article>
  );
}

function Notes({ title, list, warn }: { title: string; list: string[]; warn?: boolean }) {
  return <div className="text-sm"><p className={warn ? 'text-accent' : 'text-muted'}>{title}</p><ul className="list-disc pl-5">{list.map((x, n) => <li key={n}>{x}</li>)}</ul></div>;
}

/** AS-15. Список выброшенного с картинкой, словами и возвратом. */
const SHOWN = 30;
function DroppedList({ list, readOnly }: { list: Dropped[]; readOnly: boolean }) {
  const t = useTranslations('assistant');
  const s = useEditor();
  const [back, setBack] = useState<ReadonlySet<number>>(new Set());
  const [all, setAll] = useState(false);
  return (
    <details data-dropped>
      <summary className="cursor-pointer text-muted">{t('dropped', { count: list.length, seconds: seconds(list.reduce((n, d) => n + d.to - d.from, 0)) })}</summary>
      <ul className="mt-2 grid max-h-64 gap-1.5 overflow-y-auto">
        {list.slice(0, all ? list.length : SHOWN).map((d, n) => (
          <li key={n} className="flex items-center gap-2">
            <Frame mediaRefId={d.mediaRefId} at={(d.from + d.to) / 2} />
            <div className="min-w-0 flex-1"><p className="truncate" title={d.text}>{d.text || t(d.sound ? 'silence' : 'pictureOnly')}</p><p className="text-xs text-muted tabular-nums">{t('secondsLong', { n: seconds(d.to - d.from) })}</p></div>
            {!readOnly && <Button variant="quiet" className="min-h-7 px-2" disabled={back.has(n)} onClick={() => { if (restore(s, d, t('restored'))) setBack(new Set([...back, n])); }}>{t(back.has(n) ? 'returned' : 'return')}</Button>}
          </li>
        ))}
        {!all && list.length > SHOWN && <li><Button variant="quiet" onClick={() => setAll(true)}>{t('more', { count: list.length - SHOWN })}</Button></li>}
      </ul>
    </details>
  );
}
/** Кадр из ленты миниатюр файла: отдельной картинки для этого не нужно. */
export function Frame({ mediaRefId, at }: { mediaRefId: string; at: number }) {
  const s = useEditor();
  const ref = s.doc.document.mediaRefs[mediaRefId];
  const asset = s.assetOf(ref);
  const sprite = asset?.sprite;
  if (!sprite || !ref?.duration) return <div className="grid h-9 w-16 shrink-0 place-items-center rounded bg-bg text-xs text-muted" aria-hidden>♪</div>;
  const cell = Math.min(sprite.count - 1, Math.max(0, Math.floor((at / ref.duration) * sprite.count)));
  return (
    <div className="relative h-9 w-16 shrink-0 overflow-hidden rounded bg-bg" aria-hidden>
      <img src={sprite.url} alt="" crossOrigin="anonymous" loading="lazy" className="absolute max-w-none" style={{ width: `${sprite.columns * 100}%`, height: `${sprite.rows * 100}%`, left: `${-(cell % sprite.columns) * 100}%`, top: `${-Math.floor(cell / sprite.columns) * 100}%` }} />
    </div>
  );
}

/** AS-19. Правило запоминается только после согласия. */
function Remember({ project, text }: { project: Project; text: string }) {
  const t = useTranslations('assistant');
  const errorText = useErrorText();
  const client = useQueryClient();
  const [state, setState] = useState<'ask' | 'busy' | 'done' | 'no'>('ask');
  const [error, setError] = useState<string | null>(null);
  if (state === 'no') return null;
  if (state === 'done') return <p className="text-sm text-muted">{t('remembered')}</p>;
  const save = (scope: 'user' | 'project') => {
    setState('busy');
    remember(project.workspaceId, { scope, text, ...(scope === 'project' ? { projectId: project.id } : {}) }).then((m) => { client.setQueryData(assistantKeys.memory(project.workspaceId), m); setState('done'); }, (e: unknown) => { setError(errorText(e)); setState('ask'); });
  };
  return (
    <div className="grid gap-2 rounded-md border border-line p-3 text-sm" data-remember>
      <p>{t('rememberAsk')} «{text}»</p>
      <FormError>{error}</FormError>
      <div className="flex flex-wrap gap-1.5"><Button disabled={state === 'busy'} onClick={() => save('project')}>{t('rememberProject')}</Button><Button disabled={state === 'busy'} onClick={() => save('user')}>{t('rememberUser')}</Button><Button variant="quiet" onClick={() => setState('no')}>{t('no')}</Button></div>
    </div>
  );
}
