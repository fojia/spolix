import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

/** Parses the single SSE message of an MCP response into its JSON-RPC payload. */
function sse(body: string) {
  const data = body
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('');
  return JSON.parse(data) as { result?: unknown; error?: { code: number; message: string } };
}

function rpc(cookie: string) {
  let id = 0;
  return async (method: string, params: object, headers: Record<string, string> = {}) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        cookie,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      payload: { jsonrpc: '2.0', id: ++id, method, params },
    });
    return { status: response.statusCode, body: sse(response.body) };
  };
}

const tool = (name: string, args: object) => ['tools/call', { name, arguments: args }] as const;

describe('MCP endpoint', () => {
  it('serves the issue workflow over JSON-RPC', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);

    const init = await call('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    expect(init.status).toBe(200);

    const list = await call('tools/list', {});
    const names = (list.body.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    for (const expected of [
      'list_projects',
      'search_issues',
      'get_issue',
      'my_issues',
      'list_sprints',
      'get_page',
      'create_issue',
      'update_issue',
      'set_issue_description',
      'add_comment',
      'create_page',
      'update_page',
    ])
      expect(names).toContain(expected);

    const created = await call(
      ...tool('create_issue', {
        projectKey: 'WEB',
        title: 'MCP test issue',
        priority: 'high',
        assignee: 'member@example.com',
        descriptionMarkdown: '## Goal\n\nShip **it**',
      }),
    );
    const createdText = (created.body.result as { content: { text: string }[] }).content[0]!.text;
    const issue = JSON.parse(createdText) as {
      key: string;
      priority: string;
      assignee: string;
      type: string;
    };
    expect(issue.key).toBe('WEB-1');
    expect(issue.priority).toBe('high');
    expect(issue.assignee).toBe('member@example.com');
    expect(issue.type).toBe('Task');

    const projects = await call(...tool('list_projects', {}));
    const projectsText = (projects.body.result as { content: { text: string }[] }).content[0]!.text;
    expect(projectsText).toContain('WEB');

    const got = await call(...tool('get_issue', { key: 'WEB-1' }));
    const markdown = (got.body.result as { content: { text: string }[] }).content[0]!.text;
    expect(markdown).toContain('# WEB-1 — MCP test issue');
    expect(markdown).toContain('- Priority: High');
    expect(markdown).toContain('## Goal');
    expect(markdown).toContain('Ship **it**');

    const updated = await call(...tool('update_issue', { key: 'WEB-1', status: 'In Progress' }));
    const updatedText = (updated.body.result as { content: { text: string }[] }).content[0]!.text;
    expect((updated.body.result as { isError?: boolean }).isError).toBeUndefined();
    const details = await admin.ok('GET', '/issues/WEB-1');
    const d = await createProject(admin, 'WEB2').catch(() => null);
    void d;
    void updatedText;
    const proj = await admin.ok('GET', '/projects/WEB');
    const inProgress = proj.statuses.find((s: { name: string }) => s.name === 'In Progress');
    expect(details.issue.statusId).toBe(inProgress.id);

    const badStatus = await call(...tool('update_issue', { key: 'WEB-1', status: 'Nonexistent' }));
    expect((badStatus.body.result as { isError?: boolean }).isError).toBe(true);

    const comment = await call(
      ...tool('add_comment', { key: 'WEB-1', markdown: 'Done in [PR](https://x.dev/1)' }),
    );
    expect((comment.body.result as { isError?: boolean }).isError).toBeUndefined();
    const comments = await admin.ok('GET', '/issues/WEB-1/comments');
    expect(comments.comments).toHaveLength(1);
    expect(JSON.stringify(comments.comments[0].body)).toContain('https://x.dev/1');

    const desc = await call(...tool('set_issue_description', { key: 'WEB-1', markdown: 'New body' }));
    expect((desc.body.result as { isError?: boolean }).isError).toBeUndefined();
    const after = await admin.ok('GET', '/issues/WEB-1');
    expect(JSON.stringify(after.document.content)).toContain('New body');

    const page = await call(
      ...tool('create_page', { projectKey: 'WEB', title: 'Spec', markdown: 'Hello wiki' }),
    );
    const pageText = (page.body.result as { content: { text: string }[] }).content[0]!.text;
    const pageId = (JSON.parse(pageText) as { id: string }).id;
    const gotPage = await call(...tool('get_page', { pageId }));
    expect((gotPage.body.result as { content: { text: string }[] }).content[0]!.text).toContain('Hello wiki');
  });

  it('covers search, my issues, sprints, page updates and error enrichment', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const sprint = await admin.ok('POST', '/projects/WEB/sprints', {});
    const call = rpc(admin.cookie);
    const textOf = (r: { body: { result?: unknown } }) =>
      (r.body.result as { content: { text: string }[] }).content[0]!.text;
    const isError = (r: { body: { result?: unknown } }) => (r.body.result as { isError?: boolean }).isError;

    await call(
      ...tool('create_issue', {
        projectKey: 'WEB',
        title: 'Searchable umbrella',
        assignee: 'admin@example.com',
        sprintId: sprint.id,
      }),
    );

    // search_issues humanizes results.
    const found = await call(...tool('search_issues', { query: 'umbrella' }));
    expect(isError(found)).toBeUndefined();
    expect(textOf(found)).toContain('Searchable umbrella');
    expect(textOf(found)).toContain('"status"');

    // my_issues resolves the caller's assignments with readable names.
    const mine = await call(...tool('my_issues', { scope: 'assigned' }));
    expect(textOf(mine)).toContain('Searchable umbrella');
    expect(textOf(mine)).not.toContain('"statusId": null');

    // list_sprints returns project sprints.
    const sprints = await call(...tool('list_sprints', { projectKey: 'WEB' }));
    expect(textOf(sprints)).toContain(sprint.name);

    // update_page replaces content and renames.
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Old title' });
    const updated = await call(
      ...tool('update_page', { pageId: page.id, markdown: 'Fresh body', title: 'New title' }),
    );
    expect(isError(updated)).toBeUndefined();
    const after = await admin.ok('GET', `/pages/${page.id}`);
    expect(after.page.title).toBe('New title');
    expect(JSON.stringify(after.document.content)).toContain('Fresh body');

    // Error enrichment: unknown issue spells out the failure and hints at discovery.
    const missing = await call(...tool('get_issue', { key: 'WEB-99' }));
    expect(isError(missing)).toBe(true);
    expect(textOf(missing)).toContain('NOT_FOUND');
    expect(textOf(missing)).toContain('search_issues');

    // Unknown assignee lists active members.
    const badPerson = await call(
      ...tool('create_issue', { projectKey: 'WEB', title: 'X', assignee: 'nobody@example.com' }),
    );
    expect(isError(badPerson)).toBe(true);
    expect(textOf(badPerson)).toContain('member@example.com');

    // Unknown type lists valid options.
    const badType = await call(
      ...tool('create_issue', { projectKey: 'WEB', title: 'X', type: 'Nonexistent' }),
    );
    expect(isError(badType)).toBe(true);
    expect(textOf(badType)).toContain('Task');

    // Subtask creation resolves parentKey through the parent issue.
    const sub = await call(
      ...tool('create_issue', {
        projectKey: 'WEB',
        title: 'Child work',
        type: 'subtask',
        parentKey: 'WEB-1',
      }),
    );
    expect(isError(sub)).toBeUndefined();
    const subDetails = await admin.ok('GET', `/issues/${JSON.parse(textOf(sub)).key}`);
    expect(subDetails.issue.parentId).not.toBeNull();

    // Tools surface failures instead of crashing: wrong project and page ids.
    const noSprints = await call(...tool('list_sprints', { projectKey: 'NOPE' }));
    expect(isError(noSprints)).toBe(true);
    const missingId = '00000000-0000-0000-0000-000000000000';
    const noPage = await call(...tool('get_page', { pageId: missingId }));
    expect(isError(noPage)).toBe(true);
    const noPageUpdate = await call(...tool('update_page', { pageId: missingId, markdown: 'x' }));
    expect(isError(noPageUpdate)).toBe(true);
    const noProjectPage = await call(...tool('create_page', { projectKey: 'NOPE', title: 'x' }));
    expect(isError(noProjectPage)).toBe(true);

    // update_issue without fields is a clear no-op error.
    const noop = await call(...tool('update_issue', { key: 'WEB-1' }));
    expect(isError(noop)).toBe(true);
    expect(textOf(noop).toLowerCase()).toContain('nothing');

    // Invalid markdown input is a validation error, not a crash.
    const deep = Array.from({ length: 100 }, (_, i) => '  '.repeat(i) + '- x').join('\n');
    const bomb = await call(...tool('add_comment', { key: 'WEB-1', markdown: deep }));
    expect(isError(bomb)).toBe(true);
    expect(textOf(bomb)).toContain('nesting');

    // Server-side validation errors forward details: deep nesting rejected by the document endpoint.
    const bombDesc = await call(...tool('set_issue_description', { key: 'WEB-1', markdown: deep }));
    expect(isError(bombDesc)).toBe(true);
    expect(textOf(bombDesc)).toContain('VALIDATION_ERROR');
    expect(textOf(bombDesc)).toContain('details');

    void member;
  });

  it('requires authentication', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { 'content-type': 'application/json' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    expect(response.statusCode).toBe(401);
  });

  it('offers only read tools to read-scoped tokens', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await admin.ok('POST', '/projects/WEB/issues', { title: 'Readable' });
    const token = await admin.ok('POST', '/auth/tokens', { name: 'reader', scope: 'read' });
    const read = async (method: string, params: object) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/mcp',
        headers: {
          authorization: `Bearer ${token.token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: { jsonrpc: '2.0', id: 1, method, params },
      });
      return { status: response.statusCode, body: sse(response.body) };
    };
    const list = await read('tools/list', {});
    const names = (list.body.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(names).toContain('get_issue');
    expect(names).not.toContain('create_issue');

    const got = await read('tools/call', { name: 'get_issue', arguments: { key: 'WEB-1' } });
    expect((got.body.result as { content: { text: string }[] }).content[0]!.text).toContain('Readable');

    const listed = await read('tools/call', { name: 'list_issues', arguments: { projectKey: 'WEB' } });
    const listedText = (listed.body.result as { content: { text: string }[] }).content[0]!.text;
    expect(listedText).toContain('Readable');
  });

  it('lets read-scoped tokens run view queries but not writes over REST', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await admin.ok('POST', '/projects/WEB/issues', { title: 'Queryable' });
    const token = await admin.ok('POST', '/auth/tokens', { name: 'reader', scope: 'read' });
    const bearer = { authorization: `Bearer ${token.token}` };

    const run = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/WEB/views/run',
      headers: bearer,
      payload: { query: {} },
    });
    expect(run.statusCode).toBe(200);
    expect(JSON.stringify(run.json())).toContain('Queryable');

    const write = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/WEB/issues',
      headers: bearer,
      payload: { title: 'Nope' },
    });
    expect(write.statusCode).toBe(403);
    expect(write.json().error.code).toBe('TOKEN_READ_ONLY');
  });

  it('rejects crafted write-tool calls from read-scoped tokens', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const token = await admin.ok('POST', '/auth/tokens', { name: 'reader', scope: 'read' });
    // The tool is not registered for read tokens, so even a correctly named call must fail
    // before reaching the REST layer — and no issue may appear.
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        authorization: `Bearer ${token.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'create_issue', arguments: { projectKey: 'WEB', title: 'Escalation attempt' } },
      },
    });
    const body = sse(response.body) as { result?: { isError?: boolean }; error?: object };
    const failed = body.error !== undefined || body.result?.isError === true;
    expect(failed).toBe(true);
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/WEB/issues',
      headers: { authorization: `Bearer ${token.token}` },
    });
    expect(JSON.stringify(list.json())).not.toContain('Escalation attempt');
  });

  it('rejects unknown tool arguments instead of silently dropping them', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);
    // Agents guess parameter names (labels is the classic example). An unknown key must fail
    // loudly — otherwise the agent believes the issue was labeled when nothing was applied.
    const result = await call(
      ...tool('create_issue', { projectKey: 'WEB', title: 'X', labels: ['frontend'] }),
    );
    const body = result.body as {
      result?: { isError?: boolean; content: { text: string }[] };
      error?: { message: string };
    };
    const text = body.result?.content?.[0]?.text ?? body.error?.message ?? '';
    const failed = body.error !== undefined || body.result?.isError === true;
    expect(failed).toBe(true);
    expect(text).toContain('labels');
    const probe = await admin.call('GET', '/issues/WEB-1');
    expect(probe.status).toBe(404);
  });

  it('unassigns an issue with assignee null', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);
    const textOf = (r: { body: { result?: unknown } }) =>
      (r.body.result as { content: { text: string }[] }).content[0]!.text;

    await call(
      ...tool('create_issue', { projectKey: 'WEB', title: 'Assignable', assignee: 'member@example.com' }),
    );
    let details = await admin.ok('GET', '/issues/WEB-1');
    expect(details.issue.assigneeId).not.toBeNull();

    const unassigned = await call(...tool('update_issue', { key: 'WEB-1', assignee: null }));
    expect((unassigned.body.result as { isError?: boolean }).isError).toBeUndefined();
    expect(textOf(unassigned)).not.toContain('member@example.com');
    details = await admin.ok('GET', '/issues/WEB-1');
    expect(details.issue.assigneeId).toBeNull();
  });

  it('strips a repeated title heading from page markdown and keeps round-trips stable', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);
    const textOf = (r: { body: { result?: unknown } }) =>
      (r.body.result as { content: { text: string }[] }).content[0]!.text;
    const isError = (r: { body: { result?: unknown } }) => (r.body.result as { isError?: boolean }).isError;

    // Agents naturally repeat the title as a leading H1; stored only once, the export shows it once.
    const page = await call(
      ...tool('create_page', {
        projectKey: 'WEB',
        title: 'Release process',
        markdown: '# Release process\n\n## Steps\n\n1. Tag it',
      }),
    );
    expect(isError(page)).toBeUndefined();
    const pageId = (JSON.parse(textOf(page)) as { id: string }).id;
    const first = await call(...tool('get_page', { pageId }));
    const exported = textOf(first);
    expect(exported.match(/# Release process/g)).toHaveLength(1);
    expect(exported).toContain('## Steps');

    // A leading H1 that does NOT match the title is real content and must survive.
    const other = await call(
      ...tool('create_page', {
        projectKey: 'WEB',
        title: 'Glossary',
        markdown: '# Terms used in the project\n\nSome body',
      }),
    );
    const otherId = (JSON.parse(textOf(other)) as { id: string }).id;
    const otherExport = textOf(await call(...tool('get_page', { pageId: otherId })));
    expect(otherExport).toContain('# Terms used in the project');

    // Round-trip: feeding the export back into update_page must not grow another heading.
    await call(...tool('update_page', { pageId, markdown: exported }));
    const second = textOf(await call(...tool('get_page', { pageId })));
    expect(second).toBe(exported);
  });

  it('lists issues with filters through the view engine', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);
    const textOf = (r: { body: { result?: unknown } }) =>
      (r.body.result as { content: { text: string }[] }).content[0]!.text;
    const isError = (r: { body: { result?: unknown } }) => (r.body.result as { isError?: boolean }).isError;
    const keysOf = (r: { body: { result?: unknown } }) =>
      (JSON.parse(textOf(r)) as { issues: { key: string }[] }).issues.map((i) => i.key);

    await admin.ok('POST', '/projects/WEB/labels', { name: 'frontend', color: '#3b82f6' });
    const sprint = await admin.ok('POST', '/projects/WEB/sprints', { name: 'Sprint 1' });
    await call(...tool('create_issue', { projectKey: 'WEB', title: 'Alpha epic', type: 'Epic' }));
    await call(
      ...tool('create_issue', {
        projectKey: 'WEB',
        title: 'Beta story',
        assignee: 'member@example.com',
        labels: ['frontend'],
        sprintId: sprint.id,
        parentKey: 'WEB-1',
        type: 'Story',
      }),
    );
    await call(...tool('create_issue', { projectKey: 'WEB', title: 'Gamma unlabeled' }));

    // No filters enumerates everything in the project.
    expect(keysOf(await call(...tool('list_issues', { projectKey: 'WEB' })))).toEqual([
      'WEB-1',
      'WEB-2',
      'WEB-3',
    ]);

    // Combined filters: status list + unassigned.
    const filtered = await call(
      ...tool('list_issues', { projectKey: 'WEB', status: ['To Do'], assignee: 'unassigned' }),
    );
    expect(keysOf(filtered)).toEqual(['WEB-1', 'WEB-3']);

    // Assignee by email, label by name, sprint by name, text contains.
    expect(
      keysOf(await call(...tool('list_issues', { projectKey: 'WEB', assignee: 'member@example.com' }))),
    ).toEqual(['WEB-2']);
    expect(keysOf(await call(...tool('list_issues', { projectKey: 'WEB', label: 'frontend' })))).toEqual([
      'WEB-2',
    ]);
    expect(keysOf(await call(...tool('list_issues', { projectKey: 'WEB', sprint: 'Sprint 1' })))).toEqual([
      'WEB-2',
    ]);
    expect(keysOf(await call(...tool('list_issues', { projectKey: 'WEB', sprint: 'backlog' })))).toEqual([
      'WEB-1',
      'WEB-3',
    ]);
    expect(keysOf(await call(...tool('list_issues', { projectKey: 'WEB', text: 'beta' })))).toEqual([
      'WEB-2',
    ]);
    expect(keysOf(await call(...tool('list_issues', { projectKey: 'WEB', parentKey: 'WEB-1' })))).toEqual([
      'WEB-2',
    ]);

    // Filter errors spell out valid values.
    const badLabel = await call(...tool('list_issues', { projectKey: 'WEB', label: 'nope' }));
    expect(isError(badLabel)).toBe(true);
    expect(textOf(badLabel)).toContain('frontend');
    const badSprint = await call(...tool('list_issues', { projectKey: 'WEB', sprint: 'nope' }));
    expect(isError(badSprint)).toBe(true);
    expect(textOf(badSprint)).toContain('Sprint 1');
  });

  it('manages labels, sprints and project context', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);
    const textOf = (r: { body: { result?: unknown } }) =>
      (r.body.result as { content: { text: string }[] }).content[0]!.text;
    const isError = (r: { body: { result?: unknown } }) => (r.body.result as { isError?: boolean }).isError;

    await admin.ok('POST', '/projects/WEB/labels', { name: 'ui', color: '#8b5cf6' });

    // Labels apply by name on create and are humanized back to names.
    const created = await call(
      ...tool('create_issue', { projectKey: 'WEB', title: 'Labeled', labels: ['ui'] }),
    );
    expect(isError(created)).toBeUndefined();
    expect(textOf(created)).toContain('"ui"');
    let details = await admin.ok('GET', '/issues/WEB-1');
    expect(details.issue.labelIds).toHaveLength(1);

    // Update replaces the set; empty array clears.
    await admin.ok('POST', '/projects/WEB/labels', { name: 'backend', color: '#22c55e' });
    await call(...tool('update_issue', { key: 'WEB-1', labels: ['backend'] }));
    details = await admin.ok('GET', '/issues/WEB-1');
    expect(details.issue.labelIds).toHaveLength(1);
    const cleared = await call(...tool('update_issue', { key: 'WEB-1', labels: [] }));
    expect(isError(cleared)).toBeUndefined();
    details = await admin.ok('GET', '/issues/WEB-1');
    expect(details.issue.labelIds ?? []).toHaveLength(0);

    // Unknown labels list what exists instead of failing silently.
    const badLabel = await call(...tool('update_issue', { key: 'WEB-1', labels: ['nope'] }));
    expect(isError(badLabel)).toBe(true);
    expect(textOf(badLabel)).toContain('backend');

    // Sprint lifecycle: create with goal, start with default dates, complete into the next sprint.
    const created2 = await call(...tool('create_sprint', { projectKey: 'WEB', goal: 'Ship it' }));
    expect(isError(created2)).toBeUndefined();
    expect(textOf(created2)).toContain('Ship it');
    const started = await call(...tool('start_sprint', { projectKey: 'WEB', sprint: 'Sprint 1' }));
    expect(isError(started)).toBeUndefined();
    const startedJson = JSON.parse(textOf(started)) as { state: string; startDate: string; endDate: string };
    expect(startedJson.state).toBe('active');
    expect(startedJson.endDate > startedJson.startDate).toBe(true);
    await call(...tool('create_sprint', { projectKey: 'WEB', name: 'Sprint 2' }));
    const completed = await call(
      ...tool('complete_sprint', { projectKey: 'WEB', sprint: 'Sprint 1', moveOpenIssuesTo: 'Sprint 2' }),
    );
    expect(isError(completed)).toBeUndefined();
    expect(textOf(completed)).toContain('"closed"');
    expect(textOf(completed)).toContain('report');

    // Sprint management errors are explicit.
    const badStart = await call(...tool('start_sprint', { projectKey: 'WEB', sprint: 'nope' }));
    expect(isError(badStart)).toBe(true);

    // get_project hands the agent valid values upfront.
    const project = await call(...tool('get_project', { projectKey: 'WEB' }));
    for (const token of ['To Do', 'In Progress', 'Epic', 'ui', 'backend', 'member@example.com', 'Sprint 2'])
      expect(textOf(project)).toContain(token);

    // list_pages returns the wiki tree.
    await admin.ok('POST', '/projects/WEB/pages', { title: 'Root page' });
    const pages = await call(...tool('list_pages', { projectKey: 'WEB' }));
    expect(textOf(pages)).toContain('Root page');
  });

  it('leads error messages with the meaningful part', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);
    const textOf = (r: { body: { result?: unknown } }) =>
      (r.body.result as { content: { text: string }[] }).content[0]!.text;

    const missing = await call(...tool('get_issue', { key: 'WEB-99' }));
    const message = textOf(missing);
    expect(message.startsWith('NOT_FOUND')).toBe(true);
    expect(message).toContain('search_issues');
    // Wire noise is still there for debugging, but trailing.
    expect(message.indexOf('GET /issues/WEB-99')).toBeGreaterThan(message.indexOf('NOT_FOUND'));
  });

  it('enriches search results with type, priority and assignee', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);
    const textOf = (r: { body: { result?: unknown } }) =>
      (r.body.result as { content: { text: string }[] }).content[0]!.text;

    await call(
      ...tool('create_issue', {
        projectKey: 'WEB',
        title: 'Searchable rich result',
        type: 'Bug',
        priority: 'urgent',
        assignee: 'member@example.com',
      }),
    );
    const found = await call(...tool('search_issues', { query: 'rich' }));
    const text = textOf(found);
    expect(text).toContain('"Bug"');
    expect(text).toContain('urgent');
    expect(text).toContain('member@example.com');
  });
});

