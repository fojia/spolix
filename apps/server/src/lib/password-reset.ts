import { resources } from '@app/i18n';
import { APP_NAME } from '@app/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { App } from '../app.ts';
import { passwordResets } from '../db/schema.ts';
import { createToken } from './crypto.ts';

/** Creates a one-time password reset token and best-effort emails its URL. */
export async function issuePasswordReset(
  app: App,
  user: { id: string; email: string; locale: 'en' | 'ru' },
  ttl: number,
  expiresKey: 'short' | 'long',
) {
  const { token, hash } = createToken();
  await app.db.transaction(async (tx) => {
    await tx
      .delete(passwordResets)
      .where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt)));
    await tx
      .insert(passwordResets)
      .values({ userId: user.id, tokenHash: hash, expiresAt: new Date(Date.now() + ttl) });
  });
  const url = new URL(`/reset-password/${token}`, app.config.APP_URL).toString();
  let emailed = false;
  if (app.emailer) {
    const localeResources = resources[user.locale] ?? resources.en;
    const strings = localeResources.emails.passwordReset;
    const expires = localeResources.emails.passwordResetExpires[expiresKey];
    const fill = (value: string) =>
      value.replaceAll('{{app}}', APP_NAME).replaceAll('{{url}}', url).replaceAll('{{expires}}', expires);
    await app.emailer
      .send({ to: user.email, subject: fill(strings.subject), text: fill(strings.body) })
      .then(() => {
        emailed = true;
      })
      .catch(() => {});
  }
  return { url, emailed };
}
