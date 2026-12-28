'use client';

import { can, type Project } from '@editor/schema';
import { compileSequence, runJob } from '@editor/engine';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { assetKeys, useProjectAssets } from '@/entities/asset';
import { DocumentStore, useDocument, useSaveState, type Loaded } from '@/entities/document';
import { loadFont } from '@/entities/font';
import { loadLut } from '@/entities/look';
import { useProject, useProjectDocument } from '@/entities/project';
import { ModeSwitch } from '@/widgets/assistant/mode';
import { EditorProvider, EditorSession, installHotkeys, useEditor, useEditorState, type Panel } from '@/features/editor';
import { exportsBusy, refreshSources } from '@/features/export';
import { useUploads } from '@/features/upload';
import { useErrorText } from '@/shared/api/use-error-text';
import { ApiError } from '@/shared/api/client';
import { buttonClass, FormError, Spinner } from '@/shared/ui';
import { EditorDialogs } from '@/widgets/editor-dialogs';
import { ExportButton, ExportDialogs } from '@/widgets/export';
import { MediaLibrary } from '@/widgets/media-library';
import { Monitor } from '@/widgets/monitor';
import { RecordBar } from '@/widgets/recorder';
import { SidePanel } from '@/widgets/side-panel';
import { Timeline } from '@/widgets/timeline';

export function EditorView({ projectId }: { projectId: string }) {
  const t = useTranslations('projects');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const project = useProject(projectId);
  const doc = useProjectDocument(projectId);
  const error = project.error ?? doc.error;
  if (error && !(project.data && doc.data)) {
    return (
      <div className="grid justify-items-center gap-4 py-16">
        <FormError>{errorText(error)}</FormError>
        <a href="/projects" className={buttonClass()}>{t('title')}</a>
      </div>
    );
  }
  if (!project.data || !doc.data) return <Spinner label={app('loading')} />;
  return <Session key={projectId} project={project.data} initial={doc.data} />;
}

function Session({ project, initial }: { project: Project; initial: Loaded }) {
  const [session, setSession] = useState<EditorSession | null>(null);
  const readOnly = !can(project.role, 'edit') || project.state === 'trash';
  const start = useRef(initial);

  useEffect(() => {
    const store = new DocumentStore(project.id, start.current, readOnly);
    const s = new EditorSession(store);
    s.loadFont = (key) => loadFont(project.workspaceId, key);
    s.loadLut = (id) => loadLut(project.workspaceId, id);
    void s.ready();
    const off = installHotkeys(s);
    setSession(s);
    void store.recover().then((n) => { if (n) s.inform('recovered', { count: n }); });
    const warn = (e: BeforeUnloadEvent) => (store.busy || exportsBusy()) && e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => {
      removeEventListener('beforeunload', warn);
      off();
      s.dispose();
      store.close();
    };
  }, [project.id, project.workspaceId, readOnly]);

  if (!session) return null;
  return <EditorProvider session={session}><Workspace project={project} readOnly={readOnly} /></EditorProvider>;
}

