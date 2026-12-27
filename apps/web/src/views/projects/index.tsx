'use client';

import { can, PROJECT_STATES, type ProjectState } from '@editor/schema';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useDeferredValue, useState } from 'react';
import { useProjects } from '@/entities/project';
import { useWorkspaces } from '@/entities/workspace';
import { CreateProjectDialog } from '@/features/project-create';
import { CreateWorkspaceDialog } from '@/features/workspace-create';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, buttonClass, FormError, SelectField, Spinner } from '@/shared/ui';
import { ProjectGrid } from '@/widgets/project-grid';

const NEW = 'new';

export function ProjectsView() {
  const t = useTranslations();
  const errorText = useErrorText();
  const router = useRouter();
  const wanted = useSearchParams().get('workspace');
  const workspaces = useWorkspaces();
  const [creating, setCreating] = useState(false);

  if (workspaces.isPending) return <Spinner label={t('app.loading')} />;
  if (workspaces.error) return <FormError>{errorText(workspaces.error)}</FormError>;
  const workspace = workspaces.data.find((w) => w.id === wanted) ?? workspaces.data[0];
  if (!workspace) return null;
  const open = (id: string) => router.replace(`/projects?workspace=${id}`);

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-64">
          <SelectField label={t('nav.workspace')} value={workspace.id} onChange={(e) => (e.target.value === NEW ? setCreating(true) : open(e.target.value))}>
            {workspaces.data.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            <option value={NEW}>+ {t('nav.newWorkspace')}</option>
          </SelectField>
        </div>
        <Link href={`/workspaces/${workspace.id}`} className={buttonClass('quiet')}>{t('nav.team')}</Link>
      </div>
      <Projects key={workspace.id} workspaceId={workspace.id} editable={can(workspace.role, 'edit')} />
      <CreateWorkspaceDialog open={creating} onClose={() => setCreating(false)} onCreated={open} />
    </div>
  );
}

function Projects({ workspaceId, editable }: { workspaceId: string; editable: boolean }) {
  const t = useTranslations('projects');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const [state, setState] = useState<ProjectState>('active');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = useDeferredValue(search.trim());
  const list = useProjects(workspaceId, state, query);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const empty = () => {
    if (query) return <p className="text-muted">{t('emptySearch', { query })}</p>;
    if (state !== 'active') return <p className="text-muted">{t(state === 'trash' ? 'emptyTrash' : 'emptyArchived')}</p>;
    if (!editable) return <p className="text-muted">{t('emptyReadonly')}</p>;
    return (
      <>
        <h2 className="text-lg font-semibold">{t('emptyActive')}</h2>
        <p className="max-w-md text-muted">{t('emptyActiveText')}</p>
        <Button variant="primary" onClick={() => setCreating(true)}>{t('new')}</Button>
      </>
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-semibold">{t('title')}</h1>
        <input type="search" aria-label={t('search')} placeholder={t('search')} value={search} onChange={(e) => setSearch(e.target.value)} maxLength={200} className="min-h-10 w-full rounded-md border border-line bg-bg px-3 sm:w-56" />
        {editable && <Button variant="primary" className="min-h-10" onClick={() => setCreating(true)}>{t('new')}</Button>}
      </div>
      <div className="flex gap-1">
        {PROJECT_STATES.map((s) => (
          <button key={s} type="button" aria-pressed={s === state} onClick={() => setState(s)} className="min-h-9 rounded-md px-3 text-muted hover:bg-panel aria-pressed:bg-raised aria-pressed:text-text">{t(s)}</button>
        ))}
      </div>
      <FormError>{error ?? (list.error && errorText(list.error))}</FormError>
      {list.isPending ? (
        <Spinner label={app('loading')} />
      ) : items.length ? (
        <div className={list.isPlaceholderData ? 'opacity-60' : undefined}><ProjectGrid projects={items} onError={setError} /></div>
      ) : (
        !list.error && <div className="grid justify-items-center gap-3 py-16 text-center">{empty()}</div>
      )}
      {list.hasNextPage && <Button className="justify-self-center" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>{t('more')}</Button>}
      <CreateProjectDialog workspaceId={workspaceId} open={creating} onClose={() => { setCreating(false); setState('active'); setError(null); }} />
    </>
  );
}
