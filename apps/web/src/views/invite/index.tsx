'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import { api } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { useHashToken } from '@/shared/lib/use-hash-token';
import { Button, FormError } from '@/shared/ui';

export function InviteView() {
  const t = useTranslations();
  const errorText = useErrorText();
  const client = useQueryClient();
  const router = useRouter();
  const token = useHashToken();
  const accept = useMutation({
    mutationFn: () => api('/invitations/accept', { method: 'POST', body: { token }, schema: z.object({ workspaceId: z.string() }) }),
    onSuccess: async ({ workspaceId }) => {
      await client.invalidateQueries();
      router.replace(`/projects?workspace=${workspaceId}`);
    },
  });
  return (
    <div className="mx-auto grid max-w-md gap-5 py-10">
      <h1 className="text-2xl font-semibold">{t('workspace.acceptTitle')}</h1>
      {token === null ? (
        <FormError>{t('auth.badLink')}</FormError>
      ) : (
        <>
          <p>{t('workspace.acceptText')}</p>
          <FormError>{accept.error && errorText(accept.error)}</FormError>
          <Button variant="primary" disabled={!token || accept.isPending || accept.isSuccess} onClick={() => accept.mutate()}>{t('workspace.accept')}</Button>
        </>
      )}
    </div>
  );
}
