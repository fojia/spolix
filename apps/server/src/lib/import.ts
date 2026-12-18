import { and, asc, eq, ilike, max } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { issueTypes, issues, labels, sprints, statuses, type ProjectRow } from '../db/schema.ts';
import { EMPTY_DOC } from './documents.ts';
import { AppError } from './errors.ts';
import { createIssue, findIssue, updateIssue } from './issues.ts';
import { projectPeople } from './project-access.ts';

export type ImportResult = {
  created: number;
  skipped: number;
  errors: { row: number; message: string }[];
};

// ---------- Minimal CSV parser (quoted fields, \r\n, escaped "") ----------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

// ---------- Helpers ----------

const norm = (s: string) => s.trim().toLowerCase();

function guessCategory(name: string): 'todo' | 'in_progress' | 'done' {
  if (/done|complete|closed|resolved|finished|ready for release/i.test(name)) return 'done';
  if (/progress|doing|review|test|qa|blocked|in dev/i.test(name)) return 'in_progress';
  return 'todo';
}

const JIRA_PRIORITY: Record<string, string> = {
  highest: 'urgent',
  blocker: 'urgent',
  critical: 'urgent',
  high: 'high',
  medium: 'medium',
  normal: 'medium',
  low: 'low',
  lowest: 'none',
  minor: 'none',
  trivial: 'none',
};

function mapPriority(raw: string | undefined): string {
  if (!raw) return 'none';
  return JIRA_PRIORITY[norm(raw)] ?? 'none';
}

function guessLevel(name: string): 'epic' | 'standard' | 'subtask' {
  if (/sub-?task|subtask/i.test(name)) return 'subtask';
  if (/epic|initiative|theme/i.test(name)) return 'epic';
  return 'standard';
}

function parseDate(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  const v = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{2,4})$/.exec(v);
  if (m) {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const mo = months.indexOf(m[2]!.toLowerCase()) + 1;
    if (mo) {
      const year = m[3]!.length === 2 ? `20${m[3]}` : m[3];
      return `${year}-${String(mo).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    }
  }
  m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})/.exec(v);
  if (m) {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const mo = months.indexOf(m[2]!.toLowerCase()) + 1;
    if (mo) return `${m[3]}-${String(mo).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

async function ensureStatus(tx: Tx, projectId: string, name: string, position: number) {
  const [existing] = await tx
    .select()
    .from(statuses)
    .where(and(eq(statuses.projectId, projectId), ilike(statuses.name, name)))
    .limit(1);
  if (existing) return existing;
  const [row] = await tx
    .insert(statuses)
    .values({
      projectId,
      name,
      color: '#64748b',
      category: guessCategory(name),
      position,
    })
    .returning();
  return row!;
}

async function ensureType(tx: Tx, project: ProjectRow, name: string) {
  const [existing] = await tx
    .select()
    .from(issueTypes)
    .where(and(eq(issueTypes.projectId, project.id), ilike(issueTypes.name, name)))
    .limit(1);
  if (existing) return existing;
  const [{ value }] = (await tx
    .select({ value: max(issueTypes.position) })
    .from(issueTypes)
    .where(eq(issueTypes.projectId, project.id))) as [{ value: number | null }];
  let level = guessLevel(name);
  if (level === 'epic' && !project.features.epics) level = 'standard';
  const [row] = await tx
    .insert(issueTypes)
    .values({
      projectId: project.id,
      name,
      icon: 'circle',
      color: '#64748b',
      level,
      position: (value ?? -1) + 1,
    })
    .returning();
  return row!;
}

async function ensureLabel(tx: Tx, projectId: string, name: string) {
  const [existing] = await tx
    .select()
    .from(labels)
    .where(and(eq(labels.projectId, projectId), ilike(labels.name, name)))
    .limit(1);
  if (existing) return existing;
  const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  const [row] = await tx
    .insert(labels)
    .values({ projectId, name, color: `hsl(${hue} 70% 50%)` })
    .returning();
  return row!;
}

async function findPersonId(people: { id: string; name: string; email: string }[], raw: string | undefined) {
  if (!raw?.trim()) return null;
  const v = norm(raw);
  return (
    people.find((p) => norm(p.email) === v || norm(p.name) === v)?.id ??
    people.find((p) => norm(p.name).includes(v) || v.includes(norm(p.name)))?.id ??
    null
  );
}

function textDoc(text: string) {
  const paragraphs = text
    .split(/\n{2,}|\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!paragraphs.length) return EMPTY_DOC;
  return {
    type: 'doc' as const,
    content: paragraphs.map((line) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line.slice(0, 2000) }],
    })),
  };
}

