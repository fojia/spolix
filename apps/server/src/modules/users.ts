import { resources } from '@app/i18n';
import { APP_NAME } from '@app/shared';
import {
  acceptInvitationInputSchema,
  apiTokenCreatedSchema,
  apiTokenSchema,
  createdInvitationSchema,
  createApiTokenInputSchema,
  invitationPreviewSchema,
  invitationSchema,
  inviteInputSchema,
  meSchema,
  updateUserInputSchema,
  userSchema,
} from '@app/shared';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { apiTokens, invitations, sessions, users } from '../db/schema.ts';
import { requireAuth, requireWorkspacePermission } from '../lib/auth.ts';
import { generateToken } from '../lib/tokens.ts';
import { createToken, hashPassword, hashToken } from '../lib/crypto.ts';
import { toInvitationDto, toUserDto } from '../lib/dto.ts';
import { AppError } from '../lib/errors.ts';
import { createSession, setSessionCookie } from '../lib/sessions.ts';
import { buildMe, getWorkspace } from './workspace.ts';

const INVITATION_TTL = 7 * 24 * 60 * 60 * 1000;
const idParams = z.object({ id: z.uuid() });
const tokenParams = z.object({ token: z.string().min(1).max(200) });

const pendingInvitation = () => and(isNull(invitations.acceptedAt), gt(invitations.expiresAt, new Date()));

const toTokenDto = (row: typeof apiTokens.$inferSelect) => ({
  id: row.id,
  name: row.name,
  prefix: row.prefix,
  createdAt: row.createdAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});

