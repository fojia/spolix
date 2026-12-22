import type {
  AuthSession,
  ChangePasswordInput,
  EmailNotifications,
  Locale,
  Me,
  UpdateMeInput,
} from '@app/shared';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { Field, FormError } from '@/components/form.tsx';
import { LocaleSelect, ThemeSelect } from '@/components/preferences.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card.tsx';
import { Input, Select } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { api } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { describeUserAgent } from '@/lib/user-agent.ts';
import { authProvidersQuery, meQuery, tokensQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';

export function ProfilePage() {
  const { t } = useTranslation('auth');
  useDocumentTitle(t('profile.title'));
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const me = useSuspenseQuery(meQuery).data!;
  const providers = useSuspenseQuery(authProvidersQuery).data;
  const [name, setName] = useState(me.user.name);
  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '' });

  const update = useMutation({
    mutationFn: (input: UpdateMeInput) => api<Me>('/auth/me', { method: 'PATCH', body: input }),
    onSuccess: (data) => queryClient.setQueryData(meQuery.queryKey, data),
  });
  const changePassword = useMutation({
    mutationFn: (input: ChangePasswordInput) => api('/auth/me/password', { method: 'POST', body: input }),
    onSuccess: () => {
      setPasswords({ currentPassword: '', newPassword: '' });
      void queryClient.invalidateQueries({ queryKey: ['auth-sessions'] });
    },
  });
  const updateEmailNotifications = useMutation({
    mutationFn: (input: UpdateMeInput) => api<Me>('/auth/me', { method: 'PATCH', body: input }),
    onSuccess: (data) => queryClient.setQueryData(meQuery.queryKey, data),
  });

  return (
    <div className="grid max-w-md gap-6">
      <h1 className="text-2xl font-semibold">{t('profile.title')}</h1>
      <Card>
        <CardContent className="grid gap-4 pt-6">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              update.mutate({ name });
            }}
          >
            <Field label={t('fields.email')} name="email" value={me.user.email} disabled />
            <Field
              label={t('fields.name')}
              name="name"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <FormError>{errorMessage(update.error)}</FormError>
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={update.isPending}>
                {tc('actions.save')}
              </Button>
              {update.isSuccess && <span className="text-sm text-muted-foreground">{tc('saved')}</span>}
            </div>
          </form>
          <div className="grid gap-2">
            <Label>{tc('language.label')}</Label>
            <LocaleSelect value={me.user.locale} onChange={(locale: Locale) => update.mutate({ locale })} />
          </div>
          <div className="grid gap-2">
            <Label>{tc('theme.label')}</Label>
            <ThemeSelect />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('profile.emailNotifications.title')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          {!providers.passwordReset && (
            <p className="text-sm text-muted-foreground">{t('profile.emailNotifications.disabledHint')}</p>
          )}
          {(
            [
              ['mention', t('profile.emailNotifications.mention')],
              ['comment', t('profile.emailNotifications.comment')],
              ['assigned', t('profile.emailNotifications.assigned')],
              ['issueUpdated', t('profile.emailNotifications.issueUpdated')],
              ['due', t('profile.emailNotifications.due')],
            ] satisfies [keyof EmailNotifications, string][]
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary disabled:opacity-50"
                checked={me.user.emailNotifications[key]}
                disabled={!providers.passwordReset || updateEmailNotifications.isPending}
                onChange={(event) =>
                  updateEmailNotifications.mutate({ emailNotifications: { [key]: event.target.checked } })
                }
              />
              {label}
            </label>
          ))}
          <FormError>{errorMessage(updateEmailNotifications.error)}</FormError>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('profile.changePassword')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              changePassword.mutate(passwords);
            }}
          >
            <Field
              label={t('fields.currentPassword')}
              name="currentPassword"
              type="password"
              required
              autoComplete="current-password"
              value={passwords.currentPassword}
              onChange={(e) => setPasswords({ ...passwords, currentPassword: e.target.value })}
            />
            <Field
              label={t('fields.newPassword')}
              name="newPassword"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              hint={t('passwordHint')}
              value={passwords.newPassword}
              onChange={(e) => setPasswords({ ...passwords, newPassword: e.target.value })}
            />
            <p className="text-sm text-muted-foreground">{t('profile.changePasswordHint')}</p>
            <FormError>{errorMessage(changePassword.error)}</FormError>
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={changePassword.isPending}>
                {tc('actions.save')}
              </Button>
              {changePassword.isSuccess && (
                <span className="text-sm text-muted-foreground">{tc('saved')}</span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
      <SessionsCard />
      <TokensCard />
    </div>
  );
}

