import {
  APP_NAME,
  APP_REPO_URL,
  type CreatedInvitation,
  type Invitation,
  type InviteInput,
  type UpdateStatus,
  type UpdateUserInput,
  SUPPORTED_LOCALES,
  type Locale,
  type User,
  WORKSPACE_ROLES,
  type WorkspaceRole,
} from '@app/shared';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { Brand } from '@/components/brand.tsx';
import { Field, FormError } from '@/components/form.tsx';
import { Dialog } from '@/components/ui/dialog.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card.tsx';
import { Input, Select } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { api } from '@/lib/api.ts';
import { meQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';

const usersQuery = { queryKey: ['users'], queryFn: () => api<{ users: User[] }>('/users') };
const invitationsQuery = {
  queryKey: ['invitations'],
  queryFn: () => api<{ invitations: Invitation[] }>('/invitations'),
};
const healthQuery = {
  queryKey: ['health'],
  queryFn: () => api<{ status: 'ok'; version: string }>('/health'),
};
const updateStatusQuery = {
  queryKey: ['update-status'],
  queryFn: () => api<UpdateStatus>('/admin/update-status'),
};

export function AdminPage() {
  const { t } = useTranslation('admin');
  useDocumentTitle(t('users.title'));
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
      <h1 className="text-2xl font-semibold">{t('users.title')}</h1>
      <UsersTable />
      <WorkspaceSettings />
      <div className="grid min-w-0 gap-6 md:grid-cols-2">
        <InviteForm />
        <PendingInvitations />
      </div>
      <AboutCard />
    </div>
  );
}