describe('activity provenance', () => {
  it('marks operations performed through MCP and with agent tokens', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    // Through MCP — marked 'mcp' regardless of auth transport.
    const call = rpc(admin.cookie);
    await call('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'tést', version: '1' },
    });
    const created = await call(...tool('create_issue', { projectKey: 'WEB', title: 'MCP provenance probe' }));
    expect((created.body.result as { isError?: boolean }).isError).toBeUndefined();
    const issue = JSON.parse((created.body.result as { content: { text: string }[] }).content[0]!.text) as {
      key: string;
    };

    // Through a plain token — null; through an agent-flagged token — 'agent'.
    const mk = async (agent: boolean) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/tokens',
        headers: { cookie: admin.cookie },
        payload: { name: `t-${agent}`, scope: 'write', agent, expiresInDays: null },
      });
      expect(response.statusCode).toBe(200);
      return response.json().token as string;
    };
    const plain = await mk(false);
    const agentToken = await mk(true);
    for (const [token, title] of [
      [plain, 'Plain token probe'],
      [agentToken, 'Agent token probe'],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/projects/WEB/issues',
        headers: { authorization: `Bearer ${token}` },
        payload: { title },
      });
      expect(response.statusCode).toBe(200);
    }

    const { activity } = await import('../src/db/schema.ts');
    const { desc } = await import('drizzle-orm');
    const rows = await app.db
      .select({ via: activity.via, action: activity.action })
      .from(activity)
      .orderBy(desc(activity.createdAt));
    const createdRows = rows.filter((row) => row.action === 'issue.created');
    const byOrder = createdRows.map((row) => row.via).sort();
    expect(createdRows.length).toBeGreaterThanOrEqual(3);
    expect(byOrder).toContain('mcp:tést');
    expect(byOrder).toContain('agent');
    expect(byOrder).toContain(null);
    const history = await app.inject({
      method: 'GET',
      url: `/api/v1/issues/${issue.key}/activity`,
      headers: { cookie: admin.cookie },
    });
    expect(history.statusCode).toBe(200);
    expect(
      history.json().activity.find((row: { action: string }) => row.action === 'issue.created').via,
    ).toBe('mcp:tést');
  });

  it('marks issue moves with a status patch performed with agent tokens', async () => {
    const { admin } = await setupTeam(app);
    const project = await createProject(admin, 'WEB');
    const done = project.statuses.find((s: { category: string }) => s.category === 'done');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Move me' });
    const tokenResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/tokens',
      headers: { cookie: admin.cookie },
      payload: { name: 'move-agent', scope: 'write', agent: true, expiresInDays: null },
    });
    const token = tokenResponse.json().token as string;

    const moved = await app.inject({
      method: 'POST',
      url: `/api/v1/issues/${issue.key}/move`,
      headers: { authorization: `Bearer ${token}` },
      payload: { patch: { statusId: done.id } },
    });
    expect(moved.statusCode).toBe(200);

    const history = await admin.ok('GET', `/issues/${issue.key}/activity`);
    const update = history.activity.find(
      (row: { action: string; payload: { changes?: object } }) =>
        row.action === 'issue.updated' && row.payload.changes && 'statusId' in row.payload.changes,
    );
    expect(update).toBeTruthy();
    expect(update.via).toBe('agent');
  });

  it('marks wiki page versions created or edited through MCP and with agent tokens', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const call = rpc(admin.cookie);
    await call('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });

    const created = await call(
      ...tool('create_page', { projectKey: 'WEB', title: 'MCP provenance page', markdown: 'agent text' }),
    );
    expect((created.body.result as { isError?: boolean }).isError).toBeUndefined();
    const page = JSON.parse((created.body.result as { content: { text: string }[] }).content[0]!.text) as {
      id: string;
    };

    const tokenResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/tokens',
      headers: { cookie: admin.cookie },
      payload: { name: 'page-agent', scope: 'write', agent: true, expiresInDays: null },
    });
    const token = tokenResponse.json().token as string;
    const restPage = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/WEB/pages',
      headers: { authorization: `Bearer ${token}` },
      payload: { title: 'REST agent page' },
    });
    expect(restPage.statusCode).toBe(200);
    const restPageId = restPage.json().id as string;
    const details = await app.inject({
      method: 'GET',
      url: `/api/v1/pages/${restPageId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const saved = await app.inject({
      method: 'PUT',
      url: `/api/v1/pages/${restPageId}/document`,
      headers: { authorization: `Bearer ${token}` },
      payload: { markdown: 'REST agent text', version: details.json().document.version },
    });
    expect(saved.statusCode).toBe(200);

    const { pageVersions } = await import('../src/db/schema.ts');
    const { desc, inArray } = await import('drizzle-orm');
    const rows = await app.db
      .select({ pageId: pageVersions.pageId, via: pageVersions.via })
      .from(pageVersions)
      .where(inArray(pageVersions.pageId, [page.id, restPageId]))
      .orderBy(desc(pageVersions.createdAt));
    expect(rows.filter((row) => row.pageId === page.id).map((row) => row.via)).toContain('mcp:test');
    expect(rows.filter((row) => row.pageId === restPageId).map((row) => row.via)).toEqual(['agent']);
    const versions = await app.inject({
      method: 'GET',
      url: `/api/v1/pages/${page.id}/versions`,
      headers: { cookie: admin.cookie },
    });
    expect(versions.statusCode).toBe(200);
    expect(versions.json().versions[0].via).toBe('mcp:test');
  });
});
