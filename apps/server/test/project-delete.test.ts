import { eq, sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type WebSocket from 'ws';
import { documentRefs, issues, pages } from '../src/db/schema.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp({ env: { WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true' } });

function multipartFile(content: Buffer, filename = 'delete.txt', contentType = 'text/plain') {
  const boundary = '----spolix-test-boundary';
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
          `Content-Type: ${contentType}\r\n\r\n`,
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

async function upload(
  cookie: string,
  path: string,
  content: Buffer,
  filename = 'delete.txt',
  contentType = 'text/plain',
) {
  const form = multipartFile(content, filename, contentType);
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1${path}`,
    headers: { cookie, ...form.headers },
    payload: form.payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json() as { id: string };
}

function uuidArray(ids: string[]) {
  return sql.raw(`'{${ids.join(',')}}'::uuid[]`);
}

async function countRows(fragment: SQL) {
  const result = await db.execute(sql`select count(*)::int as count ${fragment}`);
  return Number((result as unknown as { rows: { count: number }[] }).rows[0]?.count ?? 0);
}

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)))));
}

describe('permanent project deletion', () => {
  it('requires a workspace admin, an archived project and exact confirmation', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'DEL', 'kanban');
    await admin.ok('POST', '/projects/DEL/members', { userId: member.id, role: 'admin' });

    const active = await admin.call('DELETE', '/projects/DEL', { confirmKey: 'DEL' });
    expect(active.status).toBe(409);
    expect(active.body).toEqual({ error: { code: 'PROJECT_NOT_ARCHIVED' } });

    await admin.ok('PATCH', '/projects/DEL', { archived: true });
    const wrong = await admin.call('DELETE', '/projects/DEL', { confirmKey: 'del' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'confirmKey' } });

    const projectAdmin = await member.call('DELETE', '/projects/DEL', { confirmKey: 'DEL' });
    expect(projectAdmin.status).toBe(403);
    expect(projectAdmin.body).toEqual({ error: { code: 'FORBIDDEN' } });

    const deleted = await admin.call('DELETE', '/projects/DEL', { confirmKey: 'DEL' });
    expect(deleted.status).toBe(204);
    expect((await admin.call('GET', '/projects/DEL')).status).toBe(404);
  });

  it('removes owned rows, objects and references without damaging other projects', async () => {
    const { admin, member } = await setupTeam(app);
    const details = await createProject(admin, 'DEL', 'scrum');
    await createProject(admin, 'KEEP', 'kanban');
    const projectId = details.project.id as string;

    const label = await admin.ok('POST', '/projects/DEL/labels', { name: 'delete-label', color: '#123456' });
    const field = await admin.ok('POST', '/projects/DEL/fields', { name: 'Delete effort', type: 'number' });
    const sprint = await admin.ok('POST', '/projects/DEL/sprints', {});
    await admin.ok('POST', '/projects/DEL/automation', {
      name: 'Cleanup rule',
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'set', field: 'priority', value: 'high' }],
    });
    const hook = await admin.ok('POST', '/projects/DEL/webhooks', {
      url: 'http://127.0.0.1:9/hook',
      events: ['issue.created'],
    });
    const testDelivery = await admin.ok('POST', `/projects/DEL/webhooks/${hook.id}/test`);

    const issue = await admin.ok('POST', '/projects/DEL/issues', {
      title: 'Delete everything',
      assigneeId: member.id,
      sprintId: sprint.id,
      labelIds: [label.id],
      customValues: { [field.id]: 5 },
    });
    const target = await admin.ok('POST', '/projects/DEL/issues', { title: 'Link target' });
    await admin.ok('POST', `/issues/${issue.key}/links`, { targetKey: target.key, type: 'blocks' });
    await member.ok('PUT', `/issues/${issue.key}/watch`, { watched: true });
    const comment = await admin.ok('POST', `/issues/${issue.key}/comments`, {
      body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'cleanup' }] }] },
      internal: false,
    });
    const page = await admin.ok('POST', '/projects/DEL/pages', { title: 'Delete page' });
    await admin.ok('POST', `/issues/${issue.key}/pages`, { pageId: page.id });

    const issueAttachment = await upload(
      admin.cookie,
      `/issues/${issue.key}/attachments`,
      Buffer.from('issue object'),
    );
    const pageAttachment = await upload(
      admin.cookie,
      `/pages/${page.id}/attachments`,
      Buffer.from('page object'),
      'image.png',
      'image/png',
    );
    expect(await app.storage.exists(issueAttachment.id)).toBe(true);
    expect(await app.storage.exists(pageAttachment.id)).toBe(true);

    const keepIssue = await admin.ok('POST', '/projects/KEEP/issues', { title: 'Must survive' });
    const [keepRow] = await db.select().from(issues).where(eq(issues.id, keepIssue.id));
    const [pageRow] = await db.select().from(pages).where(eq(pages.id, page.id));
    if (!keepRow || !pageRow) throw new Error('expected document rows');
    const deletedIssueRows = await db.select().from(issues).where(eq(issues.projectId, projectId));
    await db.insert(documentRefs).values([
      { documentId: keepRow.documentId, refType: 'issue', refId: issue.id },
      { documentId: keepRow.documentId, refType: 'document', refId: pageRow.documentId },
    ]);
    expect(
      await countRows(
        sql`from document_refs where ref_id in (${issue.id}, ${pageRow.documentId}) and document_id = ${keepRow.documentId}`,
      ),
    ).toBe(2);

    const ws = await app.injectWS('/api/v1/ws', {
      headers: { cookie: member.cookie },
    });
    ws.send(JSON.stringify({ type: 'subscribe', projectKey: 'DEL' }));
    expect(await nextMessage(ws)).toEqual({ type: 'subscribed', projectKey: 'DEL' });

    await admin.ok('PATCH', '/projects/DEL', { archived: true });
    const response = await admin.call('DELETE', '/projects/DEL', { confirmKey: 'DEL' });
    expect(response.status).toBe(204);

    // Revocation revalidation notifies the open realtime connection that the project is gone.
    let realtimeMessage = await nextMessage(ws);
    while (realtimeMessage.type !== 'error') realtimeMessage = await nextMessage(ws);
    expect(realtimeMessage).toEqual({ type: 'error', code: 'NOT_FOUND', projectKey: 'DEL' });
    ws.terminate();

    expect(await app.storage.exists(issueAttachment.id)).toBe(false);
    expect(await app.storage.exists(pageAttachment.id)).toBe(false);
    expect((await admin.call('GET', `/issues/${keepIssue.key}`)).status).toBe(200);

    const issueIds = uuidArray([issue.id, target.id]);
    const pageIds = uuidArray([page.id]);
    const documentIds = uuidArray([...deletedIssueRows.map((row) => row.documentId), pageRow.documentId]);
    const commentIds = uuidArray([comment.id]);
    const webhookIds = uuidArray([hook.id]);
    const labelIds = uuidArray([label.id]);
    const fieldIds = uuidArray([field.id]);
    const checks: [string, SQL][] = [
      ['projects', sql`from projects where id = ${projectId}`],
      ['issues', sql`from issues where project_id = ${projectId} or id = any(${issueIds})`],
      ['pages', sql`from pages where project_id = ${projectId} or id = any(${pageIds})`],
      ['documents', sql`from documents where id = any(${documentIds})`],
      ['comments', sql`from comments where issue_id = any(${issueIds}) or id = any(${commentIds})`],
      [
        'attachments',
        sql`from attachments where issue_id = any(${issueIds}) or page_id = any(${pageIds}) or comment_id = any(${commentIds})`,
      ],
      ['activity', sql`from activity where project_id = ${projectId} or issue_id = any(${issueIds})`],
      [
        'notifications',
        sql`from notifications where issue_id = any(${issueIds}) or comment_id = any(${commentIds})`,
      ],
      [
        'document_refs',
        sql`from document_refs where document_id = any(${documentIds}) or comment_id = any(${commentIds}) or ref_id = any(${issueIds}) or ref_id = any(${documentIds})`,
      ],
      ['issue_pages', sql`from issue_pages where issue_id = any(${issueIds}) or page_id = any(${pageIds})`],
      ['views', sql`from views where project_id = ${projectId}`],
      ['webhooks', sql`from webhooks where project_id = ${projectId}`],
      [
        'webhook_deliveries',
        sql`from webhook_deliveries where webhook_id = any(${webhookIds}) or id = ${testDelivery.id}`,
      ],
      ['sprints', sql`from sprints where project_id = ${projectId}`],
      ['labels', sql`from labels where project_id = ${projectId}`],
      [
        'issue_labels',
        sql`from issue_labels where issue_id = any(${issueIds}) or label_id = any(${labelIds})`,
      ],
      ['statuses', sql`from statuses where project_id = ${projectId}`],
      ['issue_types', sql`from issue_types where project_id = ${projectId}`],
      ['custom_fields', sql`from custom_fields where project_id = ${projectId}`],
      [
        'issue_field_values',
        sql`from issue_field_values where issue_id = any(${issueIds}) or field_id = any(${fieldIds})`,
      ],
      ['project_members', sql`from project_members where project_id = ${projectId}`],
      ['automation_rules', sql`from automation_rules where project_id = ${projectId}`],
      ['issue_watchers', sql`from issue_watchers where issue_id = any(${issueIds})`],
      [
        'issue_links',
        sql`from issue_links where source_id = any(${issueIds}) or target_id = any(${issueIds})`,
      ],
    ];
    for (const [table, fragment] of checks) {
      expect(await countRows(fragment), table).toBe(0);
    }
  });
});
