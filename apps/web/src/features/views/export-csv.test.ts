import { describe, expect, it } from 'vitest';
import type { Issue, ViewResult } from '@app/shared';
import { csvFilename, issuesToCsv } from './export-csv.ts';
import type { ProjectContext } from '../projects/use-project.ts';

const project = {
  project: { features: { sprints: false, estimates: false, epics: false } },
  personById: new Map(),
  statusById: new Map(),
  typeById: new Map(),
  sprintById: new Map(),
  labelById: new Map(),
  fields: [],
} as unknown as ProjectContext;

function resultWith(titles: string[]): ViewResult {
  return {
    issues: titles.map(
      (title, i) =>
        ({
          id: `id-${i}`,
          key: `WEB-${i + 1}`,
          title,
          statusId: 's',
          typeId: 't',
          priority: 'none',
          assigneeId: null,
          reporterId: null,
          sprintId: null,
          estimate: null,
          dueDate: null,
          labelIds: [],
          createdAt: '',
          updatedAt: '',
        }) as unknown as Issue,
    ),
    groups: null,
    truncated: false,
  } as ViewResult;
}

/** The raw first data row (line 2) of the export, without the BOM. */
function firstDataRow(csv: string): string {
  return csv.replace(/^\uFEFF/, '').split('\r\n')[1]!;
}

describe('issuesToCsv formula injection protection', () => {
  it('prefixes formula-leading cell values with an apostrophe', () => {
    for (const evil of ['=HYPERLINK(x)', '=cmd|/c calc!A1', '+1+1', '-2+3', '@SUM(A1)', '\t=1+1']) {
      const row = firstDataRow(issuesToCsv(resultWith([evil]), project));
      // key column first, then the title cell: it must start with the apostrophe marker.
      expect(row.startsWith(`WEB-1,'${evil}`), `${JSON.stringify(evil)} → ${JSON.stringify(row)}`).toBe(true);
    }
    // \r triggers quoting on top of the prefix; the marker still comes first inside the quotes.
    const crRow = firstDataRow(issuesToCsv(resultWith(['\r=1+1']), project));
    expect(crRow.startsWith(`WEB-1,"'\r=1+1"`)).toBe(true);
  });

  it('leaves ordinary values untouched', () => {
    const row = firstDataRow(issuesToCsv(resultWith(['Fix the bug']), project));
    expect(row.startsWith('WEB-1,Fix the bug')).toBe(true);
    const formulaInText = firstDataRow(issuesToCsv(resultWith(['A = B in text']), project));
    expect(formulaInText.startsWith('WEB-1,A = B in text')).toBe(true);
  });

  it('still quotes values with commas or quotes after prefixing', () => {
    expect(firstDataRow(issuesToCsv(resultWith(['=1,2']), project))).toContain(`"'=1,2"`);
    expect(firstDataRow(issuesToCsv(resultWith(['=say "hi"']), project))).toContain(`"'=say ""hi"""`);
  });

  it('keeps the BOM and header row', () => {
    const csv = issuesToCsv(resultWith([]), project);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.split('\r\n')[0]).toContain('key,title,status');
  });
});

describe('csvFilename', () => {
  it('slugifies view names', () => {
    expect(csvFilename('WEB', { name: 'Sprint Board 2' } as never)).toBe('web-sprint-board-2.csv');
    expect(csvFilename('WEB', { name: '---' } as never)).toBe('web-view.csv');
  });
});