function AboutCard() {
  const { t } = useTranslation('admin');
  const health = useQuery(healthQuery);
  const updateStatus = useQuery(updateStatusQuery);
  const update = updateStatus.data?.update;

  return (
    <Card className="md:w-1/2">
      <CardHeader>
        <CardTitle className="text-base">{t('about.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        <div className="flex items-center gap-2">
          <Brand markClassName="size-6" />
          {health.data && (
            <span className="text-sm text-muted-foreground">
              {t('about.version', { version: health.data.version })}
            </span>
          )}
        </div>
        {update && (
          <div className="rounded-md border bg-accent/50 px-3 py-2 text-sm">
            <a href={update.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">
              {t('about.updateAvailable', { app: APP_NAME, version: update.version })}
            </a>
          </div>
        )}
        <div>
          <a
            href={APP_REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="text-sm text-muted-foreground hover:underline"
          >
            {t('about.github')}
          </a>
        </div>
      </CardContent>
    </Card>
  );
}

const TIME_ZONES = ['UTC', ...Intl.supportedValuesOf('timeZone')];

function WorkspaceSettings() {
  const { t } = useTranslation('admin');
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const me = useSuspenseQuery(meQuery).data!;
  const [name, setName] = useState(me.workspace.name);
  const [defaultLocale, setDefaultLocale] = useState<Locale>(me.workspace.defaultLocale);
  const [timeZone, setTimeZone] = useState(me.workspace.timeZone);
  const update = useMutation({
    mutationFn: () => api('/workspace', { method: 'PATCH', body: { name, defaultLocale, timeZone } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
  });
  return (
    <Card className="md:w-1/2">
      <CardHeader>
        <CardTitle className="text-base">{t('workspace.title')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            update.mutate();
          }}
        >
          <Field
            label={t('workspace.name')}
            name="workspace-name"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="grid gap-2">
            <Label htmlFor="workspace-default-locale">{t('workspace.defaultLocale')}</Label>
            <Select
              id="workspace-default-locale"
              value={defaultLocale}
              onChange={(e) => setDefaultLocale(e.target.value as Locale)}
            >
              {SUPPORTED_LOCALES.map((locale) => (
                <option key={locale} value={locale}>
                  {tc(`language.${locale}`)}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="workspace-time-zone">{t('workspace.timeZone')}</Label>
            <input
              id="workspace-time-zone"
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
              list="workspace-time-zones"
              value={timeZone}
              onChange={(e) => setTimeZone(e.target.value)}
              required
            />
            <datalist id="workspace-time-zones">
              {TIME_ZONES.map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
            <p className="text-xs text-muted-foreground">{t('workspace.timeZoneHint')}</p>
          </div>
          <FormError>{errorMessage(update.error)}</FormError>
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={update.isPending}>
              {tc('actions.save')}
            </Button>
            {update.isSuccess && <span className="text-sm text-muted-foreground">{tc('saved')}</span>}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function UsersTable() {
  const { t } = useTranslation('admin');
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const me = useSuspenseQuery(meQuery).data!;
  const users = useQuery(usersQuery);

  const update = useMutation({
    mutationFn: ({ id, ...input }: UpdateUserInput & { id: string }) =>
      api<User>(`/users/${id}`, { method: 'PATCH', body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: usersQuery.queryKey }),
  });
  const [resetLink, setResetLink] = useState<{ url: string; emailed: boolean } | null>(null);
  const [deletingUser, setDeletingUser] = useState<User | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [copiedReset, setCopiedReset] = useState(false);
  const resetPassword = useMutation({
    mutationFn: (id: string) =>
      api<{ url: string; emailed: boolean }>(`/users/${id}/password-reset`, { method: 'POST' }),
    onSuccess: (result) => {
      setCopiedReset(false);
      setResetLink(result);
    },
  });
  const deleteUser = useMutation({
    mutationFn: (id: string) => api(`/users/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setDeletingUser(null);
      await queryClient.invalidateQueries();
    },
  });

  return (
    <Card>
      <CardContent className="pt-6">
        <FormError>
          {errorMessage(update.error ?? users.error ?? resetPassword.error ?? deleteUser.error)}
        </FormError>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-2 font-medium">{t('fields.name', { ns: 'auth' })}</th>
                <th className="py-2 font-medium">{t('fields.email', { ns: 'auth' })}</th>
                <th className="py-2 font-medium">{t('users.role')}</th>
                <th className="py-2 font-medium">{t('users.status')}</th>
                <th className="py-2 font-medium">{t('users.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {users.data?.users.map((user) => {
                const isSelf = user.id === me.user.id;
                return (
                  <tr key={user.id} className="border-t">
                    <td className="py-2">
                      {user.name}{' '}
                      {isSelf && <span className="text-muted-foreground">({t('users.you')})</span>}
                    </td>
                    <td className="py-2">{user.email}</td>
                    <td className="py-2">
                      <Select
                        className="h-8 w-auto"
                        value={user.workspaceRole}
                        disabled={isSelf}
                        onChange={(e) =>
                          update.mutate({ id: user.id, workspaceRole: e.target.value as WorkspaceRole })
                        }
                      >
                        {WORKSPACE_ROLES.map((role) => (
                          <option key={role} value={role}>
                            {t(`roles.${role}`)}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td className="py-2">
                      <div className="flex items-center gap-2">
                        <span className={user.isActive ? '' : 'text-muted-foreground'}>
                          {t(user.isActive ? 'users.active' : 'users.inactive')}
                        </span>
                        {!isSelf && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => update.mutate({ id: user.id, isActive: !user.isActive })}
                          >
                            {t(user.isActive ? 'users.deactivate' : 'users.activate')}
                          </Button>
                        )}
                      </div>
                    </td>
                    <td className="py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {user.isActive && (
                          <Button size="sm" variant="ghost" onClick={() => resetPassword.mutate(user.id)}>
                            {t('users.resetPassword')}
                          </Button>
                        )}
                        {!isSelf && (
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => {
                              setDeleteConfirm('');
                              deleteUser.reset();
                              setDeletingUser(user);
                            }}
                          >
                            {t('users.delete')}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
      {deletingUser && (
        <Dialog
          open
          onClose={() => setDeletingUser(null)}
          title={t('users.deleteTitle', { name: deletingUser.name })}
        >
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (deleteConfirm === deletingUser.email) deleteUser.mutate(deletingUser.id);
            }}
          >
            <p className="text-sm text-muted-foreground">{t('users.deleteDescription')}</p>
            <div className="grid gap-2">
              <Label htmlFor="delete-user-confirm">
                {t('users.deleteConfirmLabel', { email: deletingUser.email })}
              </Label>
              <Input
                id="delete-user-confirm"
                value={deleteConfirm}
                autoComplete="off"
                onChange={(event) => setDeleteConfirm(event.target.value)}
              />
            </div>
            <FormError>{errorMessage(deleteUser.error)}</FormError>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDeletingUser(null)}>
                {t('actions.cancel', { ns: 'common' })}
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={deleteConfirm !== deletingUser.email || deleteUser.isPending}
              >
                {t('users.delete')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
      {resetLink && (
        <Dialog open onClose={() => setResetLink(null)} title={t('users.resetPassword')}>
          <p className="text-sm text-muted-foreground">{t('users.resetLinkHint')}</p>
          <div className="flex gap-2">
            <Input
              readOnly
              aria-label={t('users.resetLink')}
              value={resetLink.url}
              onFocus={(e) => e.target.select()}
            />
            <Button
              variant="outline"
              onClick={async () => {
                await navigator.clipboard.writeText(resetLink.url);
                setCopiedReset(true);
              }}
            >
              {copiedReset ? t('actions.copied', { ns: 'common' }) : t('actions.copy', { ns: 'common' })}
            </Button>
          </div>
          {resetLink.emailed && <p className="text-sm text-muted-foreground">{t('users.resetEmailed')}</p>}
        </Dialog>
      )}
    </Card>
  );
}

function InviteForm() {
  const { t } = useTranslation('admin');
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<WorkspaceRole>('member');
  const [copied, setCopied] = useState(false);

  const invite = useMutation({
    mutationFn: (input: InviteInput) =>
      api<CreatedInvitation>('/invitations', { method: 'POST', body: input }),
    onSuccess: () => {
      setEmail('');
      setCopied(false);
      void queryClient.invalidateQueries({ queryKey: invitationsQuery.queryKey });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('invite.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            invite.mutate({ email, workspaceRole: role });
          }}
        >
          <Field
            label={t('fields.email', { ns: 'auth' })}
            name="email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <div className="grid gap-2">
            <Label htmlFor="role">{t('users.role')}</Label>
            <Select id="role" value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
              {WORKSPACE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`roles.${r}`)}
                </option>
              ))}
            </Select>
          </div>
          <FormError>{errorMessage(invite.error)}</FormError>
          <Button type="submit" disabled={invite.isPending}>
            {t('invite.submit')}
          </Button>
        </form>
        {invite.data && (
          <div className="grid gap-2">
            <p className="text-sm text-muted-foreground">{t('invite.linkHint')}</p>
            <div className="flex gap-2">
              <Input
                readOnly
                aria-label={t('invite.link')}
                value={invite.data.url}
                onFocus={(e) => e.target.select()}
              />
              <Button
                variant="outline"
                onClick={async () => {
                  await navigator.clipboard.writeText(invite.data.url);
                  setCopied(true);
                }}
              >
                {copied ? tc('actions.copied') : tc('actions.copy')}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function PendingInvitations() {
  const { t, i18n } = useTranslation('admin');
  const { t: tc } = useTranslation();
  const queryClient = useQueryClient();
  const invitations = useQuery(invitationsQuery);

  const revoke = useMutation({
    mutationFn: (id: string) => api(`/invitations/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: invitationsQuery.queryKey }),
  });

  const dateFormat = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const list = invitations.data?.invitations ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('invite.pending')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        {list.length === 0 && <p className="text-sm text-muted-foreground">{t('invite.none')}</p>}
        {list.map((inv) => (
          <div key={inv.id} className="flex items-center justify-between gap-2 text-sm">
            <div>
              <div>{inv.email}</div>
              <div className="text-xs text-muted-foreground">
                {t(`roles.${inv.workspaceRole}`)} ·{' '}
                {t('invite.expires', { date: dateFormat.format(new Date(inv.expiresAt)) })}
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => revoke.mutate(inv.id)}>
              {tc('actions.revoke')}
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
