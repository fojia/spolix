import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type WebSocket from 'ws';
import {
  apiTokens,
  issues,
  issueWatchers,
  notifications,
  passwordResets,
  projectMembers,
  sessions,
  users,
} from '../src/db/schema.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

function closeCode(ws: WebSocket) {
  return new Promise((resolve) => ws.once('close', (code) => resolve(code)));
}

async function createToken(cookie: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/tokens',
    headers: { cookie },
    payload: { name: 'member token' },
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe('user deletion', () => {
  it('anonymizes a user, revokes access and preserves history', async () => {
    const { admin, member } = await setupTeam(app);
    const project = await createProject(admin, 'DEL', 'scrum', { visibility: 'private' });
    await admin.ok('POST', '/projects/DEL/members', { userId: member.id, role: 'member' });
    const doneStatus = project.statuses.find((status: { category: string }) => status.category === 'done');
    const open = await admin.ok('POST', '/projects/DEL/issues', {
      title: 'Open assigned issue',
      assigneeId: member.id,
    });
    const done = await admin.ok('POST', '/projects/DEL/issues', {
      title: 'Done assigned issue',
      assigneeId: member.id,
      statusId: doneStatus.id,
    });
    const comment = await member.ok('POST', `/issues/${open.key}/comments`, {
      body: { type: 'doc', content: [{ type: 'paragraph', text: 'member comment' }] },
    });
    await admin.ok('POST', `/users/${member.id}/password-reset`, {});
    const token = await createToken(member.cookie);
    const ws = await app.injectWS('/api/v1/ws', { headers: { cookie: member.cookie } });
    const closed = closeCode(ws);

    expect(
      (await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, member.id))).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await db
          .select({ id: notifications.id })
          .from(notifications)
          .where(eq(notifications.userId, member.id))
      ).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await db
          .select({ id: issueWatchers.issueId })
          .from(issueWatchers)
          .where(eq(issueWatchers.userId, member.id))
      ).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await db
          .select({ userId: projectMembers.userId })
          .from(projectMembers)
          .where(eq(projectMembers.userId, member.id))
      ).length,
    ).toBe(1);

    const response = await admin.call('DELETE', `/users/${member.id}`);
    expect(response.status).toBe(204);

    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row).toMatchObject({
      name: 'Deleted user',
      email: `deleted-${member.id}@deleted.invalid`,
      passwordHash: null,
      isActive: false,
    });
    expect(row!.deletedAt).toBeInstanceOf(Date);
    expect(row!.emailNotifications).toEqual({
      mention: true,
      comment: true,
      assigned: true,
      issueUpdated: false,
      due: true,
    });

    for (const [table, column] of [
      [sessions, sessions.userId],
      [apiTokens, apiTokens.userId],
      [passwordResets, passwordResets.userId],
      [notifications, notifications.userId],
      [issueWatchers, issueWatchers.userId],
      [projectMembers, projectMembers.userId],
    ] as const) {
      expect(await db.select().from(table).where(eq(column, member.id))).toEqual([]);
    }

    const oldSession = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: member.cookie },
    });
    expect(oldSession.statusCode).toBe(401);
    const oldToken = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer(token.token),
    });
    expect(oldToken.statusCode).toBe(401);
    expect(await closed).toBe(4401);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'member@example.com', password: 'user-password' },
    });
    expect(login.statusCode).toBe(401);

    const issueRows = await db.select().from(issues).where(eq(issues.projectId, project.project.id));
    const byId = new Map(issueRows.map((issue) => [issue.id, issue]));
    expect(byId.get(open.id)!.assigneeId).toBeNull();
    expect(byId.get(done.id)!.assigneeId).toBe(member.id);

    const comments = await admin.ok('GET', `/issues/${open.key}/comments`);
    expect(comments.comments.map((row: { id: string }) => row.id)).toContain(comment.id);
    expect(comments.comments.find((row: { id: string }) => row.id === comment.id).authorId).toBe(member.id);

    const inbox = await admin.ok('GET', '/notifications');
    expect(
      inbox.notifications.find((row: { commentId: string }) => row.commentId === comment.id),
    ).toMatchObject({ actorId: member.id, actorName: 'Deleted user', actorDeleted: true });

    const details = await admin.ok('GET', '/projects/DEL');
    expect(details.members.some((memberRow: { userId: string }) => memberRow.userId === member.id)).toBe(
      false,
    );
    const person = details.people.find((row: { id: string }) => row.id === member.id);
    expect(person).toMatchObject({ name: 'Deleted user', isActive: false, deleted: true });

    const assignDeleted = await admin.call('POST', '/projects/DEL/issues', {
      title: 'Cannot assign deleted user',
      assigneeId: member.id,
    });
    expect(assignDeleted.status).toBe(400);
    expect(assignDeleted.body).toEqual({
      error: { code: 'INVALID_REFERENCE', details: { field: 'assignee' } },
    });

    const list = await admin.ok('GET', '/users');
    expect(list.users.some((user: { id: string }) => user.id === member.id)).toBe(false);
    expect(list.users.every((user: { deleted: boolean }) => user.deleted === false)).toBe(true);
    const patch = await admin.call('PATCH', `/users/${member.id}`, { isActive: true });
    expect(patch.status).toBe(404);
  });

  it('enforces self, permission and session-only restrictions', async () => {
    const { admin, member, guest } = await setupTeam(app);

    const self = await admin.call('DELETE', `/users/${admin.id}`);
    expect(self.status).toBe(403);
    expect(self.body).toEqual({ error: { code: 'CANNOT_MODIFY_SELF' } });

    const memberAttempt = await member.call('DELETE', `/users/${guest.id}`);
    expect(memberAttempt.status).toBe(403);
    expect(memberAttempt.body).toEqual({ error: { code: 'FORBIDDEN' } });

    const token = await createToken(admin.cookie);
    const tokenAttempt = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${member.id}`,
      headers: bearer(token.token),
    });
    expect(tokenAttempt.statusCode).toBe(403);
    expect(tokenAttempt.json()).toEqual({ error: { code: 'SESSION_REQUIRED' } });
  });
});
