'use client';

import { forgotSchema, loginSchema, meSchema, registerSchema, type Locale, type Me } from '@editor/schema';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { saveLocale } from '@/shared/i18n/set-locale';
import { safePath } from '@/shared/lib/safe-path.mjs';
import { useHashToken } from '@/shared/lib/use-hash-token';
import { Button, buttonClass, FormError, TextField } from '@/shared/ui';

const values = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
};

/** Адрес возврата с токеном приглашения после #: на сервер он не уходит. */
const nextPath = () => safePath(new URLSearchParams(location.search).get('next')) + location.hash;
/** Ссылка между входом и регистрацией не теряет, куда человек шёл. */
const keepNext = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
  e.preventDefault();
  location.assign(path + location.search + location.hash);
};

function useEnter() {
  const client = useQueryClient();
  return (me: Me) => {
    client.clear();
    saveLocale(me.locale);
    // Полная загрузка: язык и данные прошлого пользователя не остаются на экране.
    location.assign(nextPath());
  };
}

export function LoginForm() {
  const t = useTranslations('auth');
  const errors = useTranslations('errors');
  const errorText = useErrorText();
  const enter = useEnter();
  const login = useMutation({
    mutationFn: (v: Record<string, string>) => api('/auth/login', { method: 'POST', body: v, schema: meSchema }),
    onSuccess: enter,
  });
  const [invalid, setInvalid] = useState(false);
  return (
    <form noValidate className="grid gap-5" onSubmit={(e) => {
      const v = values(e);
      const ok = loginSchema.safeParse(v).success;
      setInvalid(!ok);
      if (ok) login.mutate(v);
    }}>
      <TextField label={t('email')} name="email" type="email" autoComplete="username" autoFocus required />
      <TextField label={t('password')} name="password" type="password" autoComplete="current-password" required />
      <FormError>{invalid ? errors('INVALID_CREDENTIALS') : login.error && errorText(login.error)}</FormError>
      <Button type="submit" variant="primary" disabled={login.isPending || login.isSuccess}>{t('loginAction')}</Button>
      <div className="flex flex-wrap justify-between gap-3 text-muted">
        <Link href="/forgot" className="underline">{t('forgotLink')}</Link>
        <span>{t('noAccount')} <a href="/register" onClick={(e) => keepNext(e, '/register')} className="text-text underline">{t('registerAction')}</a></span>
      </div>
    </form>
  );
}

export function RegisterForm() {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const locale = useLocale() as Locale;
  const enter = useEnter();
  const [bad, setBad] = useState<string[]>([]);
  const register = useMutation({
    mutationFn: (v: Record<string, string>) => api('/auth/register', { method: 'POST', body: { ...v, locale }, schema: meSchema }),
    onSuccess: enter,
  });
  return (
    <form noValidate className="grid gap-5" onSubmit={(e) => {
      const v = values(e);
      const r = registerSchema.safeParse(v);
      setBad(r.success ? [] : r.error.issues.map((i) => String(i.path[0])));
      if (r.success) register.mutate(v);
    }}>
      <TextField label={t('name')} name="name" autoComplete="name" maxLength={100} autoFocus required invalid={bad.includes('name')} />
      <TextField label={t('email')} name="email" type="email" autoComplete="username" required invalid={bad.includes('email')} />
      <TextField label={t('password')} name="password" type="password" autoComplete="new-password" required hint={t('passwordHint')} invalid={bad.includes('password')} />
      <FormError>{register.error && errorText(register.error)}</FormError>
      <Button type="submit" variant="primary" disabled={register.isPending || register.isSuccess}>{t('registerAction')}</Button>
      <p className="text-muted">{t('hasAccount')} <a href="/login" onClick={(e) => keepNext(e, '/login')} className="text-text underline">{t('loginAction')}</a></p>
    </form>
  );
}

export function ForgotForm() {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const [bad, setBad] = useState(false);
  const forgot = useMutation({ mutationFn: (email: string) => api('/auth/forgot', { method: 'POST', body: { email } }) });
  if (forgot.isSuccess) return <p role="status">{t('forgotDone', { email: forgot.variables })}</p>;
  return (
    <form noValidate className="grid gap-5" onSubmit={(e) => {
      const r = forgotSchema.safeParse(values(e));
      setBad(!r.success);
      if (r.success) forgot.mutate(r.data.email);
    }}>
      <p className="text-muted">{t('forgotText')}</p>
      <TextField label={t('email')} name="email" type="email" autoComplete="username" autoFocus required invalid={bad} />
      <FormError>{forgot.error && errorText(forgot.error)}</FormError>
      <Button type="submit" variant="primary" disabled={forgot.isPending}>{t('forgotAction')}</Button>
    </form>
  );
}

export function ResetForm() {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const token = useHashToken();
  const [bad, setBad] = useState(false);
  const reset = useMutation({ mutationFn: (password: string) => api('/auth/reset', { method: 'POST', body: { token, password } }) });
  if (token === undefined) return null;
  if (token === null) return <FormError>{t('badLink')}</FormError>;
  if (reset.isSuccess) {
    return (
      <div className="grid gap-5">
        <p role="status">{t('resetDone')}</p>
        <Link href="/login" className={buttonClass('primary')}>{t('loginAction')}</Link>
      </div>
    );
  }
  return (
    <form noValidate className="grid gap-5" onSubmit={(e) => {
      const { password = '' } = values(e);
      setBad(password.length < 10);
      if (password.length >= 10) reset.mutate(password);
    }}>
      <TextField label={t('newPassword')} name="password" type="password" autoComplete="new-password" autoFocus required hint={t('passwordHint')} invalid={bad} />
      <FormError>{reset.error && errorText(reset.error)}</FormError>
      <Button type="submit" variant="primary" disabled={reset.isPending}>{t('resetAction')}</Button>
    </form>
  );
}

/** Кнопка, а не автоматический запрос: почтовые сканеры открывают ссылки и сожгли бы токен. */
export function VerifyForm() {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const client = useQueryClient();
  const token = useHashToken();
  const verify = useMutation({
    mutationFn: () => api('/auth/verify', { method: 'POST', body: { token } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['me'] }),
  });
  if (token === undefined) return null;
  if (token === null) return <FormError>{t('badLink')}</FormError>;
  if (verify.isSuccess) {
    return (
      <div className="grid gap-5">
        <p role="status">{t('verifyDone')}</p>
        <Link href="/projects" className={buttonClass('primary')}>{t('toProjects')}</Link>
      </div>
    );
  }
  return (
    <div className="grid gap-5">
      <FormError>{verify.error && errorText(verify.error)}</FormError>
      <Button variant="primary" disabled={verify.isPending} onClick={() => verify.mutate()}>{t('verifyAction')}</Button>
    </div>
  );
}
