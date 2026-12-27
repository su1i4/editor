'use client';

import { EXPORT_FORMATS, fileNameOf, resolveExport, type ExportError, type ExportSettings, type Rational, type Tick } from '@editor/schema';
import { clearOldExports, dropExport, ExportProblem, startExport, type FontBytes, type Luts, type Scene, type SourceSpec } from '@editor/engine';
import { create } from 'zustand';
import { createExport } from '@/entities/export';
import { api } from '@/shared/api/client';

export type ExportJob = {
  id: string;
  projectId: string;
  name: string;
  settings: ExportSettings;
  sequence: { id: string; width: number; height: number; fps: Rational };
  version: number;
  scene: Scene;
  sources: Record<string, SourceSpec>;
  luts: Luts;
  fonts: FontBytes;
  from: Tick;
  to: Tick;
  allowProxy: boolean;
  forceCopy: boolean;
};
export type LocalExport = ExportJob & {
  status: 'waiting' | 'running' | 'done' | 'failed' | 'canceled';
  progress: number;
  startedAt: number;
  error: ExportError | null;
  file: { url: string; size: number } | null;
};

type State = { jobs: LocalExport[] };
export const useExportQueue = create<State>(() => ({ jobs: [] }));

const patch = (id: string, p: Partial<LocalExport>) => useExportQueue.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }));
const find = (id: string) => useExportQueue.getState().jobs.find((j) => j.id === id);
export const exportsBusy = () => useExportQueue.getState().jobs.some((j) => j.status === 'waiting' || j.status === 'running');

let running: { id: string; abort: AbortController; refresh: (s: Record<string, SourceSpec>) => void } | null = null;
/** Подписанные ссылки обновляются, пока ролик ждёт своей очереди или пишется. */
const latest = new Map<string, Record<string, SourceSpec>>();
export function refreshSources(projectId: string, sources: Record<string, SourceSpec>): void {
  latest.set(projectId, sources);
  if (running && find(running.id)?.projectId === projectId) running.refresh(sources);
}

const HEARTBEAT_MS = 30_000;
const tempName = (j: ExportJob) => `${j.id}.${EXPORT_FORMATS[j.settings.format].ext}`;

/** История на сервере не должна мешать самому экспорту: без сети ролик всё равно сделается. */
const report = (j: LocalExport, body: object) => api(`/projects/${j.projectId}/exports/${j.id}`, { method: 'PATCH', body }).catch(() => {});

let cleaned = false;
export function enqueue(jobs: ExportJob[]): void {
  if (!cleaned) void clearOldExports();
  cleaned = true;
  useExportQueue.setState((s) => ({ jobs: [...s.jobs, ...jobs.map((j) => ({ ...j, status: 'waiting' as const, progress: 0, startedAt: 0, error: null, file: null }))] }));
  void drain();
}

async function drain(): Promise<void> {
  if (running) return;
  const job = useExportQueue.getState().jobs.find((j) => j.status === 'waiting');
  if (!job) return;
  const abort = new AbortController();
  running = { id: job.id, abort, refresh: () => {} };
  patch(job.id, { status: 'running', startedAt: Date.now() });
  const known = createExport(job.projectId, {
    id: job.id, runner: 'browser', name: job.name, version: job.version, sequenceId: job.sequence.id, from: job.from, to: job.to, settings: job.settings,
  }).then(() => true, () => false);
  const beat = setInterval(() => void known.then((ok) => void (ok && report(job, { status: 'running', progress: find(job.id)?.progress ?? 0 }))), HEARTBEAT_MS);
  let last: object;
  try {
    const current = latest.get(job.projectId) ?? {};
    const run = startExport({
      scene: job.scene, sources: { ...job.sources, ...Object.fromEntries(Object.entries(current).filter(([id]) => id in job.sources)) }, luts: job.luts, fonts: job.fonts, from: job.from, to: job.to,
      settings: resolveExport(job.settings, job.sequence), forceCopy: job.forceCopy, allowProxy: job.allowProxy, fileName: tempName(job),
    }, { signal: abort.signal, onProgress: (progress) => patch(job.id, { progress }) });
    running.refresh = run.refresh;
    const { file } = await run.done;
    patch(job.id, { status: 'done', progress: 1, file: { url: URL.createObjectURL(file), size: file.size } });
    last = { status: 'done', progress: 1, size: file.size };
    download(job.id);
  } catch (e) {
    const canceled = e instanceof DOMException && e.name === 'AbortError';
    const error = e instanceof ExportProblem ? e.code : 'RENDER_FAILED';
    if (!canceled) console.error('Экспорт', e);
    void dropExport(tempName(job));
    patch(job.id, canceled ? { status: 'canceled' } : { status: 'failed', error });
    last = canceled ? { status: 'canceled' } : { status: 'failed', error };
  } finally {
    clearInterval(beat);
    running = null;
  }
  void known.then((ok) => void (ok && report(job, last)));
  void drain();
}

export function cancelLocal(id: string): void {
  if (running?.id === id) running.abort.abort();
  else if (find(id)?.status === 'waiting') patch(id, { status: 'canceled' });
}

export function forgetLocal(id: string): void {
  const j = find(id);
  if (!j) return;
  cancelLocal(id);
  if (j.file) {
    URL.revokeObjectURL(j.file.url);
    void dropExport(tempName(j));
  }
  useExportQueue.setState((s) => ({ jobs: s.jobs.filter((x) => x.id !== id) }));
}

export function download(id: string): void {
  const j = find(id);
  if (j?.file) Object.assign(document.createElement('a'), { href: j.file.url, download: fileNameOf(j.name, j.settings.format) }).click();
}
