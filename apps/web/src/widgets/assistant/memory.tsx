'use client';

import { MEMORY_LIMIT, type Memory as Rule, type Project } from '@editor/schema';
import { can } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { assistantKeys, forget, remember, useMemory } from '@/entities/assistant';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, FormError } from '@/shared/ui';

/** AS-19. Правила на будущее: список виден, правится и удаляется. */
export function Memory({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const t = useTranslations('assistant');
  const errorText = useErrorText();
  const client = useQueryClient();
  const { data } = useMemory(project.workspaceId);
  const [text, setText] = useState('');
  const [scope, setScope] = useState<Rule['scope']>('project');
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (f: () => Promise<unknown>) => { setError(null); try { await f(); await client.invalidateQueries({ queryKey: assistantKeys.memory(project.workspaceId) }); return true; } catch (e) { setError(errorText(e)); return false; } };
  const list = (data ?? []).filter((m) => m.scope !== 'project' || m.projectId === project.id);
  const put = (body: string, where: Rule['scope']) => remember(project.workspaceId, { scope: where, text: body, ...(where === 'project' ? { projectId: project.id } : {}) });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-sm" data-memory>
      <p className="text-muted">{t('memoryHint')}</p>
      <ul className="grid divide-y divide-line">
        {list.map((m) => (
          <li key={m.id} className="flex items-start gap-2 py-2">
            {edit?.id === m.id ? (
              <form className="flex flex-1 gap-1.5" onSubmit={(e) => { e.preventDefault(); const next = edit.text.trim(); if (next) void act(async () => { if (next !== m.text) { await put(next, m.scope); await forget(project.workspaceId, m.id); } setEdit(null); }); }}>
                <input autoFocus aria-label={t('rule')} value={edit.text} maxLength={300} onChange={(e) => setEdit({ id: m.id, text: e.target.value })} className="h-9 min-w-0 flex-1 rounded-md border border-line bg-bg px-2.5" /><Button type="submit">{t('save')}</Button>
              </form>
            ) : (
              <>
                <div className="min-w-0 flex-1"><p className="break-words">{m.text}</p><p className="text-xs text-muted">{t(`scopes.${m.scope}`)}</p></div>
                {!readOnly && <><Button variant="quiet" className="min-h-7 px-2" onClick={() => setEdit({ id: m.id, text: m.text })}>{t('change')}</Button><Button variant="quiet" className="min-h-7 px-2" onClick={() => void act(() => forget(project.workspaceId, m.id))}>{t('forget')}</Button></>}
              </>
            )}
          </li>
        ))}
        {data && !list.length && <li className="py-2 text-muted">{t('noRules')}</li>}
      </ul>
      {!readOnly && list.length < MEMORY_LIMIT * 3 && (
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void act(() => put(text.trim(), scope)).then((ok) => { if (ok) setText(''); }); }}>
          <input aria-label={t('rule')} placeholder={t('rulePlaceholder')} value={text} maxLength={300} onChange={(e) => setText(e.target.value)} className="h-9 rounded-md border border-line bg-bg px-2.5" />
          <div className="flex gap-1.5">
            <select aria-label={t('ruleFor')} value={scope} onChange={(e) => setScope(e.target.value as Rule['scope'])} className="h-9 rounded bg-raised px-1.5">{(['project', 'user', ...(can(project.role, 'manage') ? ['workspace' as const] : [])] as const).map((x) => <option key={x} value={x}>{t(`scopes.${x}`)}</option>)}</select>
            <Button type="submit" disabled={!text.trim()}>{t('add')}</Button>
          </div>
        </form>
      )}
      <FormError>{error}</FormError>
    </div>
  );
}
