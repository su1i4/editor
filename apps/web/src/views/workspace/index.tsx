'use client';

import { ASSIGNABLE_ROLES, can, invitationSchema, inviteSchema, type Member, type Workspace } from '@editor/schema';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { assistantKeys, saveAiSettings, useAiSettings } from '@/entities/assistant';
import { useMe } from '@/entities/session';
import { useInvitations, useMembers, useWorkspaces, workspaceKeys } from '@/entities/workspace';
import { api } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { formatDay } from '@/shared/lib/dates.mjs';
import { Button, Dialog, FormError, SelectField, Spinner, TextField } from '@/shared/ui';

/** AS-02. Владелец решает, есть ли в пространстве ИИ и сколько кредитов он может потратить за месяц. */
function AiRules({ workspace }: { workspace: Workspace }) {
  const t = useTranslations('workspace');
  const errorText = useErrorText();
  const client = useQueryClient();
  const { data } = useAiSettings(workspace.id);
  const save = useMutation({ mutationFn: (body: { hidden: boolean; monthlyCap: number | null }) => saveAiSettings(workspace.id, body), onSuccess: (x) => client.setQueryData(assistantKeys.settings(workspace.id), x) });
  if (!data) return null;
  return (
    <section className="grid gap-4">
      <h2 className="text-lg font-semibold">{t('ai')}</h2>
      <label className="flex items-start gap-2"><input type="checkbox" checked={!data.hidden} disabled={save.isPending} onChange={(e) => save.mutate({ ...data, hidden: !e.target.checked })} className="mt-1 size-4 accent-accent" /><span>{t('aiShown')}<span className="block text-sm text-muted">{t('aiShownHint')}</span></span></label>
      {!data.hidden && <TextField key={data.monthlyCap ?? ''} label={t('aiCap')} hint={t('aiCapHint')} type="number" min={0} max={1000000} defaultValue={data.monthlyCap ?? ''} onBlur={(e) => { const v = e.target.value === '' ? null : Math.min(1_000_000, Math.max(0, Math.round(Number(e.target.value)))); if (v !== data.monthlyCap) save.mutate({ ...data, monthlyCap: v }); }} />}
      <FormError>{save.error && errorText(save.error)}</FormError>
    </section>
  );
}