// ---------- Jira CSV ----------

const JIRA_HEADERS = {
  title: ['summary'],
  type: ['issue type', 'issuetype', 'type'],
  status: ['status'],
  priority: ['priority'],
  assignee: ['assignee'],
  labels: ['labels', 'label'],
  sprint: ['sprint'],
  estimate: ['story points', 'story points estimate', 'estimate'],
  dueDate: ['due date', 'duedate', 'due'],
  description: ['description'],
  parent: ['parent', 'parent key', 'parent issue key'],
  epic: ['epic link', 'epic', 'epic key'],
} as const;

function columnIndex(headers: string[], aliases: readonly string[]): number {
  const lower = headers.map((h) => norm(h));
  for (const alias of aliases) {
    const exact = lower.indexOf(norm(alias));
    if (exact !== -1) return exact;
  }
  for (const alias of aliases) {
    const partial = lower.findIndex((h) => h.includes(norm(alias)));
    if (partial !== -1) return partial;
  }
  return -1;
}

export async function importJiraCsv(
  app: { db: Db },
  project: ProjectRow,
  actorId: string,
  csvText: string,
): Promise<ImportResult> {
  const table = parseCsv(csvText);
  if (table.length < 2) throw new AppError('VALIDATION_ERROR', { reason: 'empty csv' });
  const headers = table[0]!;
  const col = (aliases: readonly string[]) => columnIndex(headers, aliases);
  const idx = {
    title: col(JIRA_HEADERS.title),
    type: col(JIRA_HEADERS.type),
    status: col(JIRA_HEADERS.status),
    priority: col(JIRA_HEADERS.priority),
    assignee: col(JIRA_HEADERS.assignee),
    labels: col(JIRA_HEADERS.labels),
    sprint: col(JIRA_HEADERS.sprint),
    estimate: col(JIRA_HEADERS.estimate),
    dueDate: col(JIRA_HEADERS.dueDate),
    description: col(JIRA_HEADERS.description),
    parent: col(JIRA_HEADERS.parent),
    epic: col(JIRA_HEADERS.epic),
  };
  if (idx.title === -1) throw new AppError('VALIDATION_ERROR', { reason: 'missing Summary column' });
  const cell = (row: string[], i: number) => (i === -1 ? undefined : row[i]?.trim());

  const result: ImportResult = { created: 0, skipped: 0, errors: [] };
  const people = await projectPeople(app.db, project);
  const sprintRows = await app.db.select().from(sprints).where(eq(sprints.projectId, project.id));
  const sprintByName = new Map(sprintRows.map((s) => [norm(s.name), s.id]));

  // Pass 1: collect unique config names, then create missing statuses/types/labels in one tx.
  const rows = table.slice(1);
  const typeNames = new Set<string>();
  const statusNames = new Set<string>();
  const labelNames = new Set<string>();
  for (const row of rows) {
    const t = cell(row, idx.type);
    if (t) typeNames.add(t);
    statusNames.add(cell(row, idx.status) || 'To Do');
    for (const name of (cell(row, idx.labels) ?? '').split(/[\s,;]+/).filter(Boolean)) labelNames.add(name);
  }
  const typeByName = new Map<string, { id: string }>();
  const statusByName = new Map<string, { id: string }>();
  const labelByName = new Map<string, { id: string }>();
  await app.db.transaction(async (tx) => {
    const [{ value: sp }] = (await tx
      .select({ value: max(statuses.position) })
      .from(statuses)
      .where(eq(statuses.projectId, project.id))) as [{ value: number | null }];
    let pos = (sp ?? -1) + 1;
    for (const name of statusNames) {
      statusByName.set(norm(name), await ensureStatus(tx, project.id, name, pos++));
    }
    for (const name of typeNames) typeByName.set(norm(name), await ensureType(tx, project, name));
    for (const name of labelNames) labelByName.set(norm(name), await ensureLabel(tx, project.id, name));
  });
  const pending: { row: number; input: Parameters<typeof createIssue>[3]; parentKey?: string }[] = [];

  for (let r = 1; r < table.length; r++) {
    const row = table[r]!;
    const title = cell(row, idx.title);
    if (!title) {
      result.skipped++;
      continue;
    }
    try {
      const type =
        typeByName.get(norm(cell(row, idx.type) ?? '')) ??
        (await app.db.transaction((tx) => ensureType(tx, project, cell(row, idx.type) || 'Task')));
      if (type && !typeByName.has(norm(cell(row, idx.type) ?? '')))
        typeByName.set(norm(cell(row, idx.type) ?? ''), type);
      const status = statusByName.get(norm(cell(row, idx.status) || 'To Do')) ?? statusByName.get('to do')!;
      const labelIds: string[] = [];
      for (const name of (cell(row, idx.labels) ?? '').split(/[\s,;]+/).filter(Boolean)) {
        const label = labelByName.get(norm(name));
        if (label) labelIds.push(label.id);
      }
      const sprintRaw = cell(row, idx.sprint);
      const sprintName = sprintRaw?.match(/^(.*?)\s*\(\d+\)\s*$/)?.[1] ?? sprintRaw;
      const sprintId = sprintName ? (sprintByName.get(norm(sprintName)) ?? null) : null;
      const estimateRaw = cell(row, idx.estimate);
      const estimateNumber = estimateRaw ? Number(estimateRaw) : Number.NaN;
      const estimate =
        project.features.estimates &&
        Number.isFinite(estimateNumber) &&
        estimateNumber >= 0 &&
        estimateNumber <= 1000
          ? Math.ceil(estimateNumber)
          : null;
      pending.push({
        row: r,
        input: {
          title: title.slice(0, 500),
          typeId: type.id,
          statusId: status.id,
          priority: mapPriority(cell(row, idx.priority)) as never,
          assigneeId: await findPersonId(people, cell(row, idx.assignee)),
          sprintId: project.features.sprints ? sprintId : null,
          estimate,
          dueDate: parseDate(cell(row, idx.dueDate)),
          labelIds,
          content: textDoc(cell(row, idx.description) ?? ''),
        },
        parentKey: cell(row, idx.parent) ?? cell(row, idx.epic),
      });
    } catch (e) {
      result.errors.push({ row: r, message: e instanceof Error ? e.message : 'error' });
    }
  }

  // Pass 2: create issues, then wire parents by key.
  const createdByKey = new Map<string, string>();
  const parentLinks: { issueId: string; parentKey: string }[] = [];
  for (const item of pending) {
    try {
      const { issue } = await app.db.transaction((tx) => createIssue(tx, project, actorId, item.input));
      createdByKey.set(`${project.key}-${issue.number}`, issue.id);
      result.created++;
      if (item.parentKey) parentLinks.push({ issueId: issue.id, parentKey: item.parentKey });
    } catch (e) {
      result.errors.push({ row: item.row, message: e instanceof Error ? e.message : 'error' });
    }
  }
  for (const link of parentLinks) {
    const parentId = createdByKey.get(link.parentKey) ?? null;
    if (!parentId) continue;
    try {
      await app.db.transaction(async (tx) => {
        const [issue] = await tx.select().from(issues).where(eq(issues.id, link.issueId));
        const record = await findIssue(tx, project.id, issue!.number);
        await updateIssue(tx, project, actorId, record, { parentId });
      });
    } catch {
      /* parent linking is best-effort */
    }
  }
  return result;
}

