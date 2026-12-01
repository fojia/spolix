import type { ChangePasswordInput, Locale, Me, UpdateMeInput } from '@app/shared';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { Field, FormError } from '@/components/form.tsx';
import { LocaleSelect, ThemeSelect } from '@/components/preferences.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { api } from '@/lib/api.ts';
import { meQuery, tokensQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';

export function ProfilePage() {
  const { t } = useTranslation('auth');
  useDocumentTitle(t('profile.title'));
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const me = useSuspenseQuery(meQuery).data!;
  const [name, setName] = useState(me.user.name);
  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '' });

  const update = useMutation({
    mutationFn: (input: UpdateMeInput) => api<Me>('/auth/me', { method: 'PATCH', body: input }),
    onSuccess: (data) => queryClient.setQueryData(meQuery.queryKey, data),
  });
  const changePassword = useMutation({
    mutationFn: (input: ChangePasswordInput) => api('/auth/me/password', { method: 'POST', body: input }),
    onSuccess: () => setPasswords({ currentPassword: '', newPassword: '' }),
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
      <TokensCard />
    </div>
  );
}

function TokensCard() {
  const { t } = useTranslation('auth');
  const queryClient = useQueryClient();
  const tokens = useSuspenseQuery(tokensQuery).data.tokens;
  const [name, setName] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (tokenName: string) =>
      api<{ token: string }>('/auth/tokens', { method: 'POST', body: { name: tokenName } }),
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
            if (name.trim()) create.mutate(name.trim());
          }}
        >
          <div className="grid flex-1 gap-1">
            <Label htmlFor="token-name">{t('tokens.name')}</Label>
            <Input id="token-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </div>
          <Button type="submit" disabled={!name.trim() || create.isPending}>
            {t('tokens.create')}
          </Button>
        </form>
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
                    {token.prefix}… ·{' '}
                    {token.lastUsedAt
                      ? `${t('tokens.lastUsed')} ${new Date(token.lastUsedAt).toLocaleDateString()}`
                      : t('tokens.never')}
                  </p>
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
