'use client';

import { createProjectSchema, FRAME_RATE_KEYS, PRESET_KEYS, projectSchema, SEQUENCE_PRESETS, type PresetKey } from '@editor/schema';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FrameShape, projectKeys } from '@/entities/project';
import { api } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, Dialog, FormError, SelectField, TextField } from '@/shared/ui';

export function CreateProjectDialog({ workspaceId, open, onClose }: { workspaceId: string; open: boolean; onClose: () => void }) {
  const t = useTranslations('projects');
  return (
    <Dialog open={open} title={t('new')} onClose={onClose}>
      <Form workspaceId={workspaceId} onClose={onClose} />
    </Dialog>
  );
}

function Form({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const t = useTranslations('projects');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [preset, setPreset] = useState<PresetKey>('youtube1080');
  const [frameRate, setFrameRate] = useState('30');
  const create = useMutation({
    mutationFn: () =>
      api(`/workspaces/${workspaceId}/projects`, {
        method: 'POST',
        body: createProjectSchema.parse({ name: name.trim() || t('defaultName'), preset, frameRate }),
        schema: projectSchema,
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: projectKeys.all });
      onClose();
    },
  });
  return (
    <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <FrameShape summary={SEQUENCE_PRESETS[preset]} className="rounded-md" />
      <TextField label={t('name')} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('defaultName')} maxLength={200} autoFocus />
      <SelectField label={t('format')} value={preset} onChange={(e) => setPreset(e.target.value as PresetKey)}>
        {PRESET_KEYS.map((k) => <option key={k} value={k}>{t(`preset.${k}`)}</option>)}
      </SelectField>
      <SelectField label={t('frameRate')} value={frameRate} onChange={(e) => setFrameRate(e.target.value)}>
        {FRAME_RATE_KEYS.map((k) => <option key={k}>{k}</option>)}
      </SelectField>
      <FormError>{create.error && errorText(create.error)}</FormError>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{app('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={create.isPending}>{t('create')}</Button>
      </div>
    </form>
  );
}