// ---------- Trello JSON ----------

type TrelloBoard = {
  lists?: { id: string; name: string; closed?: boolean }[];
  cards?: {
    id: string;
    name: string;
    desc?: string;
    idList: string;
    idLabels?: string[];
    idMembers?: string[];
    due?: string | null;
    closed?: boolean;
    idChecklists?: string[];
  }[];
  labels?: { id: string; name: string; color?: string }[];
  members?: { id: string; fullName?: string; username?: string }[];
  checklists?: { id: string; idCard: string; name: string; checkItems?: { name: string; state: string }[] }[];
};

export async function importTrello(
  app: { db: Db },
  project: ProjectRow,
  actorId: string,
  board: TrelloBoard,
): Promise<ImportResult> {
  const result: ImportResult = { created: 0, skipped: 0, errors: [] };
  const people = await projectPeople(app.db, project);
  const lists = (board.lists ?? []).filter((l) => !l.closed);
  const personByTrello = new Map<string, string>();
  for (const m of board.members ?? []) {
    const person = people.find(
      (p) => norm(p.name) === norm(m.fullName ?? '') || norm(p.email).startsWith(norm(m.username ?? '')),
    );
    if (person) personByTrello.set(m.id, person.id);
  }
  const [defaultType] = await app.db
    .select()
    .from(issueTypes)
    .where(and(eq(issueTypes.projectId, project.id), eq(issueTypes.level, 'standard')))
    .orderBy(asc(issueTypes.position))
    .limit(1);
  if (!defaultType) throw new AppError('VALIDATION_ERROR', { reason: 'no issue types' });

  // Ensure a status per list (order preserved).
  const statusByList = new Map<string, string>();
  await app.db.transaction(async (tx) => {
    for (const [i, list] of lists.entries()) {
      const status = await ensureStatus(tx, project.id, list.name, i);
      statusByList.set(list.id, status.id);
    }
  });
  const labelByTrello = new Map<string, string>();
  await app.db.transaction(async (tx) => {
    for (const l of board.labels ?? []) {
      const label = await ensureLabel(tx, project.id, l.name || 'label');
      labelByTrello.set(l.id, label.id);
    }
  });
  const checklistText = new Map<string, string[]>();
  for (const cl of board.checklists ?? []) {
    const items = (cl.checkItems ?? []).map((c) => `- [${c.state === 'complete' ? 'x' : ' '}] ${c.name}`);
    checklistText.set(cl.idCard, [...(checklistText.get(cl.idCard) ?? []), cl.name, ...items]);
  }

  let row = 0;
  for (const card of board.cards ?? []) {
    row++;
    if (card.closed) {
      result.skipped++;
      continue;
    }
    try {
      const statusId = statusByList.get(card.idList);
      if (!statusId) {
        result.skipped++;
        continue;
      }
      const extra = checklistText.get(card.id);
      const desc = [card.desc?.trim(), extra?.length ? `\n\n${extra.join('\n')}` : '']
        .filter(Boolean)
        .join('');
      const labelIds = (card.idLabels ?? [])
        .map((id) => labelByTrello.get(id))
        .filter((id): id is string => Boolean(id));
      const assigneeId = (card.idMembers ?? []).map((id) => personByTrello.get(id)).find(Boolean) ?? null;
      await app.db.transaction((tx) =>
        createIssue(tx, project, actorId, {
          title: (card.name || 'Untitled').slice(0, 500),
          typeId: defaultType.id,
          statusId,
          priority: 'none',
          assigneeId,
          sprintId: null,
          estimate: null,
          dueDate: parseDate(card.due ?? undefined),
          labelIds,
          content: textDoc(desc),
        }),
      );
      result.created++;
    } catch (e) {
      result.errors.push({ row, message: e instanceof Error ? e.message : 'error' });
    }
  }
  return result;
}
