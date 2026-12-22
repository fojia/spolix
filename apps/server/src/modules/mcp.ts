import { toNodeHandler } from '@modelcontextprotocol/node';
import { CLIENT_INFO_META_KEY, createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { parseMarkdown } from '@app/editor-core';
import type { DocumentContent } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AuthContext } from '../lib/auth.ts';

/**
 * MCP endpoint exposing issues and wiki pages to AI agents. Tools are thin wrappers
 * over the REST API (via in-process injection), so permissions, notifications and
 * activity records behave exactly as if the user acted through the API directly.
 * Read-scoped tokens only see read tools.
 */

type Content = { content: { type: 'text'; text: string }[]; isError?: boolean };
const text = (value: string): Content => ({ content: [{ type: 'text', text: value }] });
const failure = (value: string): Content => ({ content: [{ type: 'text', text: value }], isError: true });

const MCP_CLIENT_TTL_MS = 24 * 60 * 60 * 1000;
const MCP_CLIENT_CACHE_MAX = 500;
const mcpClientNames = new Map<string, { name: string; expiresAt: number }>();

const recordOf = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function cleanMcpClientName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = Array.from(value, (char) => {
    const code = char.codePointAt(0)!;
    return code < 32 || code === 127 ? ' ' : char;
  })
    .join('')
    .trim()
    .replace(/\s+/g, ' ');
  return cleaned ? cleaned.slice(0, 60) : null;
}

function mcpClientNameFromBody(body: unknown): string | null {
  for (const message of Array.isArray(body) ? body : [body]) {
    const rpc = recordOf(message);
    const params = recordOf(rpc?.params);
    if (!params) continue;
    if (rpc?.method === 'initialize') {
      const name = cleanMcpClientName(recordOf(params.clientInfo)?.name);
      if (name) return name;
    }
    const meta = recordOf(params._meta);
    const name = cleanMcpClientName(recordOf(meta?.[CLIENT_INFO_META_KEY])?.name);
    if (name) return name;
  }
  return null;
}

function rememberMcpClientName(key: string, name: string) {
  const now = Date.now();
  for (const [candidate, entry] of mcpClientNames)
    if (entry.expiresAt <= now) mcpClientNames.delete(candidate);
  if (!mcpClientNames.has(key) && mcpClientNames.size >= MCP_CLIENT_CACHE_MAX) {
    const oldest = mcpClientNames.keys().next().value;
    if (oldest) mcpClientNames.delete(oldest);
  }
  mcpClientNames.set(key, { name, expiresAt: now + MCP_CLIENT_TTL_MS });
}

function cachedMcpClientName(key: string): string | null {
  const entry = mcpClientNames.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    mcpClientNames.delete(key);
    return null;
  }
  return entry.name;
}

/**
 * Page exports render the title as a leading H1, so agents round-tripping a page naturally
 * send the title back as the first heading — duplicating it on every write. Strip a leading
 * H1 when it matches the page title exactly.
 */