function Workspace({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const t = useTranslations('editor');
  const p = useTranslations('projects');
  const s = useEditor();
  const doc = useDocument(s.doc);
  const save = useSaveState(s.doc);
  const queries = useQueryClient();
  const assets = useProjectAssets(project.id);
  const items = useUploads((x) => x.items);
  const maximized = useEditorState((x) => x.maximized);
  const [split, setSplit] = useState(48);
  const [busy, setBusy] = useState(false);

  const files = useMemo(() => Object.fromEntries(Object.values(items).filter((i) => !i.error).map((i) => [i.refId, i.file])), [items]);
  // Прогресс выгрузки меняет items много раз в секунду, а сами файлы те же.
  const fileKeys = Object.keys(files).join();
  useEffect(() => {
    s.setAssets(assets.data ?? [], files);
    refreshSources(project.id, s.specs());
  }, [s, project.id, assets.data, fileKeys]);

  // Файл могла добавить другая вкладка или восстановленная правка: список с сервера о нём ещё не знает.
  const refs = doc.mediaRefs;
  useEffect(() => {
    if (save !== 'saved' || !assets.data) return;
    const known = new Set(assets.data.map((a) => a.id));
    if (Object.values(refs).some((r) => r.assetId && !known.has(r.assetId))) void queries.invalidateQueries({ queryKey: assetKeys.project(project.id) });
  }, [save, refs]);

  const snapshot = async () => {
    setBusy(true);
    try {
      await s.ready();
      const r = await runJob({ type: 'still', scene: compileSequence(doc, s.sequence), tick: s.frame, sources: s.specs(), luts: s.lutTables(), fonts: s.fontBytes(), forceCopy: s.program?.forceCopy ?? false });
      const url = URL.createObjectURL(new Blob([r.buffer], { type: r.mime }));
      Object.assign(document.createElement('a'), { href: url, download: `${s.sequence.name.replace(/[\\/:*?"<>|]/g, '_')}-${Math.round(s.frame / s.step)}.png` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      console.error(e);
      s.inform('snapshotFailed');
    } finally {
      setBusy(false);
    }
  };

  const show = (panel: Panel) => (!maximized || maximized === panel ? '' : 'hidden');
  const full = maximized !== null;
  return (
    <div className="flex h-dvh min-h-[34rem] flex-col gap-px bg-line">
      <header className="flex items-center gap-4 bg-panel px-3 py-1.5">
        <a href={`/projects?workspace=${project.workspaceId}`} className="text-muted hover:underline">{p('title')}</a>
        <h1 className="mr-auto truncate font-semibold">{project.name}</h1>
        {project.state === 'trash' ? <p className="text-sm text-accent">{p('inTrash')}</p> : readOnly ? <p className="text-sm text-muted">{t('readOnly')}</p> : (
          <p role="status" className={`text-sm ${save === 'offline' ? 'text-accent' : 'text-muted'}`}>{t(`save.${save}`)}</p>
        )}
        {!readOnly && <ModeSwitch project={project} />}
        <button type="button" className="text-sm text-muted hover:text-text hover:underline max-sm:hidden" onClick={() => s.ui.setState({ dialog: { kind: 'history' } })}>{t('history')}</button>
        <button type="button" className="text-sm text-muted hover:text-text hover:underline max-sm:hidden" onClick={() => s.ui.setState({ dialog: { kind: 'keys' } })}>{t('keys.keys')}</button>
        <ExportButton projectId={project.id} readOnly={readOnly} />
      </header>
      {/* На телефоне панели идут столбцом: монитор, таймлайн, файлы. */}
      <div className={`grid min-h-0 flex-1 gap-px ${full ? '' : 'max-lg:grid-rows-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1.500fr)] lg:grid-cols-[minmax(15rem,1fr)_minmax(0,1.400fr)_minmax(0,1.400fr)]'}`} style={full ? undefined : { ['--split' as string]: split }} data-layout>
        <div className={`min-h-0 min-w-0 max-lg:order-3 ${show('library')}`}><MediaLibrary project={project} /></div>
        <div className={`grid min-h-0 min-w-0 max-lg:hidden ${maximized === 'source' ? 'max-lg:grid' : ''} ${show('source')}`}><SidePanel project={project} readOnly={readOnly} /></div>
        <div className={`grid min-h-0 min-w-0 max-lg:order-1 ${show('program')}`}><Monitor which="program" readOnly={readOnly} onSnapshot={() => void snapshot()} snapshotBusy={busy} /></div>
        <div className={`relative min-h-0 min-w-0 max-lg:order-2 lg:col-span-3 ${full && maximized === 'timeline' ? 'lg:col-span-1' : ''} ${show('timeline')}`}>
          {!full && (
            <div
              role="separator" aria-orientation="horizontal" aria-label={t('resize')} className="absolute inset-x-0 -top-1 z-2 h-2 cursor-row-resize touch-none hover:bg-accent/40 max-lg:hidden"
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const r = e.currentTarget.closest('[data-layout]')!.getBoundingClientRect();
                setSplit(Math.min(80, Math.max(25, ((e.clientY - r.top) / r.height) * 100)));
              }}
            />
          )}
          <Timeline workspaceId={project.workspaceId} />
        </div>
      </div>
      <RecordBar project={project} />
      <EditorDialogs />
      <ExportDialogs project={project} readOnly={readOnly} />
      <Notice />
    </div>
  );
}

function Notice() {
  const t = useTranslations('editor');
  const errorText = useErrorText();
  const s = useEditor();
  const n = useEditorState((x) => x.notice);
  useEffect(() => {
    if (!n) return;
    const timer = setTimeout(() => s.ui.setState((x) => (x.notice?.id === n.id ? { notice: null } : {})), 5000);
    return () => clearTimeout(timer);
  }, [n, s]);
  if (!n) return null;
  return (
    <p role={n.kind === 'error' ? 'alert' : 'status'} className={`fixed bottom-6 left-1/2 z-20 max-w-[90vw] -translate-x-1/2 rounded-md border bg-raised px-4 py-2 shadow-lg shadow-black/50 ${n.kind === 'error' ? 'border-bad' : 'border-line'}`}>
      {n.key === 'api' ? errorText(new ApiError((n.values?.error as never) ?? 'INTERNAL', 0)) : t(`notice.${n.key}`, n.values)}
    </p>
  );
}
