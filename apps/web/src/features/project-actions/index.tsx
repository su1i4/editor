'use client';

import { can, projectSchema, type Project } from '@editor/schema';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { projectKeys } from '@/entities/project';
import { api } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, Dialog, FormError, Menu, TextField, type MenuItem } from '@/shared/ui';

type Call = { method: string; path: string; body?: unknown };

export function ProjectActions({ project, onError }: { project: Project; onError: (text: string) => void }) {
  const t = useTranslations('projects');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const client = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(project.name);

  const call = useMutation({
    mutationFn: (c: Call) => api(`/projects/${project.id}${c.path}`, { method: c.method, body: c.body, schema: projectSchema }),
    onSuccess: () => {
      setRenaming(false);
      return client.invalidateQueries({ queryKey: projectKeys.all });
    },
    onError: (e, c) => c.method !== 'PATCH' && onError(errorText(e)),
  });
  if (!can(project.role, 'edit')) return null;

  const post = (path: string, body?: unknown) => () => call.mutate({ method: 'POST', path, body });
  const remove: MenuItem = { label: t('toTrash'), danger: true, onSelect: () => call.mutate({ method: 'DELETE', path: '' }) };
  const items: MenuItem[] =
    project.state === 'trash'
      ? [{ label: t('restore'), onSelect: post('/restore') }]
      : [
          { label: t('rename'), onSelect: () => { call.reset(); setName(project.name); setRenaming(true); } },
          { label: t('duplicate'), onSelect: post('/duplicate', { name: t('copyName', { name: project.name }).slice(0, 200) }) },
          project.state === 'archived'
            ? { label: t('unarchive'), onSelect: post('/unarchive') }
            : { label: t('archive'), onSelect: post('/archive') },
          remove,
        ];

  return (
    <>
      <Menu label={t('actions', { name: project.name })} items={items} />
      <Dialog open={renaming} title={t('rename')} onClose={() => setRenaming(false)}>
        <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) call.mutate({ method: 'PATCH', path: '', body: { name } }); }}>
          <TextField label={t('name')} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus required />
          <FormError>{call.error && errorText(call.error)}</FormError>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setRenaming(false)}>{app('cancel')}</Button>
            <Button type="submit" variant="primary" disabled={call.isPending || !name.trim()}>{app('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
