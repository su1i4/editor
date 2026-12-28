'use client';

import type { ConsentScope } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { giveConsent, speechKeys, useConsents } from '@/entities/speech';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, Dialog, FormError } from '@/shared/ui';

/**
 * AS-05. Спрашивает разрешения, которых ещё нет, и только потом зовёт then.
 * Что, кому и зачем уйдёт, сказано до нажатия. vendors: все поставщики, включая запасного.
 */
export function ConsentDialog({ workspaceId, scopes, vendors, title, open, onClose, then }: { workspaceId: string; scopes: ConsentScope[]; vendors: string[]; title: string; open: boolean; onClose: () => void; then: () => void | Promise<void> }) {
  const t = useTranslations('assistant');
  const errorText = useErrorText();
  const client = useQueryClient();
  const given = useConsents(workspaceId).data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = scopes.filter((s) => !given?.some((c) => c.scope === s));
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const s of missing) client.setQueryData(speechKeys.consents(workspaceId), await giveConsent(workspaceId, s));
      await then();
      onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <div className="grid gap-3 text-sm" data-ai-consent>
        {missing.includes('material') && (
          <>
            <p>{t('consent.what')}</p>
            <ul className="grid list-disc gap-1 pl-5">{(['words', 'notes', 'frames', 'project'] as const).map((k) => <li key={k}>{t(`consent.${k}`)}</li>)}</ul>
            <p>{t('consent.who', { vendors: vendors.join(', ') || 'Anthropic, OpenAI' })}</p>
            <p>{t('consent.not')}</p>
          </>
        )}
        {missing.includes('analysis') && <p>{t('consent.analysis')}</p>}
        <p className="text-muted">{t('consent.back')}</p>
      </div>
      <FormError>{error}</FormError>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('no')}</Button>
        <Button variant="primary" disabled={busy || !given} onClick={() => void go()}>{t(missing.length ? 'consent.allow' : 'go')}</Button>
      </div>
    </Dialog>
  );
}
/** Все ли нужные разрешения уже даны. undefined: ещё не знаем. */
export function useAllowed(workspaceId: string, scopes: ConsentScope[]): boolean | undefined {
  const given = useConsents(workspaceId).data;
  return given && scopes.every((s) => given.some((c) => c.scope === s));
}