export function WorkspaceView({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const workspaces = useWorkspaces();
  if (workspaces.isPending) return <Spinner label={t('app.loading')} />;
  if (workspaces.error) return <FormError>{errorText(workspaces.error)}</FormError>;
  const w = workspaces.data.find((x) => x.id === workspaceId);
  if (!w) return <FormError>{t('errors.NOT_FOUND')}</FormError>;
  const manages = can(w.role, 'manage');
  return (
    <div className="grid max-w-2xl gap-10">
      <div className="grid gap-1">
        <Link href={`/projects?workspace=${w.id}`} className="text-muted hover:underline">{t('nav.projects')}</Link>
        <h1 className="text-2xl font-semibold break-words">{w.name}</h1>
        {w.personal && <p className="text-muted">{t('workspace.personalText')}</p>}
      </div>
      {!w.personal && (
        <>
          <Members workspace={w} />
          {manages && <Invite workspaceId={w.id} />}
        </>
      )}
      {w.role === 'owner' && <AiRules workspace={w} />}
      {manages && <Rename key={w.name} workspace={w} />}
      {w.role === 'owner' && !w.personal && <Remove workspace={w} />}
    </div>
  );
}

function Members({ workspace }: { workspace: Workspace }) {
  const t = useTranslations('workspace');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const client = useQueryClient();
  const router = useRouter();
  const me = useMe();
  const members = useMembers(workspace.id);
  const [removing, setRemoving] = useState<Member | null>(null);
  const manages = can(workspace.role, 'manage');
  const isMe = (m: Member) => m.userId === me.data?.id;
  const refresh = () => client.invalidateQueries({ queryKey: workspaceKeys.all });

  const setRole = useMutation({
    mutationFn: (v: { userId: string; role: string }) => api(`/workspaces/${workspace.id}/members/${v.userId}`, { method: 'PATCH', body: { role: v.role } }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (m: Member) => api(`/workspaces/${workspace.id}/members/${m.userId}`, { method: 'DELETE' }),
    onSuccess: async (_, m) => {
      setRemoving(null);
      if (isMe(m)) router.replace('/projects');
      await refresh();
    },
  });

  return (
    <section className="grid gap-4">
      <h2 className="text-lg font-semibold">{t('members')}</h2>
      <FormError>{(members.error && errorText(members.error)) ?? (setRole.error && errorText(setRole.error))}</FormError>
      <ul className="grid divide-y divide-line">
        {members.data?.map((m) => (
          <li key={m.userId} className="flex flex-wrap items-center gap-3 py-3">
            <div className="mr-auto min-w-0">
              <p className="break-words">{m.name}</p>
              <p className="text-sm break-all text-muted">{m.email}</p>
            </div>
            {manages && m.role !== 'owner' && !isMe(m) ? (
              <SelectField label={t('roleOf', { name: m.name })} hideLabel value={m.role} disabled={setRole.isPending} onChange={(e) => setRole.mutate({ userId: m.userId, role: e.target.value })}>
                {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
              </SelectField>
            ) : (
              <span className="text-muted">{t(`roles.${m.role}`)}</span>
            )}
            {m.role !== 'owner' && (manages || isMe(m)) && (
              <Button onClick={() => { remove.reset(); setRemoving(m); }}>{t(isMe(m) ? 'leave' : 'remove')}</Button>
            )}
          </li>
        ))}
      </ul>
      <Dialog open={removing !== null} title={t(removing && isMe(removing) ? 'leave' : 'remove')} onClose={() => setRemoving(null)}>
        {removing && (
          <>
            <p>{isMe(removing) ? t('leaveConfirm') : t('removeConfirm', { name: removing.name })}</p>
            <FormError>{remove.error && errorText(remove.error)}</FormError>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setRemoving(null)}>{app('cancel')}</Button>
              <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(removing)}>{t(isMe(removing) ? 'leave' : 'remove')}</Button>
            </div>
          </>
        )}
      </Dialog>
    </section>
  );
}

function Invite({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations('workspace');
  const auth = useTranslations('auth');
  const errorText = useErrorText();
  const locale = useLocale();
  const client = useQueryClient();
  const invitations = useInvitations(workspaceId, true);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('editor');
  const [bad, setBad] = useState(false);
  const refresh = () => client.invalidateQueries({ queryKey: workspaceKeys.invitations(workspaceId) });
  const invite = useMutation({
    mutationFn: (body: unknown) => api(`/workspaces/${workspaceId}/invitations`, { method: 'POST', body, schema: invitationSchema }),
    onSuccess: () => { setEmail(''); return refresh(); },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api(`/workspaces/${workspaceId}/invitations/${id}`, { method: 'DELETE' }),
    onSettled: refresh,
  });
  return (
    <section className="grid gap-4">
      <h2 className="text-lg font-semibold">{t('invite')}</h2>
      <form noValidate className="grid items-end gap-3 sm:grid-cols-[1fr_10rem_auto]" onSubmit={(e) => {
        e.preventDefault();
        const r = inviteSchema.safeParse({ email, role });
        setBad(!r.success);
        if (r.success) invite.mutate(r.data);
      }}>
        <TextField label={auth('email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} invalid={bad} required />
        <SelectField label={t('role')} value={role} onChange={(e) => setRole(e.target.value)}>
          {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
        </SelectField>
        <Button type="submit" variant="primary" className="min-h-10" disabled={invite.isPending}>{t('invite')}</Button>
      </form>
      <FormError>{(invite.error && errorText(invite.error)) ?? (cancel.error && errorText(cancel.error))}</FormError>
      {invite.data && <p role="status" className="text-good">{t('inviteDone', { email: invite.data.email })}</p>}
      {!!invitations.data?.length && (
        <>
          <h3 className="font-medium">{t('pending')}</h3>
          <ul className="grid divide-y divide-line">
            {invitations.data.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="mr-auto min-w-0">
                  <p className="break-all">{i.email}</p>
                  <p className="text-sm text-muted">{t(`roles.${i.role}`)}. {t('until', { when: formatDay(new Date(i.expiresAt), locale) })}</p>
                </div>
                <Button disabled={cancel.isPending} onClick={() => cancel.mutate(i.id)}>{t('cancelInvite')}</Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Rename({ workspace }: { workspace: Workspace }) {
  const t = useTranslations('workspace');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const client = useQueryClient();
  const [name, setName] = useState(workspace.name);
  const save = useMutation({
    mutationFn: () => api(`/workspaces/${workspace.id}`, { method: 'PATCH', body: { name } }),
    onSuccess: () => client.invalidateQueries({ queryKey: workspaceKeys.all }),
  });
  return (
    <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <TextField label={t('name')} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
      <FormError>{save.error && errorText(save.error)}</FormError>
      <Button type="submit" className="justify-self-start" disabled={save.isPending || !name.trim() || name.trim() === workspace.name}>{app('save')}</Button>
    </form>
  );
}

function Remove({ workspace }: { workspace: Workspace }) {
  const t = useTranslations('workspace');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const client = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const remove = useMutation({
    mutationFn: () => api(`/workspaces/${workspace.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      router.replace('/projects');
      await client.invalidateQueries({ queryKey: workspaceKeys.all });
    },
  });
  return (
    <section>
      <Button variant="danger" onClick={() => { setTyped(''); setOpen(true); }}>{t('delete')}</Button>
      <Dialog open={open} title={t('delete')} onClose={() => setOpen(false)}>
        <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); if (typed.trim() === workspace.name) remove.mutate(); }}>
          <p>{t('deleteConfirm', { name: workspace.name })}</p>
          <TextField label={t('name')} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoFocus />
          <FormError>{remove.error && errorText(remove.error)}</FormError>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>{app('cancel')}</Button>
            <Button type="submit" variant="danger" disabled={remove.isPending || typed.trim() !== workspace.name}>{t('delete')}</Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