export const usersRoutes: FastifyPluginAsyncZod = async (app) => {
  // ---------- Personal API tokens ----------

  app.get(
    '/auth/tokens',
    { schema: { response: { 200: z.object({ tokens: z.array(apiTokenSchema) }) } } },
    async (request) => {
      const { user } = requireAuth(request);
      const rows = await app.db
        .select()
        .from(apiTokens)
        .where(and(eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)));
      return { tokens: rows.map(toTokenDto) };
    },
  );

  app.post(
    '/auth/tokens',
    {
      schema: {
        body: createApiTokenInputSchema,
        response: { 200: apiTokenCreatedSchema },
      },
    },
    async (request) => {
      const { user } = requireAuth(request);
      const { token, tokenHash, prefix } = generateToken();
      const [row] = await app.db
        .insert(apiTokens)
        .values({ userId: user.id, name: request.body.name, tokenHash, prefix })
        .returning();
      return { ...toTokenDto(row!), token };
    },
  );

  app.delete('/auth/tokens/:id', { schema: { params: idParams } }, async (request, reply) => {
    const { user } = requireAuth(request);
    const updated = await app.db
      .update(apiTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiTokens.id, request.params.id), eq(apiTokens.userId, user.id)))
      .returning({ id: apiTokens.id });
    if (!updated.length) throw new AppError('NOT_FOUND');
    app.events.revoke({ userId: user.id });
    return reply.status(204).send();
  });

  app.get(
    '/users',
    { schema: { response: { 200: z.object({ users: z.array(userSchema) }) } } },
    async (request) => {
      requireWorkspacePermission(request, 'users.view');
      const rows = await app.db.select().from(users).orderBy(asc(users.name));
      return { users: rows.map(toUserDto) };
    },
  );

  app.patch(
    '/users/:id',
    { schema: { params: idParams, body: updateUserInputSchema, response: { 200: userSchema } } },
    async (request) => {
      const auth = requireWorkspacePermission(request, 'users.manage');
      const { id } = request.params;
      if (id === auth.user.id) throw new AppError('CANNOT_MODIFY_SELF');

      const user = await app.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(users)
          .set({ ...request.body, updatedAt: new Date() })
          .where(eq(users.id, id))
          .returning();
        if (!updated) throw new AppError('NOT_FOUND');
        if (request.body.isActive === false) await tx.delete(sessions).where(eq(sessions.userId, id));
        return updated;
      });
      app.events.revoke({ userId: id });
      return toUserDto(user);
    },
  );

  app.get(
    '/invitations',
    { schema: { response: { 200: z.object({ invitations: z.array(invitationSchema) }) } } },
    async (request) => {
      requireWorkspacePermission(request, 'users.manage');
      const rows = await app.db
        .select()
        .from(invitations)
        .where(pendingInvitation())
        .orderBy(asc(invitations.createdAt));
      return { invitations: rows.map(toInvitationDto) };
    },
  );

  app.post(
    '/invitations',
    { schema: { body: inviteInputSchema, response: { 200: createdInvitationSchema } } },
    async (request) => {
      const auth = requireWorkspacePermission(request, 'users.manage');
      const { email, workspaceRole } = request.body;
      const { token, hash } = createToken();

      const invitation = await app.db.transaction(async (tx) => {
        const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
        if (existing) throw new AppError('EMAIL_TAKEN');
        await tx.delete(invitations).where(and(eq(invitations.email, email), isNull(invitations.acceptedAt)));
        const [row] = await tx
          .insert(invitations)
          .values({
            email,
            workspaceRole,
            tokenHash: hash,
            invitedBy: auth.user.id,
            expiresAt: new Date(Date.now() + INVITATION_TTL),
          })
          .returning();
        return row!;
      });

      const url = new URL(`/invite/${token}`, app.config.APP_URL).toString();

      // Best-effort invitation email when SMTP is configured.
      const ws = await getWorkspace(app.db);
      if (app.emailer && ws) {
        const fill = (s: string) =>
          s.replaceAll('{{workspace}}', ws.name).replaceAll('{{app}}', APP_NAME).replaceAll('{{url}}', url);
        const strings = (
          resources[ws.defaultLocale] as { emails: { invitation: { subject: string; body: string } } }
        ).emails.invitation;
        await app.emailer
          .send({ to: email, subject: fill(strings.subject), text: fill(strings.body) })
          .catch(() => {});
      }

      return { invitation: toInvitationDto(invitation), url };
    },
  );

  app.delete('/invitations/:id', { schema: { params: idParams } }, async (request, reply) => {
    requireWorkspacePermission(request, 'users.manage');
    await app.db
      .delete(invitations)
      .where(and(eq(invitations.id, request.params.id), isNull(invitations.acceptedAt)));
    return reply.status(204).send();
  });

  app.get(
    '/invitations/by-token/:token',
    { schema: { params: tokenParams, response: { 200: invitationPreviewSchema } } },
    async (request) => {
      const [invitation] = await app.db
        .select()
        .from(invitations)
        .where(and(eq(invitations.tokenHash, hashToken(request.params.token)), pendingInvitation()));
      const ws = await getWorkspace(app.db);
      if (!invitation || !ws) throw new AppError('INVITATION_INVALID');
      return { email: invitation.email, workspaceName: ws.name };
    },
  );

  app.post(
    '/invitations/by-token/:token/accept',
    {
      config: { rateLimit: {} },
      schema: { params: tokenParams, body: acceptInvitationInputSchema, response: { 200: meSchema } },
    },
    async (request, reply) => {
      const { name, password, locale } = request.body;
      const passwordHash = await hashPassword(password);

      const { me, session } = await app.db.transaction(async (tx) => {
        const [invitation] = await tx
          .update(invitations)
          .set({ acceptedAt: new Date() })
          .where(and(eq(invitations.tokenHash, hashToken(request.params.token)), pendingInvitation()))
          .returning();
        if (!invitation) throw new AppError('INVITATION_INVALID');
        const [user] = await tx
          .insert(users)
          .values({
            email: invitation.email,
            name,
            passwordHash,
            locale,
            workspaceRole: invitation.workspaceRole,
          })
          .onConflictDoNothing({ target: users.email })
          .returning();
        if (!user) throw new AppError('EMAIL_TAKEN');
        const session = await createSession(tx, user.id, request);
        return { me: await buildMe(tx, user), session };
      });

      setSessionCookie(reply, app.config, session.token, session.expiresAt);
      return me;
    },
  );
};
