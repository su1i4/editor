'use client';

import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, type ReactNode } from 'react';
import { useLogout, useMe } from '@/entities/session';
import { api, ApiError } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, FormError, Spinner } from '@/shared/ui';

/** Пускает только после входа. Годится и для редактора, у которого своя шапка. */
export function SignedIn({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const me = useMe();
  const signedOut = me.error instanceof ApiError && me.error.code === 'UNAUTHORIZED';

  useEffect(() => {
    if (signedOut) location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}${location.hash}`);
  }, [signedOut]);

  // Кнопка «Назад» после выхода достаёт страницу из памяти браузера вместе с чужими данными.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => e.persisted && location.reload();
    addEventListener('pageshow', onShow);
    return () => removeEventListener('pageshow', onShow);
  }, []);

  if (me.isPending || signedOut) return <Spinner label={t('app.loading')} />;
  if (me.error) {
    return (
      <div className="grid justify-items-center gap-4 py-16">
        <FormError>{errorText(me.error)}</FormError>
        <Button onClick={() => me.refetch()}>{t('app.retry')}</Button>
      </div>
    );
  }
  return children;
}

/** Шапка всех страниц кабинета. */
export function AppShell({ children }: { children: ReactNode }) {
  return <SignedIn><Shell>{children}</Shell></SignedIn>;
}

function Shell({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const me = useMe();
  const logout = useLogout();
  return (
    <>
      <header className="border-b border-line bg-panel">
        <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2.5">
          <Link href="/projects" className="mr-auto font-semibold">{t('app.name')}</Link>
          <Link href="/projects" className="py-1.5 hover:underline">{t('nav.projects')}</Link>
          <a href="/lab" className="py-1.5 hover:underline">{t('app.lab')}</a>
          <Link href="/settings" className="py-1.5 hover:underline">{t('nav.settings')}</Link>
          <button type="button" className="py-1.5 text-muted hover:underline" disabled={logout.isPending} onClick={() => logout.mutate()}>{t('nav.logout')}</button>
        </nav>
      </header>
      {me.data && !me.data.emailVerified && <VerifyBanner email={me.data.email} />}
      <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </>
  );
}

function VerifyBanner({ email }: { email: string }) {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const resend = useMutation({ mutationFn: () => api('/auth/verify/resend', { method: 'POST' }) });
  return (
    <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-1 px-4 pt-4 text-muted">
      <p>{t('verifyBanner', { email })}</p>
      {resend.isSuccess ? (
        <p role="status" className="text-good">{t('resent')}</p>
      ) : (
        <button type="button" className="text-text underline" disabled={resend.isPending} onClick={() => resend.mutate()}>{t('resend')}</button>
      )}
      <FormError>{resend.error && errorText(resend.error)}</FormError>
    </div>
  );
}