function TokensCard() {
  const { t } = useTranslation('auth');
  const queryClient = useQueryClient();
  const tokens = useSuspenseQuery(tokensQuery).data.tokens;
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('write');
  const [expiresInDays, setExpiresInDays] = useState<30 | 90 | 365 | null>(null);
  const [agent, setAgent] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      api<{ token: string }>('/auth/tokens', {
        method: 'POST',
        body: { name: name.trim(), scope, agent, expiresInDays },
      }),
    onSuccess: (data) => {
      setCreated(data.token);
      setName('');
      void queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/auth/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['api-tokens'] }),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('tokens.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <p className="text-sm text-muted-foreground">{t('tokens.hint')}</p>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <div className="grid flex-1 gap-1">
            <Label htmlFor="token-name">{t('tokens.name')}</Label>
            <Input id="token-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="token-scope">{t('tokens.access')}</Label>
            <Select
              id="token-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as 'read' | 'write')}
            >
              <option value="write">{t('tokens.accessWrite')}</option>
              <option value="read">{t('tokens.accessRead')}</option>
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="token-expiry">{t('tokens.expires')}</Label>
            <Select
              id="token-expiry"
              value={expiresInDays ?? 'never'}
              onChange={(e) =>
                setExpiresInDays(
                  e.target.value === 'never' ? null : (Number(e.target.value) as 30 | 90 | 365),
                )
              }
            >
              <option value="30">{t('tokens.expiry30')}</option>
              <option value="90">{t('tokens.expiry90')}</option>
              <option value="365">{t('tokens.expiry365')}</option>
              <option value="never">{t('tokens.never')}</option>
            </Select>
          </div>
          <Button type="submit" disabled={!name.trim() || create.isPending}>
            {t('tokens.create')}
          </Button>
        </form>
        <label className="flex items-center gap-2 text-sm" title={t('tokens.agentHint')}>
          <input type="checkbox" checked={agent} onChange={(e) => setAgent(e.target.checked)} />
          {t('tokens.agent')}
        </label>
        {create.isError && <FormError>{String(create.error)}</FormError>}
        {created && (
          <div className="grid gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
            <p className="text-sm">{t('tokens.created')}</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded bg-background px-2 py-1 text-xs">
                {created}
              </code>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void navigator.clipboard.writeText(created)}
              >
                {t('tokens.copy')}
              </Button>
            </div>
          </div>
        )}
        {tokens.length > 0 && (
          <ul className="divide-y">
            {tokens.map((token) => (
              <li key={token.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{token.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {token.prefix}… · {t(token.scope === 'read' ? 'tokens.accessRead' : 'tokens.accessWrite')}{' '}
                    ·{' '}
                    {token.lastUsedAt
                      ? `${t('tokens.lastUsed')} ${new Date(token.lastUsedAt).toLocaleDateString()}`
                      : t('tokens.never')}
                  </p>
                  {token.expiresAt && (
                    <p
                      className={
                        new Date(token.expiresAt) <= new Date()
                          ? 'text-xs font-medium text-destructive'
                          : 'text-xs text-muted-foreground'
                      }
                    >
                      {new Date(token.expiresAt) <= new Date()
                        ? t('tokens.expired')
                        : `${t('tokens.expiresOn')} ${new Date(token.expiresAt).toLocaleDateString()}`}
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(token.id)}
                >
                  {t('tokens.revoke')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function SessionsCard() {
  const { t } = useTranslation('auth');
  const errorMessage = useErrorMessage();
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data } = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () => api<{ sessions: AuthSession[] }>('/auth/sessions'),
  });
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['auth-sessions'] });
  const remove = useMutation({
    mutationFn: (session: AuthSession) => api(`/auth/sessions/${session.id}`, { method: 'DELETE' }),
    onSuccess: async (_result, session) => {
      if (session.current) {
        queryClient.clear();
        await navigate({ to: '/login' });
      } else {
        invalidate();
      }
    },
  });
  const removeOthers = useMutation({
    mutationFn: () => api('/auth/sessions', { method: 'DELETE' }),
    onSuccess: invalidate,
  });
  const sessions = data?.sessions ?? [];
  const others = sessions.filter((session) => !session.current);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('profile.sessions.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="grid gap-2">
          {sessions.map((session) => (
            <div key={session.id} className="flex flex-wrap items-center gap-2 text-sm">
              <div className="min-w-0 flex-1">
                <span className="font-medium">
                  {describeUserAgent(session.userAgent) || t('profile.sessions.unknownDevice')}
                </span>
                {session.current && (
                  <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
                    {t('profile.sessions.thisDevice')}
                  </span>
                )}
                <span className="block text-xs text-muted-foreground">
                  {session.ip && <>{session.ip} · </>}
                  {session.lastSeenAt
                    ? t('profile.sessions.lastActive', { ago: fmt.ago(session.lastSeenAt) })
                    : t('profile.sessions.lastActive', { ago: fmt.ago(session.createdAt) })}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={remove.isPending}
                onClick={() => remove.mutate(session)}
              >
                {t('profile.sessions.signOut')}
              </Button>
            </div>
          ))}
        </div>
        {others.length > 0 && (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={removeOthers.isPending}
              onClick={() => {
                if (confirm(t('profile.sessions.signOutOthersConfirm'))) removeOthers.mutate();
              }}
            >
              {t('profile.sessions.signOutOthers')}
            </Button>
          </div>
        )}
        <FormError>{errorMessage(remove.error ?? removeOthers.error)}</FormError>
      </CardContent>
    </Card>
  );
}
