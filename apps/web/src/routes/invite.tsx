import { type AcceptInvitationInput, type InvitationPreview, type Locale, type Me } from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { api } from '@/lib/api.ts';
import { meQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { PublicLayout } from './public-layout.tsx';

export function InvitePage({ token }: { token: string }) {
  const { t, i18n } = useTranslation('auth');
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');

  const preview = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => api<InvitationPreview>(`/invitations/by-token/${encodeURIComponent(token)}`),
    retry: false,
  });
  useDocumentTitle(
    preview.data?.workspaceName ? t('invite.title', { workspace: preview.data.workspaceName }) : undefined,
  );

  const accept = useMutation({
    mutationFn: (input: AcceptInvitationInput) =>
      api<Me>(`/invitations/by-token/${encodeURIComponent(token)}/accept`, { method: 'POST', body: input }),
    onSuccess: (me) => {
      queryClient.setQueryData(meQuery.queryKey, me);
      void navigate({ to: '/' });
    },
  });

  if (preview.isPending) return null;
  if (preview.isError) {
    return (
      <PublicLayout title={t('invite.invalidTitle')}>
        <FormError>{errorMessage(preview.error)}</FormError>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout
      title={t('invite.title', { workspace: preview.data.workspaceName })}
      description={t('invite.description', { email: preview.data.email })}
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          accept.mutate({ name, password, locale: i18n.language as Locale });
        }}
      >
        <Field
          label={t('fields.name')}
          name="name"
          required
          maxLength={100}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label={t('fields.password')}
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          hint={t('passwordHint')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <FormError>{errorMessage(accept.error)}</FormError>
        <Button type="submit" disabled={accept.isPending}>
          {t('invite.submit')}
        </Button>
      </form>
    </PublicLayout>
  );
}