const stripTitleHeading = (markdown: string, title: string): string => {
  const match = markdown.match(/^#\s+([^\n]*?)\s*\n/);
  if (match && match[1]?.trim() === title.trim()) {
    return markdown.slice(match[0].length).replace(/^\n+/, '');
  }
  return markdown;
};

export const mcpRoutes: FastifyPluginAsyncZod = async (app) => {
  const injectAs = async (
    auth: AuthContext,
    headers: Record<string, string>,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    payload?: unknown,
  ) => {
    const response = await app.inject({
      method,
      url: `/api/v1${path}`,
      headers,
      ...(payload !== undefined && { payload: payload as object }),
    });
    const body = response.body;
    if (response.statusCode >= 300) {
      // REST errors carry a machine code (the web UI translates it) and sometimes details;
      // agents need everything spelled out — the meaningful part first, the wire noise last.
      const technical = `${method} ${path} → ${response.statusCode}`;
      let message = `${technical} failed`;
      try {
        const parsed = JSON.parse(body) as {
          error?: { code?: string; message?: string; details?: unknown };
        };
        const code = parsed.error?.code;
        const parts: string[] = [];
        if (code) parts.push(code);
        if (parsed.error?.message) parts.push(parsed.error.message);
        if (parsed.error?.details)
          parts.push(`details: ${JSON.stringify(parsed.error.details).slice(0, 500)}`);
        if (code === 'NOT_FOUND' && !parsed.error?.message) {
          parts.push(
            'Check the key/id spelling; use list_projects or search_issues to discover what exists.',
          );
        }
        if (code === 'VERSION_CONFLICT') {
          parts.push('The document changed since you read it: re-read the current version and retry.');
        }
        if (parts.length) message = `${parts.join(' — ')} (${technical})`;
      } catch {
        if (body) message = `${technical} failed: ${body.slice(0, 300)}`;
      }
      throw new Error(message);
    }
    return body;
  };

  const json = async <T = unknown>(
    auth: AuthContext,
    headers: Record<string, string>,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    payload?: unknown,
  ): Promise<T> => {
    const body = await injectAs(auth, headers, method, path, payload);
    return (body ? JSON.parse(body) : undefined) as T;
  };

  const projectDetails = (auth: AuthContext, headers: Record<string, string>, key: string) =>
    json<ProjectDetails>(auth, headers, 'GET', `/projects/${encodeURIComponent(key)}`);

  type ProjectDetails = {
    statuses: { id: string; name: string; category: string }[];
    issueTypes: { id: string; name: string; level: string }[];
    labels: { id: string; name: string; color: string }[];
    people: { id: string; name: string; email: string; isActive: boolean }[];
    sprints: { id: string; name: string; state: string; goal: string | null }[];
  };

  const resolvePerson = async (details: ProjectDetails, emailOrName: string) => {
    const q = emailOrName.toLowerCase();
    const person = details.people.find((p) => p.email.toLowerCase() === q || p.name.toLowerCase() === q);
    if (!person) {
      const names = details.people
        .filter((p) => p.isActive)
        .map((p) => p.email)
        .join(', ');
      throw new Error(`No person "${emailOrName}" in this project. Active members: ${names}`);
    }
    return person.id;
  };

  const resolveStatusId = (details: ProjectDetails, name: string, project: string) => {
    const q = name.toLowerCase();
    const statusId = details.statuses.find((s) => s.name.toLowerCase() === q)?.id;
    if (!statusId) {
      const names = details.statuses.map((s) => s.name).join(', ');
      throw new Error(`No status "${name}" in project ${project}. Available: ${names}`);
    }
    return statusId;
  };

  const resolveTypeId = (details: ProjectDetails, nameOrLevel: string, project: string) => {
    const q = nameOrLevel.toLowerCase();
    const typeId = details.issueTypes.find((t) => t.name.toLowerCase() === q || t.level === q)?.id;
    if (!typeId) {
      const names = details.issueTypes.map((t) => `${t.name} (${t.level})`).join(', ');
      throw new Error(`No issue type "${nameOrLevel}" in project ${project}. Available: ${names}`);
    }
    return typeId;
  };

  /** Sprints by id or exact name (case-insensitive), preferring not-yet-closed ones on name collisions. */
  const resolveSprint = (details: ProjectDetails, nameOrId: string) => {
    const byId = details.sprints.find((s) => s.id === nameOrId);
    if (byId) return byId;
    const q = nameOrId.toLowerCase();
    const matches = details.sprints.filter((s) => s.name.toLowerCase() === q);
    const sprint = matches.find((s) => s.state !== 'closed') ?? matches[0];
    if (!sprint) {
      const names = details.sprints.map((s) => `${s.name} (${s.state})`).join(', ') || 'none yet';
      throw new Error(`No sprint "${nameOrId}" in this project. Available: ${names}`);
    }
    return sprint;
  };

  const resolveLabelIds = (details: ProjectDetails, names: string[]) => {
    return names.map((name) => {
      const q = name.toLowerCase();
      const label = details.labels.find((l) => l.name.toLowerCase() === q);
      if (!label) {
        const available =
          details.labels.map((l) => l.name).join(', ') || 'none — create labels in project settings first';
        throw new Error(`No label "${name}" in this project. Available: ${available}`);
      }
      return label.id;
    });
  };

  type IssueLike = {
    key?: string;
    title?: string;
    statusId?: string | null;
    typeId?: string | null;
    assigneeId?: string | null;
    sprintId?: string | null;
    projectKey?: string;
    [k: string]: unknown;
  };

  /**
   * Raw REST payloads expose status/type/assignee as opaque uuids an agent cannot read.
   * Replace them with display names, keeping the ids under `<field>Id` for reference.
   */
  const humanizeIssue = (issue: IssueLike, details: ProjectDetails): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...issue };
    const status = details.statuses.find((s) => s.id === issue.statusId);
    if (status) out.status = status.name;
    const type = details.issueTypes.find((t) => t.id === issue.typeId);
    if (type) out.type = type.name;
    if (issue.assigneeId) {
      const person = details.people.find((p) => p.id === issue.assigneeId);
      if (person) out.assignee = person.email;
    }
    if (issue.reporterId) {
      const reporter = details.people.find((p) => p.id === issue.reporterId);
      if (reporter) out.reporter = reporter.email;
    }
    if (issue.sprintId) {
      const sprint = details.sprints.find((s) => s.id === issue.sprintId);
      if (sprint) out.sprint = sprint.name;
    }
    if (Array.isArray(issue.labelIds) && issue.labelIds.length) {
      const names = issue.labelIds
        .map((labelId) => details.labels.find((l) => l.id === labelId)?.name)
        .filter(Boolean);
      if (names.length) out.labels = names;
    }
    // Internals the agent never acts on: ids it already has readable forms of, and ordering noise.
    for (const noise of [
      'id',
      'projectId',
      'number',
      'rank',
      'parentId',
      'typeId',
      'statusId',
      'assigneeId',
      'reporterId',
      'sprintId',
      'labelIds',
    ]) {
      delete out[noise];
    }
    return out;
  };

  const humanizeIssues = async (
    auth: AuthContext,
    headers: Record<string, string>,
    issues: IssueLike[],
  ): Promise<Record<string, unknown>[]> => {
    const byProject = new Map<string, ProjectDetails>();
    for (const issue of issues) {
      const key = (issue.projectKey ?? (issue.key as string | undefined)?.split('-')[0]) as
        string | undefined;
      if (key && !byProject.has(key)) {
        try {
          byProject.set(key, await projectDetails(auth, headers, key));
        } catch {
          // leave rows of inaccessible projects raw rather than failing the whole list
        }
      }
    }
    return issues.map((issue) => {
      const key = (issue.projectKey ?? (issue.key as string | undefined)?.split('-')[0]) as
        string | undefined;
      const details = key ? byProject.get(key) : undefined;
      return details ? humanizeIssue(issue, details) : issue;
    });
  };

  const serverFactory = (auth: AuthContext, headers: Record<string, string>) => () => {
    const server = new McpServer({ name: 'spolix', version: app.config.APP_VERSION });
    const readOnly = auth.via === 'token' && auth.tokenScope === 'read';
    const projectKey = z.string().describe('Project key, e.g. NIM');

    server.registerTool(
      'list_projects',
      {
        description:
          "Projects the user can access, with keys, names and the user's role. Start here to discover project keys.",
        inputSchema: z.strictObject({}),
      },
      async () => {
        try {
          const result = await json(auth, headers, 'GET', '/projects');
          return text(JSON.stringify(result, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'search_issues',
      {
        description: 'Full-text search over issues (and pages) the user can access',
        inputSchema: z.strictObject({
          query: z.string().describe('Search text; matches titles, keys and description words by prefix'),
        }),
      },
      async ({ query }) => {
        try {
          const result = await json<{ issues: IssueLike[]; pages: unknown[]; projects: unknown[] }>(
            auth,
            headers,
            'GET',
            `/search?q=${encodeURIComponent(query)}`,
          );
          const issues = await humanizeIssues(auth, headers, result.issues ?? []);
          return text(JSON.stringify({ ...result, issues }, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'get_issue',
      {
        description:
          'Full issue snapshot as Markdown: properties, description, subtasks, links and comments. Read this before working on an issue.',
        inputSchema: z.strictObject({ key: z.string().describe('Issue key, e.g. NIM-42') }),
      },
      async ({ key }) => {
        try {
          return text(await injectAs(auth, headers, 'GET', `/issues/${encodeURIComponent(key)}/markdown`));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'my_issues',
      {
        description: 'Issues assigned to or reported by the current user across projects',
        inputSchema: z.strictObject({
          scope: z.enum(['assigned', 'reported', 'watching']).default('assigned'),
        }),
      },
      async ({ scope }) => {
        try {
          const result = await json<{ issues: IssueLike[] }>(
            auth,
            headers,
            'GET',
            `/me/issues?scope=${scope}`,
          );
          const issues = await humanizeIssues(auth, headers, result.issues);
          return text(JSON.stringify({ issues }, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'list_sprints',
      {
        description: 'Sprints of a project with their state',
        inputSchema: z.strictObject({ projectKey }),
      },
      async ({ projectKey: key }) => {
        try {
          const details = await projectDetails(auth, headers, key);
          return text(JSON.stringify(details.sprints, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'get_page',
      {
        description: 'Wiki page as Markdown (title as H1 followed by the content)',
        inputSchema: z.strictObject({ pageId: z.string().uuid() }),
      },
      async ({ pageId }) => {
        try {
          return text(await injectAs(auth, headers, 'GET', `/pages/${pageId}/markdown`));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'list_issues',
      {
        description:
          "List issues of a project with optional filters — the way to browse a backlog, a sprint or someone's work when you are not searching for specific text. Returns board order by default.",
        inputSchema: z.strictObject({
          projectKey,
          status: z
            .union([z.string(), z.array(z.string()).max(10)])
            .optional()
            .describe('Status name or list of names, e.g. "In Progress" or ["To Do", "In Progress"]'),
          type: z.string().optional().describe('Issue type name or level (epic/standard/subtask)'),
          assignee: z
            .string()
            .optional()
            .describe('Assignee email or exact display name; "unassigned" for issues without one'),
          sprint: z
            .string()
            .optional()
            .describe(
              'Sprint name or id; "@active" for the active sprint, "backlog" for issues not in any sprint',
            ),
          label: z.string().optional().describe('Label name'),
          parentKey: z.string().optional().describe('Only direct children of this issue key'),
          text: z.string().optional().describe('Word(s) contained in the title or description'),
          sort: z
            .enum(['rank', 'createdAt', 'updatedAt', 'priority', 'dueDate', 'title'])
            .optional()
            .describe('Sort field; default rank (board order)'),
          sortDir: z.enum(['asc', 'desc']).optional().describe('Default asc, except updatedAt default desc'),
        }),
      },
      async (input) => {
        try {
          const details = await projectDetails(auth, headers, input.projectKey);
          const conditions: { field: string; op: string; value?: unknown }[] = [];
          if (input.status) {
            const names = Array.isArray(input.status) ? input.status : [input.status];
            const ids = names.map((name) => resolveStatusId(details, name, input.projectKey));
            conditions.push({ field: 'status', op: 'in', value: ids });
          }
          if (input.type) {
            conditions.push({
              field: 'type',
              op: 'eq',
              value: resolveTypeId(details, input.type, input.projectKey),
            });
          }
          if (input.assignee) {
            if (input.assignee.toLowerCase() === 'unassigned') {
              conditions.push({ field: 'assignee', op: 'isEmpty' });
            } else {
              conditions.push({
                field: 'assignee',
                op: 'eq',
                value: await resolvePerson(details, input.assignee),
              });
            }
          }
          if (input.sprint) {
            if (input.sprint.toLowerCase() === 'backlog') {
              conditions.push({ field: 'sprint', op: 'isEmpty' });
            } else if (input.sprint === '@active') {
              conditions.push({ field: 'sprint', op: 'eq', value: '@active' });
            } else {
              conditions.push({ field: 'sprint', op: 'eq', value: resolveSprint(details, input.sprint).id });
            }
          }
          if (input.label) {
            const [labelId] = resolveLabelIds(details, [input.label]);
            conditions.push({ field: 'label', op: 'eq', value: labelId });
          }
          if (input.parentKey) {
            const parent = await json<{ issue: { id: string } }>(
              auth,
              headers,
              'GET',
              `/issues/${encodeURIComponent(input.parentKey)}`,
            );
            conditions.push({ field: 'parent', op: 'eq', value: parent.issue.id });
          }
          if (input.text) {
            conditions.push({ field: 'text', op: 'contains', value: input.text });
          }
          const sortField = input.sort ?? 'rank';
          const sortDir = input.sortDir ?? (input.sort === 'updatedAt' ? 'desc' : 'asc');
          const result = await json<{ issues: IssueLike[]; truncated: boolean }>(
            auth,
            headers,
            'POST',
            `/projects/${encodeURIComponent(input.projectKey)}/views/run`,
            {
              query: {
                ...(conditions.length && {
                  filter: conditions.length === 1 ? conditions[0] : { and: conditions },
                }),
                sort: [{ field: sortField, dir: sortDir }],
              },
            },
          );
          const issues = await humanizeIssues(auth, headers, result.issues ?? []);
          const payload: Record<string, unknown> = { issues };
          if (result.truncated) {
            payload.truncated = true;
            payload.note = 'Result is truncated — narrow the filters to see the rest.';
          }
          return text(JSON.stringify(payload, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'list_pages',
      {
        description: 'Wiki pages of a project as a flat list with parent ids — the wiki tree for discovery.',
        inputSchema: z.strictObject({ projectKey }),
      },
      async ({ projectKey: key }) => {
        try {
          const result = await json<{
            pages: {
              id: string;
              title: string;
              parentId: string | null;
              icon: string | null;
              position: number;
              updatedAt: string;
            }[];
          }>(auth, headers, 'GET', `/projects/${encodeURIComponent(key)}/pages`);
          const pages = (result.pages ?? [])
            .sort((a, b) => a.position - b.position)
            .map(({ id, title, parentId, icon, updatedAt }) => ({ id, title, parentId, icon, updatedAt }));
          return text(JSON.stringify({ pages }, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'get_project',
      {
        description:
          'Project context an agent needs upfront: valid statuses, issue types, labels, members and sprints. Read this before creating or updating many issues in a project.',
        inputSchema: z.strictObject({ projectKey }),
      },
      async ({ projectKey: key }) => {
        try {
          const details = await projectDetails(auth, headers, key);
          const project = (
            details as unknown as { project?: { key: string; name: string; features?: unknown } }
          ).project;
          return text(
            JSON.stringify(
              {
                key,
                name: project?.name,
                features: project?.features,
                statuses: details.statuses.map((s) => ({ name: s.name, category: s.category })),
                issueTypes: details.issueTypes.map((t) => ({ name: t.name, level: t.level })),
                labels: details.labels.map((l) => ({ name: l.name, color: l.color })),
                members: details.people
                  .filter((p) => p.isActive)
                  .map((p) => ({ name: p.name, email: p.email })),
                sprints: details.sprints.map((s) => ({
                  id: s.id,
                  name: s.name,
                  state: s.state,
                  goal: s.goal,
                })),
              },
              null,
              2,
            ),
          );
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    if (readOnly) return server;

    server.registerTool(
      'create_issue',
      {
        description:
          'Create an issue. Returns the created issue JSON including its key. In Markdown text, reference other issues as plain keys (e.g. WEB-1) — they become backlinks automatically; wiki-link brackets are not supported.',
        inputSchema: z.strictObject({
          projectKey,
          title: z.string(),
          type: z
            .string()
            .optional()
            .describe('Issue type name or level (epic/standard/subtask); default standard'),
          priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
          assignee: z.string().optional().describe('Assignee email or exact display name'),
          estimate: z.number().int().optional(),
          dueDate: z.string().optional().describe('YYYY-MM-DD'),
          sprintId: z.string().optional().describe('Sprint id or exact sprint name'),
          parentKey: z.string().optional().describe('Parent issue key for subtasks/stories'),
          labels: z.array(z.string()).max(20).optional().describe('Label names — the full set to apply'),
          descriptionMarkdown: z.string().optional().describe('Issue description in Markdown'),
        }),
      },
      async (input) => {
        try {
          const details = await projectDetails(auth, headers, input.projectKey);
          const typeId = input.type ? resolveTypeId(details, input.type, input.projectKey) : undefined;
          let parentId: string | undefined;
          if (input.parentKey) {
            const parent = await json<{ issue: { id: string } }>(
              auth,
              headers,
              'GET',
              `/issues/${encodeURIComponent(input.parentKey)}`,
            );
            parentId = parent.issue.id;
          }
          const created = await json(
            auth,
            headers,
            'POST',
            `/projects/${encodeURIComponent(input.projectKey)}/issues`,
            {
              title: input.title,
              ...(typeId && { typeId }),
              ...(input.priority && { priority: input.priority }),
              ...(input.assignee && { assigneeId: await resolvePerson(details, input.assignee) }),
              ...(input.estimate != null && { estimate: input.estimate }),
              ...(input.dueDate && { dueDate: input.dueDate }),
              ...(input.sprintId && { sprintId: resolveSprint(details, input.sprintId).id }),
              ...(parentId && { parentId }),
              ...(input.labels && { labelIds: resolveLabelIds(details, input.labels) }),
              ...(input.descriptionMarkdown && {
                content: parseMarkdown(input.descriptionMarkdown) as DocumentContent,
              }),
            },
          );
          return text(JSON.stringify(humanizeIssue(created as IssueLike, details), null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'update_issue',
      {
        description: 'Update issue fields. Status and type are given by name; assignee by email or name.',
        inputSchema: z.strictObject({
          key: z.string(),
          title: z.string().optional(),
          status: z.string().optional().describe('Status name, e.g. "In Progress" or "Done"'),
          priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
          assignee: z
            .string()
            .nullable()
            .optional()
            .describe('Assignee email or exact display name; null to unassign'),
          estimate: z.number().int().nullable().optional(),
          dueDate: z.string().nullable().optional().describe('YYYY-MM-DD or null to clear'),
          sprintId: z.string().nullable().optional().describe('Sprint id or exact name; null to clear'),
          labels: z
            .array(z.string())
            .max(20)
            .optional()
            .describe('Label names — replaces the full set; pass [] to clear all labels'),
        }),
      },
      async (input) => {
        try {
          const { key, ...fields } = input;
          void key;
          if (!Object.values(fields).some((value) => value !== undefined)) {
            return failure('Nothing to update: pass at least one field besides the key.');
          }
          const project = input.key.split('-')[0]!;
          const details = await projectDetails(auth, headers, project);
          const statusId = input.status ? resolveStatusId(details, input.status, project) : undefined;
          const updated = await json(auth, headers, 'PATCH', `/issues/${encodeURIComponent(input.key)}`, {
            ...(input.title && { title: input.title }),
            ...(statusId && { statusId }),
            ...(input.priority && { priority: input.priority }),
            ...(input.assignee !== undefined && {
              assigneeId: input.assignee === null ? null : await resolvePerson(details, input.assignee),
            }),
            ...(input.estimate !== undefined && { estimate: input.estimate }),
            ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
            ...(input.sprintId !== undefined && {
              sprintId: input.sprintId === null ? null : resolveSprint(details, input.sprintId).id,
            }),
            ...(input.labels !== undefined && { labelIds: resolveLabelIds(details, input.labels) }),
          });
          return text(JSON.stringify(humanizeIssue(updated as IssueLike, details), null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'set_issue_description',
      {
        description: 'Replace the issue description with new Markdown content',
        inputSchema: z.strictObject({ key: z.string(), markdown: z.string() }),
      },
      async ({ key, markdown }) => {
        try {
          const details = await json<{ document: { version: number } }>(
            auth,
            headers,
            'GET',
            `/issues/${encodeURIComponent(key)}`,
          );
          const version = details.document.version;
          await json(auth, headers, 'PUT', `/issues/${encodeURIComponent(key)}/document`, {
            markdown,
            version,
          });
          return text(`Description of ${key} updated.`);
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'add_comment',
      {
        description:
          'Add a comment to an issue. Use it to report progress, results and links to pull requests. Reference issues as plain keys (WEB-1) and people as @name.',
        inputSchema: z.strictObject({
          key: z.string(),
          markdown: z.string().describe('Comment body in Markdown'),
          internal: z.boolean().optional().describe('Internal comments are hidden from guests'),
        }),
      },
      async ({ key, markdown, internal }) => {
        try {
          await json(auth, headers, 'POST', `/issues/${encodeURIComponent(key)}/comments`, {
            body: parseMarkdown(markdown) as DocumentContent,
            ...(internal !== undefined && { internal }),
          });
          return text(`Comment added to ${key}${internal ? ' (internal, hidden from guests)' : ''}.`);
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'create_page',
      {
        description:
          'Create a wiki page with optional Markdown content. Do not repeat the title as a top-level heading in the markdown — the page title is stored separately and rendered automatically.',
        inputSchema: z.strictObject({
          projectKey,
          title: z.string(),
          parentId: z.string().uuid().optional().describe('Parent page id for nesting'),
          markdown: z.string().optional(),
        }),
      },
      async ({ projectKey: key, title, parentId, markdown }) => {
        try {
          const page = await json<{ id: string }>(
            auth,
            headers,
            'POST',
            `/projects/${encodeURIComponent(key)}/pages`,
            {
              title,
              ...(parentId && { parentId }),
            },
          );
          if (markdown) {
            const details = await json<{ document: { version: number } }>(
              auth,
              headers,
              'GET',
              `/pages/${page.id}`,
            );
            const version = details.document.version;
            await json(auth, headers, 'PUT', `/pages/${page.id}/document`, {
              markdown: stripTitleHeading(markdown, title),
              version,
            });
          }
          return text(JSON.stringify(page, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'update_page',
      {
        description:
          'Replace wiki page content with new Markdown, optionally renaming it. Do not repeat the page title as a top-level heading in the markdown — it is stored separately and rendered automatically.',
        inputSchema: z.strictObject({
          pageId: z.string().uuid(),
          markdown: z.string(),
          title: z.string().optional(),
        }),
      },
      async ({ pageId, markdown, title }) => {
        try {
          if (title) await json(auth, headers, 'PATCH', `/pages/${pageId}`, { title });
          const details = await json<{ page: { title: string }; document: { version: number } }>(
            auth,
            headers,
            'GET',
            `/pages/${pageId}`,
          );
          const version = details.document.version;
          await json(auth, headers, 'PUT', `/pages/${pageId}/document`, {
            markdown: stripTitleHeading(markdown, title ?? details.page.title),
            version,
          });
          return text(`Page ${pageId} updated.`);
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    const sprintParam = z.string().describe('Sprint id or exact name');

    server.registerTool(
      'create_sprint',
      {
        description:
          'Create a sprint in a project. The sprint starts in the planned state; use start_sprint to activate it.',
        inputSchema: z.strictObject({
          projectKey,
          name: z.string().optional().describe('Default: auto-numbered "Sprint N"'),
          goal: z.string().optional(),
        }),
      },
      async (input) => {
        try {
          const created = await json(
            auth,
            headers,
            'POST',
            `/projects/${encodeURIComponent(input.projectKey)}/sprints`,
            {
              ...(input.name && { name: input.name }),
              ...(input.goal && { goal: input.goal }),
            },
          );
          return text(JSON.stringify(created, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'start_sprint',
      {
        description:
          'Start a planned sprint. Dates default to today and today + 14 days; only one sprint per project can be active.',
        inputSchema: z.strictObject({
          projectKey,
          sprint: sprintParam,
          startDate: z.string().optional().describe('YYYY-MM-DD, default today'),
          endDate: z.string().optional().describe('YYYY-MM-DD, default start + 14 days'),
        }),
      },
      async (input) => {
        try {
          const details = await projectDetails(auth, headers, input.projectKey);
          const sprint = resolveSprint(details, input.sprint);
          const startDate = input.startDate ?? new Date().toISOString().slice(0, 10);
          const endDate =
            input.endDate ??
            new Date(Date.parse(startDate) + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
          const started = await json(
            auth,
            headers,
            'POST',
            `/projects/${encodeURIComponent(input.projectKey)}/sprints/${sprint.id}/start`,
            { startDate, endDate },
          );
          return text(JSON.stringify(started, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    server.registerTool(
      'complete_sprint',
      {
        description:
          'Complete the sprint: done issues stay, open issues move to the backlog or a chosen planned sprint. Returns the sprint with its completion report.',
        inputSchema: z.strictObject({
          projectKey,
          sprint: sprintParam,
          moveOpenIssuesTo: z
            .string()
            .optional()
            .describe('"backlog" (default) or the name/id of a planned sprint receiving unfinished issues'),
        }),
      },
      async (input) => {
        try {
          const details = await projectDetails(auth, headers, input.projectKey);
          const sprint = resolveSprint(details, input.sprint);
          let moveTo: string = 'backlog';
          if (input.moveOpenIssuesTo && input.moveOpenIssuesTo.toLowerCase() !== 'backlog') {
            moveTo = resolveSprint(details, input.moveOpenIssuesTo).id;
          }
          const completed = await json(
            auth,
            headers,
            'POST',
            `/projects/${encodeURIComponent(input.projectKey)}/sprints/${sprint.id}/complete`,
            { moveOpenIssuesTo: moveTo },
          );
          return text(JSON.stringify(completed, null, 2));
        } catch (error) {
          return failure((error as Error).message);
        }
      },
    );

    return server;
  };

  const handler = createMcpHandler((ctx) => {
    const auth = (
      ctx as { authInfo?: { extra?: { spolixAuth?: AuthContext; spolixHeaders?: Record<string, string> } } }
    ).authInfo?.extra;
    if (!auth?.spolixAuth || !auth.spolixHeaders) throw new Error('UNAUTHORIZED');
    return serverFactory(auth.spolixAuth, auth.spolixHeaders)();
  });
  const node = toNodeHandler(handler);
  app.addHook('onClose', async () => {
    await handler.close();
  });

  // MCP speaks JSON-RPC over POST for everything including reads; scope is enforced per-tool.
  app.all('/mcp', { config: { readScope: true } }, async (request, reply) => {
    if (!request.auth) return reply.status(401).send({ error: { code: 'UNAUTHORIZED' } });
    const forwardHeaders: Record<string, string> = {};
    if (request.headers.authorization) forwardHeaders.authorization = request.headers.authorization;
    const clientKey = `${request.auth.sessionId}\n${request.headers['user-agent'] ?? ''}`;
    const reportedClient = mcpClientNameFromBody(request.body);
    if (reportedClient) rememberMcpClientName(clientKey, reportedClient);
    const mcpClient = reportedClient ?? cachedMcpClientName(clientKey);
    forwardHeaders['x-spolix-mcp'] = mcpClient ? encodeURIComponent(mcpClient) : '1';
    if (request.headers.cookie) forwardHeaders.cookie = request.headers.cookie;
    // The SDK forwards `req.auth` into the handler context as `authInfo`; the `extra`
    // envelope shape is an internal contract of the SDK version pinned in package.json —
    // if a dependency upgrade breaks it, the MCP integration tests fail loudly.
    (request.raw as { auth?: unknown }).auth = {
      extra: { spolixAuth: request.auth, spolixHeaders: forwardHeaders },
    };
    // The transport writes the response (sometimes an open SSE stream) directly to the
    // raw socket; hijack opts out of fastify's own send/timeout lifecycle for this reply.
    reply.hijack();
    return node(request.raw, reply.raw, request.body);
  });
};
