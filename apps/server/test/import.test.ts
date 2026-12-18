import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { documentRefs } from '../src/db/schema.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

const JIRA_CSV = `"Issue key","Summary","Issue Type","Status","Priority","Assignee","Labels","Sprint","Story Points","Due date","Description","Parent"
"WEB-1","Login bug","Bug","In Progress","High","Admin","ui backend","Sprint 1 (1)","2.5","15/Jan/26","Steps to reproduce\n\nExpected result",""
"WEB-2","API docs","Story","To Do","Medium","","","","5","2026-02-01","Write API docs","WEB-3"
"WEB-3","Epic task","Epic","Done","Low","","","","","","",""`;

const TRELLO = {
  name: 'Board',
  lists: [
    { id: 'l1', name: 'To Do' },
    { id: 'l2', name: 'Done' },
  ],
  labels: [{ id: 'lb1', name: 'urgent', color: 'red' }],
  members: [{ id: 'm1', fullName: 'Admin', username: 'admin' }],
  cards: [
    {
      id: 'c1',
      name: 'Card one',
      desc: 'Details here',
      idList: 'l1',
      idLabels: ['lb1'],
      idMembers: ['m1'],
      due: '2026-03-01T00:00:00.000Z',
    },
    { id: 'c2', name: 'Done card', desc: '', idList: 'l2', closed: true },
    { id: 'c3', name: 'Active card', desc: '', idList: 'l1' },
  ],
  checklists: [
    {
      id: 'cl1',
      idCard: 'c1',
      name: 'Checklist',
      checkItems: [
        { name: 'Step 1', state: 'complete' },
        { name: 'Step 2', state: 'incomplete' },
      ],
    },
  ],
};

describe('import', () => {
  it('imports Jira CSV: config, fields, parents', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await admin.ok('POST', '/projects/WEB/sprints', { name: 'Sprint 1' });
    const result = await admin.ok('POST', '/projects/WEB/import', {
      source: 'jira-csv',
      data: JIRA_CSV,
    });
    expect(result.created).toBe(3);
    expect(result.errors).toHaveLength(0);

    const details = await admin.ok('GET', '/projects/WEB');
    // New statuses/types/labels were created on demand.
    expect(details.statuses.map((s: { name: string }) => s.name)).toEqual(
      expect.arrayContaining(['In Progress', 'To Do', 'Done']),
    );
    expect(details.issueTypes.map((t: { name: string }) => t.name)).toEqual(
      expect.arrayContaining(['Bug', 'Story', 'Epic']),
    );
    expect(details.labels.map((l: { name: string }) => l.name)).toEqual(
      expect.arrayContaining(['ui', 'backend']),
    );

    const bug = await admin.ok('GET', '/issues/WEB-1');
    expect(bug.issue.title).toBe('Login bug');
    expect(bug.issue.priority).toBe('high');
    expect(bug.issue.estimate).toBe(3);
    expect(bug.issue.dueDate).toBe('2026-01-15');
    expect(bug.issue.assigneeId).toBe(admin.id);
    expect(bug.issue.sprintId).not.toBeNull();

    const epic = await admin.ok('GET', '/issues/WEB-3');
    const docs = await admin.ok('GET', '/issues/WEB-2');
    expect(docs.issue.parentId).toBe(epic.issue.id);
    expect(docs.issue.estimate).toBe(5);

    const view = await admin.ok('POST', '/projects/WEB/views/run', { query: {} });
    expect(view.issues).toHaveLength(3);
  });

  it('stores imported mentions without sending import-time mention notifications', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const csv = [
      '"Summary","Description"',
      '"Imported mention","@member@example.com please review after the bulk import"',
    ].join('\n');

    const result = await admin.ok('POST', '/projects/WEB/import', { source: 'jira-csv', data: csv });
    expect(result.created).toBe(1);
    expect(result.errors).toEqual([]);

    const details = await admin.ok('GET', '/issues/WEB-1');
    const refs = await db
      .select({ refType: documentRefs.refType, refId: documentRefs.refId })
      .from(documentRefs)
      .where(eq(documentRefs.documentId, details.document.documentId));
    expect(refs).toContainEqual({ refType: 'user', refId: member.id });

    const inbox = await member.ok('GET', '/notifications');
    expect(inbox.notifications.filter((n: { type: string }) => n.type === 'mention')).toEqual([]);
  });

  it('infers categories and type levels for unfamiliar Jira values', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const csv = [
      '"Summary","Issue Type","Status","Assignee"',
      '"Custom import","Epic Initiative","Blocked","dmi"',
    ].join('\n');
    const result = await admin.ok('POST', '/projects/WEB/import', { source: 'jira-csv', data: csv });
    expect(result.created).toBe(1);
    expect(result.errors).toEqual([]);
    const details = await admin.ok('GET', '/projects/WEB');
    expect(details.statuses.find((s: { name: string }) => s.name === 'Blocked').category).toBe('in_progress');
    expect(details.issueTypes.find((t: { name: string }) => t.name === 'Epic Initiative').level).toBe('epic');
    const issue = await admin.ok('GET', '/issues/WEB-1');
    expect(issue.issue.assigneeId).toBe(admin.id);
  });

  it('imports Trello JSON board', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const result = await admin.ok('POST', '/projects/WEB/import', {
      source: 'trello',
      data: JSON.stringify(TRELLO),
    });
    expect(result.created).toBe(2);
    expect(result.skipped).toBe(1);

    const card = await admin.ok('GET', '/issues/WEB-1');
    expect(card.issue.title).toBe('Card one');
    expect(card.issue.assigneeId).toBe(admin.id);
    expect(card.issue.dueDate).toBe('2026-03-01');
    expect(card.issue.labelIds).toHaveLength(1);
    const details = await admin.ok('GET', '/projects/WEB');
    const doneStatus = details.statuses.find((s: { name: string }) => s.name === 'Done');
    expect(doneStatus.category).toBe('done');
    // Checklist text landed in the document.
    expect(JSON.stringify(card.document.content)).toContain('Step 1');
  });

  it('accepts Jira CSV imports larger than one MiB', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const rows = Array.from({ length: 100 }, (_, i) => `"Bulk ${i}","${'description text '.repeat(1600)}"`);
    const csv = ['"Summary","Description"', ...rows].join('\n');
    expect(Buffer.byteLength(csv)).toBeGreaterThan(2_500_000);

    const result = await admin.ok('POST', '/projects/WEB/import', { source: 'jira-csv', data: csv });
    expect(result.created).toBe(100);
    expect(result.errors).toEqual([]);
  }, 30000);

  it('reports oversized JSON bodies as PAYLOAD_TOO_LARGE', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const response = await admin.call('POST', '/projects/WEB/issues', { title: 'x'.repeat(1_100_000) });
    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: { code: 'PAYLOAD_TOO_LARGE' } });
  });

  it('rejects bad payloads and non-managers', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const bad = await admin.call('POST', '/projects/WEB/import', {
      source: 'jira-csv',
      data: 'no,headers\n1,2',
    });
    expect(bad.status).toBe(400);
    const forbidden = await member.call('POST', '/projects/WEB/import', {
      source: 'trello',
      data: '{}',
    });
    expect(forbidden.status).toBe(403);
  });
});
