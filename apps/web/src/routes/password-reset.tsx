import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { api } from '@/lib/api.ts';
import { authProvidersQuery } from '@/lib/queries.ts';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { PublicLayout } from './public-layout.tsx';

export function ForgotPasswordPage() {
  const { t } = useTranslation('auth');
  useDocumentTitle(t('reset.forgotTitle'));
  const errorMessage = useErrorMessage();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const request = useMutation({
    mutationFn: () => api('/auth/password-reset', { method: 'POST', body: { email } }),
    onSuccess: () => setSent(true),
  });

  return (
    <PublicLayout title={t('reset.forgotTitle')} description={t('reset.forgotDescription')}>
      {sent ? (
        <div className="grid gap-4">
          <p className="text-sm">{t('reset.sent')}</p>
          <Link to="/login" className="text-sm text-primary hover:underline">
            {t('reset.backToLogin')}
          </Link>
        </div>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            request.mutate();
          }}
        >
          <Field
            label={t('fields.email')}
            name="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <FormError>{errorMessage(request.error)}</FormError>
          <Button type="submit" disabled={request.isPending}>
            {t('reset.sendLink')}
          </Button>
        </form>
      )}
    </PublicLayout>
  );
}

export function ResetPasswordPage({ token }: { token: string }) {
  const { t } = useTranslation('auth');
  useDocumentTitle(t('reset.title'));
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const providers = useQuery(authProvidersQuery);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const preview = useQuery({
    queryKey: ['password-reset', token],
    queryFn: () => api<{ email: string }>(`/auth/password-reset/${encodeURIComponent(token)}`),
    retry: false,
  });
  const reset = useMutation({
    mutationFn: () =>
      api(`/auth/password-reset/${encodeURIComponent(token)}`, { method: 'POST', body: { password } }),
    onSuccess: () => void navigate({ to: '/login', search: { reset: 1 } }),
  });

  if (preview.isPending) return null;
  if (preview.isError) {
    return (
      <PublicLayout title={t('reset.title')}>
        <div className="grid gap-3">
          <FormError>{errorMessage(preview.error)}</FormError>
          <div className="flex gap-3 text-sm">
            <Link to="/login" className="text-primary hover:underline">
              {t('reset.backToLogin')}
            </Link>
            {providers.data?.passwordReset && (
              <Link to="/forgot-password" className="text-primary hover:underline">
                {t('reset.requestAnother')}
              </Link>
            )}
          </div>
        </div>
      </PublicLayout>
    );
  }

  const mismatch = confirm.length > 0 && password !== confirm;
  return (
    <PublicLayout title={t('reset.title')} description={t('reset.description')}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (password === confirm) reset.mutate();
        }}
      >
        <Field label={t('fields.email')} name="email" value={preview.data.email} readOnly />
        <Field
          label={t('fields.newPassword')}
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          hint={t('passwordHint')}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <Field
          label={t('reset.confirmPassword')}
          name="confirm"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
        />
        {mismatch && <FormError>{t('reset.passwordMismatch')}</FormError>}
        <p className="text-sm text-muted-foreground">{t('reset.hint')}</p>
        <FormError>{errorMessage(reset.error)}</FormError>
        <Button type="submit" disabled={reset.isPending || mismatch}>
          {t('reset.submit')}
        </Button>
      </form>
    </PublicLayout>
  );
}
