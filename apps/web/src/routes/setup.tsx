import type { Locale, Me, SetupInput } from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { Field, FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { api } from '@/lib/api.ts';
import { meQuery, setupStatusQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { PublicLayout } from './public-layout.tsx';

export function SetupPage() {
  const { t, i18n } = useTranslation('auth');
  useDocumentTitle(t('setup.title'));
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ workspaceName: '', name: '', email: '', password: '' });

  const setup = useMutation({
    mutationFn: (input: SetupInput) => api<Me>('/setup', { method: 'POST', body: input }),
    onSuccess: (me) => {
      queryClient.setQueryData(setupStatusQuery.queryKey, { needsSetup: false });
      queryClient.setQueryData(meQuery.queryKey, me);
      void navigate({ to: '/' });
    },
  });

  const bind = (key: keyof typeof form) => ({
    name: key,
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value }),
  });

  return (
    <PublicLayout title={t('setup.title')} description={t('setup.description')}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setup.mutate({ ...form, locale: i18n.language as Locale });
        }}
      >
        <Field label={t('fields.workspaceName')} required maxLength={100} {...bind('workspaceName')} />
        <Field label={t('fields.name')} required maxLength={100} autoComplete="name" {...bind('name')} />
        <Field label={t('fields.email')} type="email" required autoComplete="email" {...bind('email')} />
        <Field
          label={t('fields.password')}
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          hint={t('passwordHint')}
          {...bind('password')}
        />
        <FormError>{errorMessage(setup.error)}</FormError>
        <Button type="submit" disabled={setup.isPending}>
          {t('setup.submit')}
        </Button>
      </form>
    </PublicLayout>
  );
}
