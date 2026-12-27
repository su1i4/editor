'use client';

import { consentFor, SPEECH_LANGUAGES, type AiJob, type MediaRef, type Project, type SpeechProvider } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { useProjectAssets } from '@/entities/asset';
import { cancelSpeech, giveConsent, speechBusy, speechKeys, startSpeech, useConsents, useSpeech } from '@/entities/speech';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, Dialog, FormError, SelectField } from '@/shared/ui';

export const minutesOf = (ticks: number) => Math.max(1, Math.round(ticks / 240_000 / 60));
/** Файлы проекта, в которых может быть речь и которые уже лежат на сервере. */
export function useSpeakable(project: Project, refs: Readonly<Record<string, MediaRef>>): MediaRef[] {
  const assets = useProjectAssets(project.id).data;
  return useMemo(() => {
    const ready = new Set(assets?.filter((a) => a.status === 'ready' && a.meta?.audio).map((a) => a.id));
    return Object.values(refs).filter((r) => ready.has(r.assetId) && !r.matteOf);
  }, [assets, refs]);
}

/**
 * AS-02, AS-05. Запуск расшифровки. Первое нажатие спрашивает разрешение: что, кому и зачем уйдёт.
 * До нажатия кнопки ни один запрос к сервису речи не уходит.
 */
export function TranscribeDialog({ project, files, all, open, onClose }: { project: Project; /** Что расшифровать. */ files: MediaRef[]; /** Все подходящие файлы проекта. */ all: MediaRef[]; open: boolean; onClose: () => void }) {
  const t = useTranslations('speech');
  return <Dialog open={open} title={t('title')} onClose={onClose}><Form project={project} files={files} all={all} onClose={onClose} /></Dialog>;
}

function Form({ project, files, all, onClose }: { project: Project; files: MediaRef[]; all: MediaRef[]; onClose: () => void }) {
  const t = useTranslations('speech');
  const errorText = useErrorText();
  const client = useQueryClient();
  const state = useSpeech(project.id).data;
  const consents = useConsents(project.workspaceId);
  const available = state?.available ?? [];
  const [language, setLanguage] = useState<'auto' | (typeof SPEECH_LANGUAGES)[number]>('auto');
  const [wanted, setProvider] = useState<SpeechProvider>('own');
  const provider = available.includes(wanted) ? wanted : (available[0] ?? 'own');
  const [speakers, setSpeakers] = useState(true);
  const [every, setEvery] = useState(!files.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = every ? all : files;
  const scope = consentFor(provider);
  const allowed = consents.data?.some((c) => c.scope === scope) ?? false;
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!allowed) client.setQueryData(speechKeys.consents(project.workspaceId), await giveConsent(project.workspaceId, scope));
      await startSpeech(project.id, { type: 'speech', assetIds: list.map((r) => r.assetId), language, provider, speakers });
      await client.invalidateQueries({ queryKey: speechKeys.all });
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (state && !available.length) {
    return (
      <>
        <p>{t('off')}</p>
        <div className="flex justify-end"><Button onClick={onClose}>{t('close')}</Button></div>
      </>
    );
  }
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <p>{t('about', { files: list.length, minutes: minutesOf(list.reduce((n, r) => n + (r.duration ?? 0), 0)) })}</p>
      {files.length > 0 && all.length > files.length && <label className="flex items-center gap-2"><input type="checkbox" checked={every} onChange={(e) => setEvery(e.target.checked)} className="size-4 accent-accent" />{t('everyFile', { count: all.length })}</label>}
      <SelectField label={t('language')} value={language} onChange={(e) => setLanguage(e.target.value as typeof language)}>
        {(['auto', ...SPEECH_LANGUAGES] as const).map((l) => <option key={l} value={l}>{t(`languages.${l}`)}</option>)}
      </SelectField>
      {available.length > 1 && (
        <SelectField label={t('provider')} value={provider} onChange={(e) => setProvider(e.target.value as SpeechProvider)}>
          {available.map((p) => <option key={p} value={p}>{t(`providers.${p}`)}</option>)}
        </SelectField>
      )}
      <label className="flex items-center gap-2"><input type="checkbox" checked={speakers} onChange={(e) => setSpeakers(e.target.checked)} className="size-4 accent-accent" />{t('speakers')}</label>
      {consents.data && !allowed && <p data-consent className="rounded-md border border-line bg-bg p-3 text-sm">{t(`consent.${scope}`)}</p>}
      <FormError>{error}</FormError>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('close')}</Button>
        <Button type="submit" variant="primary" disabled={busy || !list.length || !consents.data || !state}>{t(allowed ? 'start' : 'allow')}</Button>
      </div>
    </form>
  );
}

/** Что расшифровывается и что не вышло. */
export function SpeechJobs({ project, refs, readOnly }: { project: Project; refs: Readonly<Record<string, MediaRef>>; readOnly: boolean }) {
  const t = useTranslations('speech');
  const client = useQueryClient();
  // Отказ часовой давности уже никому не новость.
  const jobs = useSpeech(project.id).data?.jobs.filter((j) => speechBusy(j) || (j.status === 'failed' && Date.now() - Date.parse(j.createdAt) < 3600_000)) ?? [];
  if (!jobs.length) return null;
  const name = (j: AiJob) => Object.values(refs).find((r) => r.assetId === j.assetId)?.name ?? '';
  return (
    <ul className="grid max-h-40 shrink-0 overflow-y-auto border-b border-line text-sm" data-jobs>
      {jobs.map((j) => (
        <li key={j.id} className="flex items-center gap-2 px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate" title={name(j)}>{name(j)}</span>
          {j.status === 'failed' ? <span className={j.error === 'NO_SPEECH' || j.error === 'NO_AUDIO' ? 'text-muted' : 'text-bad'}>{t(`errors.${j.error ?? 'SPEECH_FAILED'}`)}</span> : (
            <>
              <progress value={j.progress} max={1} aria-label={t('progress')} className="h-1.5 w-20 accent-accent" />
              <span className="w-9 text-right text-muted tabular-nums">{j.status === 'queued' ? '…' : `${Math.round(j.progress * 100)}%`}</span>
              {!readOnly && <Button variant="quiet" className="min-h-7 px-2" onClick={() => void cancelSpeech(project.id, j.id).finally(() => client.invalidateQueries({ queryKey: speechKeys.all }))}>{t('cancel')}</Button>}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
