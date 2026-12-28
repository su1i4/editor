'use client';

import type { Project } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { assistantKeys, setAssistant, useAssistant } from '@/entities/assistant';
import { useEditor, useEditorState } from '@/features/editor';
import { ConsentDialog, useAllowed } from '@/features/assistant';

/** AS-01. «Без ИИ» или «Помощник», своё у каждого проекта. Новый человек начинает без ИИ. */
export function ModeSwitch({ project }: { project: Project }) {
  const t = useTranslations('assistant');
  const s = useEditor();
  const client = useQueryClient();
  const { data } = useAssistant(project.id);
  const allowed = useAllowed(project.workspaceId, ['material']);
  const side = useEditorState((x) => x.side);
  const [ask, setAsk] = useState(false);
  const mode = data?.mode ?? 'off';
  // Режим выключили, может быть в другой вкладке: панели больше нет.
  useEffect(() => { if (data && mode === 'off' && side === 'assistant') s.setSide('source'); }, [data, mode, side, s]);
  if (!data || data.hidden) return null;
  const set = async (next: 'off' | 'assist') => {
    client.setQueryData(assistantKeys.state(project.id), await setAssistant(project.id, { mode: next }));
    if (next === 'assist') s.setSide('assistant');
    void client.invalidateQueries({ queryKey: ['assistant', project.id, 'runs'] });
  };
  return (
    <>
      <select
        aria-label={t('mode')} value={mode} className="h-8 rounded bg-raised px-1.5 text-sm max-sm:hidden" data-mode
        onChange={(e) => { const next = e.target.value as 'off' | 'assist'; if (next === 'assist' && !allowed) setAsk(true); else set(next).catch(s.report); }}
      >
        {(['off', 'assist'] as const).map((m) => <option key={m} value={m}>{t(`modes.${m}`)}</option>)}
      </select>
      <ConsentDialog workspaceId={project.workspaceId} scopes={['material']} vendors={data.vendors} title={t('consent.title')} open={ask} onClose={() => setAsk(false)} then={() => set('assist')} />
    </>
  );
}
