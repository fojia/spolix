import type { Issue, View, ViewResult } from '@app/shared';
import type { ProjectContext } from '../projects/use-project.ts';

// Cells starting with these characters are interpreted as formulas by spreadsheet
// apps (CSV injection). Quoting does not help — a quoted "=..." still evaluates —
// so a leading apostrophe forces text (Excel/Sheets/LibreOffice hide the marker).
const FORMULA_LEADING = /^[=+\-@\t\r]/;

const escape = (value: string): string => {
  const safe = FORMULA_LEADING.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const join = (row: string[]): string => `${row.map(escape).join(',')}\r\n`;

export function csvFilename(projectKey: string, view: View): string {
  const slug =
    view.name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'view';
  return `${projectKey.toLowerCase()}-${slug}.csv`;
}

/** Renders the current view result as RFC 4180 CSV with a UTF-8 BOM. */
export function issuesToCsv(result: ViewResult, project: ProjectContext): string {
  const features = project.project.features;
  const person = (id: string | null) => (id ? (project.personById.get(id)?.name ?? '') : '');
  const columns = [
    'key',
    'title',
    'status',
    'type',
    'priority',
    'assignee',
    'reporter',
    ...(features.sprints ? ['sprint'] : []),
    ...(features.estimates ? ['estimate'] : []),
    'dueDate',
    'labels',
    'createdAt',
    'updatedAt',
  ];
  const fields = project.fields;

  const cell = (issue: Issue, column: string): string => {
    switch (column) {
      case 'key':
        return issue.key;
      case 'title':
        return issue.title;
      case 'status':
        return project.statusById.get(issue.statusId)?.name ?? '';
      case 'type':
        return project.typeById.get(issue.typeId)?.name ?? '';
      case 'priority':
        return issue.priority;
      case 'assignee':
        return person(issue.assigneeId);
      case 'reporter':
        return person(issue.reporterId);
      case 'sprint':
        return issue.sprintId ? (project.sprintById.get(issue.sprintId)?.name ?? '') : '';
      case 'estimate':
        return issue.estimate === null ? '' : String(issue.estimate);
      case 'dueDate':
        return issue.dueDate ?? '';
      case 'labels':
        return issue.labelIds
          .map((id) => project.labelById.get(id)?.name ?? '')
          .filter(Boolean)
          .join('; ');
      case 'createdAt':
        return issue.createdAt;
      case 'updatedAt':
        return issue.updatedAt;
      default:
        return '';
    }
  };

  const customCell = (issue: Issue, field: (typeof fields)[number]): string => {
    const value = issue.customValues?.[field.id];
    if (value === null || value === undefined) return '';
    const optionName = (id: unknown) => field.options?.find((o) => o.id === id)?.name ?? String(id ?? '');
    switch (field.type) {
      case 'select':
        return optionName(value);
      case 'multi_select':
        return Array.isArray(value) ? value.map(optionName).join('; ') : '';
      case 'checkbox':
        return value === true ? 'true' : value === false ? 'false' : '';
      default:
        return String(value);
    }
  };

  let csv = join([...columns, ...fields.map((f) => f.name)]);
  for (const issue of result.issues) {
    csv += join([...columns.map((c) => cell(issue, c)), ...fields.map((f) => customCell(issue, f))]);
  }
  return `\uFEFF${csv}`;
}
