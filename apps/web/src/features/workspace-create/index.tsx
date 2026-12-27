'use client';

import { workspaceSchema } from '@editor/schema';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { workspaceKeys } from '@/entities/workspace';
import { api } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, Dialog, FormError, TextField } from '@/shared/ui';

export function CreateWorkspaceDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const t = useTranslations('nav');
  return (
    <Dialog open={open} title={t('newWorkspace')} onClose={onClose}>
      <Form onClose={onClose} onCreated={onCreated} />
    </Dialog>
  );
}

function Form({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const t = useTranslations('workspace');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => api('/workspaces', { method: 'POST', body: { name }, schema: workspaceSchema }),
    onSuccess: async (w) => {
      await client.invalidateQueries({ queryKey: workspaceKeys.all });
      onClose();
      onCreated(w.id);
    },
  });
  return (
    <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
      <TextField label={t('name')} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus required />
      <FormError>{create.error && errorText(create.error)}</FormError>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{app('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={create.isPending || !name.trim()}>{t('create')}</Button>
      </div>
    </form>
  );
}
