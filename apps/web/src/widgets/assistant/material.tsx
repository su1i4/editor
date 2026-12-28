'use client';

import { formatTimecode, preparePrice, type Found, type Project } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { assistantKeys, materialBusy, prepareMaterial, searchMaterial, useMaterial } from '@/entities/assistant';
import { ConsentDialog } from '@/features/assistant';
import { useEditor, useSequence } from '@/features/editor';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, FormError } from '@/shared/ui';
import { Frame } from './run';

/** Разбор материала и поиск по нему (AS-17, AI-07). Разбор запускает человек: кто не пользуется ИИ, за него не платит. */
export function Material({ project, readOnly, vendors }: { project: Project; readOnly: boolean; vendors: string[] }) {
  const t = useTranslations('assistant');
  const errorText = useErrorText();
  const client = useQueryClient();
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const m = useMaterial(project.id).data;
  const [ask, setAsk] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string | null>(null);
  const byAsset = useMemo(() => new Map(Object.values(doc.mediaRefs).filter((r) => !r.matteOf).map((r) => [r.assetId, r])), [doc.mediaRefs]);
  const files = (m?.files ?? []).filter((f) => byAsset.has(f.assetId));
  const describes = !!m?.describes;
  const missing = files.filter((f) => !f.shots || (describes && !f.described));
  const price = describes ? missing.filter((f) => byAsset.get(f.assetId)?.kind === 'video').reduce((n, f) => n + preparePrice(f.duration), 0) : 0;
  const busy = materialBusy(m);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setFound(null); return; }
    const stop = new AbortController();
    const timer = setTimeout(() => { searchMaterial(project.id, q, stop.signal).then((r) => { setFound(r); setError(null); }, (e: unknown) => { if (!stop.signal.aborted) setError(errorText(e)); }); }, 300);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [query, project.id]);
  const open = (r: Found['results'][number]) => {
    const ref = byAsset.get(r.assetId);
    if (!ref) return;
    s.openSource(ref.id);
    s.ui.setState((st) => ({ sourceMarks: { ...st.sourceMarks, [ref.id]: { in: r.from, out: r.to } } }));
    s.seek(r.from, 'source');
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-sm" data-material>
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('searchPlaceholder')} aria-label={t('search')} maxLength={300} className="h-10 shrink-0 rounded-md border border-line bg-bg px-3" />
      {found && (
        <ul className="grid gap-1" data-found>
          {!found.results.length && <li className="text-muted">{t('nothing')}</li>}
          {found.results.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => open(r)} className="flex w-full items-center gap-2 rounded p-1.5 text-left hover:bg-raised">
                {r.thumb ? <img src={r.thumb} alt="" crossOrigin="anonymous" className="h-9 w-16 shrink-0 rounded bg-bg object-cover" /> : <Frame mediaRefId={byAsset.get(r.assetId)?.id ?? ''} at={(r.from + r.to) / 2} />}
                <span className="min-w-0 flex-1"><span className="line-clamp-2">{r.text}</span><span className="block truncate text-xs text-muted tabular-nums">{formatTimecode(r.from, sequence.fps)} {byAsset.get(r.assetId)?.name}</span></span>
              </button>
            </li>
          ))}
          {!found.byMeaning && found.results.length > 0 && <li className="text-xs text-muted">{t('wordsOnly')}</li>}
        </ul>
      )}
      {!found && m && (
        <section className="grid gap-2">
          <h3 className="font-medium">{t('prepareTitle')}</h3>
          <p className="text-muted">{t(describes ? 'prepareHint' : 'prepareHintLocal')}</p>
          <ul className="grid gap-1">
            {files.map((f) => {
              const job = m.jobs.find((j) => j.assetId === f.assetId);
              const active = job && (job.status === 'queued' || job.status === 'running');
              return (
                <li key={f.assetId} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{byAsset.get(f.assetId)!.name}</span>
                  {active ? <><progress value={job.progress} max={1} aria-label={t('prepareTitle')} className="h-1.5 w-20 accent-accent" /><span className="text-xs text-muted">{t(`jobs.${job.type}`)}</span></>
                    : job?.status === 'failed' ? <span className="text-xs text-bad">{t(`jobErrors.${job.error ?? 'SHOTS_FAILED'}`)}</span>
                      : <span className="text-xs text-muted">{[f.speech && t('has.speech'), f.shots && t('has.shots'), f.described && byAsset.get(f.assetId)?.kind === 'video' && t('has.described')].filter(Boolean).join(', ') || t('has.nothing')}</span>}
                </li>
              );
            })}
            {!files.length && <li className="text-muted">{t('noFiles')}</li>}
          </ul>
          {!m.available ? <p className="text-muted">{t('prepareOff')}</p> : !readOnly && missing.length > 0 && <Button variant="primary" className="justify-self-start" disabled={busy} onClick={() => setAsk(true)}>{price ? t('preparePaid', { count: price }) : t('prepare')}</Button>}
        </section>
      )}
      <FormError>{error}</FormError>
      <ConsentDialog
        workspaceId={project.workspaceId} scopes={describes ? ['analysis', 'material'] : ['analysis']} vendors={vendors} title={t('prepareTitle')} open={ask} onClose={() => setAsk(false)}
        then={async () => { client.setQueryData(assistantKeys.material(project.id), await prepareMaterial(project.id, { assetIds: missing.map((f) => f.assetId), describe: describes })); void client.invalidateQueries({ queryKey: assistantKeys.state(project.id) }); }}
      />
    </div>
  );
}
