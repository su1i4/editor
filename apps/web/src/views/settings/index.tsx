'use client';

import { changePasswordSchema, LOCALES, meSchema, type Locale, type Me } from '@editor/schema';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMe, useSessions } from '@/entities/session';
import { revokeConsent, speechKeys, useConsents } from '@/entities/speech';
import { useWorkspaces } from '@/entities/workspace';
import { api } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { saveLocale } from '@/shared/i18n/set-locale';
import { formatAgo } from '@/shared/lib/dates.mjs';
import { Button, FormError, SelectField, TextField } from '@/shared/ui';

const LANGUAGE: Record<Locale, string> = { ru: 'Русский', ky: 'Кыргызча', en: 'English' };

export function SettingsView() {
  const t = useTranslations('settings');
  const me = useMe();
  if (!me.data) return null;
  return (
    <div className="grid max-w-xl gap-10">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <Profile me={me.data} />
      <Password />
      <Devices />
      <Consents />
    </div>
  );
}

function Profile({ me }: { me: Me }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const client = useQueryClient();
  const router = useRouter();
  const [name, setName] = useState(me.name);
  const [locale, setLocale] = useState(me.locale);
  const save = useMutation({
    mutationFn: () => api('/me', { method: 'PATCH', body: { name, locale }, schema: meSchema }),
    onSuccess: (next) => {
      client.setQueryData(['me'], next);
      if (saveLocale(next.locale)) router.refresh();
    },
  });
  return (
    <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
      <h2 className="text-lg font-semibold">{t('settings.profile')}</h2>
      <TextField label={t('auth.email')} value={me.email} readOnly />
      <TextField label={t('auth.name')} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoComplete="name" required />
      <SelectField label={t('app.language')} value={locale} onChange={(e) => setLocale(e.target.value as Locale)}>
        {LOCALES.map((l) => <option key={l} value={l}>{LANGUAGE[l]}</option>)}
      </SelectField>
      <FormError>{save.error && errorText(save.error)}</FormError>
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={save.isPending || !name.trim()}>{t('app.save')}</Button>
        {save.isSuccess && <span role="status" className="text-good">{t('app.saved')}</span>}
      </div>
    </form>
  );
}

function Password() {
  const t = useTranslations();
  const errorText = useErrorText();
  const client = useQueryClient();
  const [bad, setBad] = useState(false);
  const change = useMutation({
    mutationFn: (body: { current: string; next: string }) => api('/me/password', { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['me', 'sessions'] }),
  });
  return (
    <form noValidate className="grid gap-5" onSubmit={(e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const r = changePasswordSchema.safeParse(Object.fromEntries(new FormData(form)));
      setBad(!r.success);
      if (r.success) change.mutate(r.data, { onSuccess: () => form.reset() });
    }}>
      <h2 className="text-lg font-semibold">{t('settings.password')}</h2>
      <TextField label={t('settings.currentPassword')} name="current" type="password" autoComplete="current-password" required />
      <TextField label={t('auth.newPassword')} name="next" type="password" autoComplete="new-password" hint={t('auth.passwordHint')} invalid={bad} required />
      <FormError>{change.error && errorText(change.error)}</FormError>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={change.isPending}>{t('settings.changePassword')}</Button>
        {change.isSuccess && <span role="status" className="text-good">{t('settings.passwordDone')}</span>}
      </div>
    </form>
  );
}

/** «Chrome, Windows» вместо длинной строки браузера. */
function deviceName(ua: string): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const system = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, system].filter(Boolean).join(', ');
}

function Devices() {
  const t = useTranslations('settings');
  const errorText = useErrorText();
  const locale = useLocale();
  const now = useNow();
  const client = useQueryClient();
  const sessions = useSessions();
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/me/sessions/${id}`, { method: 'DELETE' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['me', 'sessions'] }),
  });
  return (
    <section className="grid gap-4">
      <h2 className="text-lg font-semibold">{t('devices')}</h2>
      <FormError>{(sessions.error && errorText(sessions.error)) ?? (revoke.error && errorText(revoke.error))}</FormError>
      <ul className="grid divide-y divide-line">
        {sessions.data?.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3 py-3">
            <div>
              <p>{deviceName(s.device) || t('unknownDevice')}</p>
              <p className="text-sm text-muted">{s.current ? t('thisDevice') : `${t('lastUsed', { when: formatAgo(new Date(s.lastUsedAt), now, locale) })}, ${s.ip}`}</p>
            </div>
            {!s.current && <Button disabled={revoke.isPending} onClick={() => revoke.mutate(s.id)}>{t('revoke')}</Button>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** AS-05. Свои разрешения ИИ по пространствам, забираются одним нажатием. */
function Consents() {
  const t = useTranslations('settings');
  const workspaces = useWorkspaces();
  return (
    <section className="grid gap-4">
      <h2 className="text-lg font-semibold">{t('consents')}</h2>
      <p className="text-sm text-muted">{t('consentsHint')}</p>
      {workspaces.data?.map((w) => <WorkspaceConsents key={w.id} id={w.id} name={w.name} />)}
    </section>
  );
}
function WorkspaceConsents({ id, name }: { id: string; name: string }) {
  const t = useTranslations('settings');
  const errorText = useErrorText();
  const locale = useLocale();
  const now = useNow();
  const client = useQueryClient();
  const consents = useConsents(id);
  const revoke = useMutation({ mutationFn: (consent: string) => revokeConsent(id, consent), onSettled: () => client.invalidateQueries({ queryKey: speechKeys.consents(id) }) });
  return (
    <div>
      <h3 className="font-medium">{name}</h3>
      <FormError>{revoke.error && errorText(revoke.error)}</FormError>
      {consents.data?.length === 0 && <p className="text-sm text-muted">{t('noConsents')}</p>}
      <ul className="grid divide-y divide-line">
        {consents.data?.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-3 py-3">
            <div><p>{t(`consentScope.${c.scope}`)}</p><p className="text-sm text-muted">{t('consentGiven', { when: formatAgo(new Date(c.createdAt), now, locale) })}</p></div>
            <Button disabled={revoke.isPending} onClick={() => revoke.mutate(c.id)}>{t('consentRevoke')}</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
