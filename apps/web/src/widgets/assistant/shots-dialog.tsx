'use client';

import type { Shots } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { assistantKeys, loadShots, materialBusy, prepareMaterial, useAiHidden, useMaterial } from '@/entities/assistant';
import { useEditor, useSequence } from '@/features/editor';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, Dialog, FormError, SelectField } from '@/shared/ui';
import { ConsentDialog, useAllowed } from '@/features/assistant';
import { cutAtShots, FRAMES, frameVersion, type FrameFormat } from './frame';

/** CL-30 и TL-24. Планы и лица считает наш сервер один раз на файл. Без них кадр ведётся по середине, а склейки искать нечем. */
export function ShotsDialog({ kind, workspaceId, onClose }: { kind: 'frame' | 'cuts' | null; workspaceId: string; onClose: () => void }) {
  const t = useTranslations('assistant');
  return <Dialog open={kind !== null} title={t(kind === 'cuts' ? 'cutsTitle' : 'frameTitle')} onClose={onClose}>{kind && <Body kind={kind} workspaceId={workspaceId} onClose={onClose} />}</Dialog>;
}

function Body({ kind, workspaceId, onClose }: { kind: 'frame' | 'cuts'; workspaceId: string; onClose: () => void }) {
  const t = useTranslations('assistant');
  const errorText = useErrorText();
  const s = useEditor();
  const client = useQueryClient();
  const { doc, sequence } = useSequence();
  const projectId = s.doc.projectId;
  const hidden = useAiHidden(workspaceId);
  const m = useMaterial(projectId, !hidden).data;
  const allowed = useAllowed(workspaceId, ['analysis']);
  const [format, setFormat] = useState<FrameFormat>(sequence.width > sequence.height ? '9:16' : '16:9');
  const [ask, setAsk] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = kind === 'cuts' ? s.selected() : Object.values(sequence.items);
  const assets = useMemo(() => [...new Set(items.filter((i) => i.mediaRefId && doc.mediaRefs[i.mediaRefId]?.kind === 'video').map((i) => doc.mediaRefs[i.mediaRefId!]!.assetId))], [items, doc.mediaRefs]);
  const missing = assets.filter((a) => m?.files.some((f) => f.assetId === a && !f.shots));
  const busy = materialBusy(m) || waiting;
  const finish = async () => {
    const shots: Shots = hidden || !assets.length ? [] : await loadShots(projectId);
    if (kind === 'frame') { if (frameVersion(s, shots, format, t('frameName', { name: sequence.name, format }), t('frameLabel', { format }))) onClose(); return; }
    const n = cutAtShots(s, shots, t('cutsLabel'));
    if (n) { s.inform('cutsFound', { count: n }); onClose(); } else setError(t('noCuts'));
  };
  const run = (f: () => Promise<void>) => { setError(null); f().catch((e: unknown) => setError(errorText(e))); };
  const prepare = async () => { client.setQueryData(assistantKeys.material(projectId), await prepareMaterial(projectId, { assetIds: missing, describe: false })); setWaiting(true); };
  // Разбор кончился: делаем то, ради чего его ждали.
  useEffect(() => {
    if (!waiting || materialBusy(m) || !m) return;
    setWaiting(false);
    if (missing.length === assets.length && missing.length) { setError(t('jobErrors.SHOTS_FAILED')); return; }
    run(finish);
  }, [waiting, m]);
  const job = m?.jobs.find((j) => assets.includes(j.assetId));
  if (kind === 'cuts' && !assets.length) return <><p>{t('chooseVideo')}</p><div className="flex justify-end"><Button onClick={onClose}>{t('close')}</Button></div></>;
  const can = !hidden && !!m?.available;
  return (
    <>
      {kind === 'frame' && <SelectField label={t('frameFormat')} value={format} onChange={(e) => setFormat(e.target.value as FrameFormat)}>{(Object.keys(FRAMES) as FrameFormat[]).map((f) => <option key={f} value={f}>{f}</option>)}</SelectField>}
      <p className="text-sm text-muted">{busy ? t('looking') : missing.length ? (can ? t(kind === 'frame' ? 'needFaces' : 'needShots', { count: missing.length }) : t(kind === 'frame' ? 'middleOnly' : 'prepareOff')) : t(kind === 'frame' ? 'frameHint' : 'cutsHint')}</p>
      {busy && <progress value={job?.progress ?? 0} max={1} className="h-1.5 w-full accent-accent" aria-label={t('looking')} />}
      <FormError>{error}</FormError>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>{t('close')}</Button>
        {kind === 'frame' && missing.length > 0 && !busy && <Button onClick={() => run(finish)}>{t('byMiddle')}</Button>}
        {missing.length > 0 ? can && <Button variant="primary" disabled={busy} onClick={() => (allowed ? run(prepare) : setAsk(true))}>{t(kind === 'frame' ? 'findFaces' : 'findCuts')}</Button>
          : <Button variant="primary" disabled={busy || (kind === 'cuts' && !m)} onClick={() => run(finish)}>{t(kind === 'frame' ? 'makeVersion' : 'cut')}</Button>}
      </div>
      <ConsentDialog workspaceId={workspaceId} scopes={['analysis']} vendors={[]} title={t('prepareTitle')} open={ask} onClose={() => setAsk(false)} then={prepare} />
    </>
  );
}
