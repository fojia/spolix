import type { LoginInput, Me } from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { Field, FormError } from '@/components/form.tsx';
import { buttonVariants } from '@/components/ui/button.tsx';
import { api } from '@/lib/api.ts';
import { authProvidersQuery, meQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { PublicLayout } from './public-layout.tsx';

export function LoginPage() {
  const { t } = useTranslation('auth');
  useDocumentTitle(t('login.title'));
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [oidcError] = useState(() => new URLSearchParams(window.location.search).get('error'));
  const [resetDone] = useState(() => new URLSearchParams(window.location.search).get('reset') === '1');
  const providers = useQuery(authProvidersQuery);

  const login = useMutation({
    mutationFn: (input: LoginInput) => api<Me>('/auth/login', { method: 'POST', body: input }),
    onSuccess: (me) => {
      queryClient.setQueryData(meQuery.queryKey, me);
      void navigate({ to: '/' });
    },
  });

  return (
    <PublicLayout title={t('login.title')}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          login.mutate({ email, password });
        }}
      >
        <Field
          label={providers.data?.ldap ? t('fields.emailOrUsername') : t('fields.email')}
          name="email"
          type={providers.data?.ldap ? 'text' : 'email'}
          required
          autoComplete={providers.data?.ldap ? 'username' : 'email'}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label={t('fields.password')}
          name="password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {providers.data?.passwordReset && (
          <Link to="/forgot-password" className="-mt-2 text-sm text-primary hover:underline">
            {t('login.forgotPassword')}
          </Link>
        )}
        {resetDone && (
          <p className="rounded-md border bg-accent/50 px-3 py-2 text-sm">{t('login.resetDone')}</p>
        )}
        <FormError>
          {errorMessage(login.error) ??
            (oidcError === 'oidc'
              ? t('login.oidcError')
              : oidcError === 'oidc_not_allowed'
                ? t('login.oidcNotAllowed')
                : null)}
        </FormError>
        <button type="submit" className={buttonVariants()} disabled={login.isPending}>
          {t('login.submit')}
        </button>
      </form>
      {providers.data?.oidc && (
        <>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            {t('login.or')}
            <span className="h-px flex-1 bg-border" />
          </div>
          <a href="/api/v1/auth/oidc/login" className={buttonVariants({ variant: 'outline' })}>
            {t('login.sso')}
          </a>
        </>
      )}
    </PublicLayout>
  );
}
