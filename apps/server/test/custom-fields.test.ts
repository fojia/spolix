import { describe, expect, it } from 'vitest';
import { type Client, createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

async function seed(admin: Client) {
  const d = await createProject(admin, 'WEB');
  const select = await admin.ok('POST', '/projects/WEB/fields', {
    name: 'Severity',
    type: 'select',
    options: [{ name: 'Low' }, { name: 'High' }],
  });
  const effort = await admin.ok('POST', '/projects/WEB/fields', { name: 'Effort', type: 'number' });
  const tags = await admin.ok('POST', '/projects/WEB/fields', {
    name: 'Tags',
    type: 'multi_select',
    options: [{ name: 'a' }, { name: 'b' }],
  });
  return { d, select, effort, tags };
}

const titles = (r: { issues: { title: string }[] }) => r.issues.map((i) => i.title).sort();

describe('custom fields', () => {
  it('creates fields, stores values and exposes them in details', async () => {
    const { admin } = await setupTeam(app);
    const { select, effort } = await seed(admin);
    const issue = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Bug',
      customValues: { [select.id]: select.options[1].id, [effort.id]: 5 },
    });
    const details = await admin.ok('GET', `/issues/${issue.key}`);
    expect(details.issue.customValues[select.id]).toBe(select.options[1].id);
    expect(details.issue.customValues[effort.id]).toBe(5);

    // PATCH updates and clears values.
    await admin.ok('PATCH', `/issues/${issue.key}`, {
      customValues: { [effort.id]: null },
    });
    const after = await admin.ok('GET', `/issues/${issue.key}`);
    expect(after.issue.customValues[effort.id]).toBeUndefined();
    expect(after.issue.customValues[select.id]).toBe(select.options[1].id);
  });

  it('rejects invalid values and unknown fields', async () => {
    const { admin } = await setupTeam(app);
    const { select, effort } = await seed(admin);
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'X' });
    for (const customValues of [
      { [select.id]: 'not-an-option' },
      { [effort.id]: 'abc' },
      { '00000000-0000-0000-0000-000000000000': 'x' },
    ]) {
      const res = await admin.call('PATCH', `/issues/${issue.key}`, { customValues });
      expect(res.status, JSON.stringify(customValues)).toBe(400);
    }
  });

  it('filters, sorts and groups views by custom fields', async () => {
    const { admin } = await setupTeam(app);
    const { select, effort, tags } = await seed(admin);
    const opt = (f: { options: { id: string }[] }, i: number) => f.options[i]!.id;
    await admin.ok('POST', '/projects/WEB/issues', {
      title: 'A',
      customValues: { [select.id]: opt(select, 0), [effort.id]: 2, [tags.id]: [opt(tags, 0)] },
    });
    await admin.ok('POST', '/projects/WEB/issues', {
      title: 'B',
      customValues: { [select.id]: opt(select, 1), [effort.id]: 9 },
    });
    await admin.ok('POST', '/projects/WEB/issues', { title: 'C' });
    const run = (query: object) => admin.ok('POST', '/projects/WEB/views/run', { query });

    const eq = await run({ filter: { field: `cf:${select.id}`, op: 'eq', value: opt(select, 1) } });
    expect(titles(eq)).toEqual(['B']);
    const gt = await run({ filter: { field: `cf:${effort.id}`, op: 'gt', value: '5' } });
    expect(titles(gt)).toEqual(['B']);
    const empty = await run({ filter: { field: `cf:${select.id}`, op: 'isEmpty' } });
    expect(titles(empty)).toEqual(['C']);
    const multi = await run({ filter: { field: `cf:${tags.id}`, op: 'eq', value: opt(tags, 0) } });
    expect(titles(multi)).toEqual(['A']);

    const sorted = await run({ sort: [{ field: `cf:${effort.id}`, dir: 'desc' }] });
    expect(sorted.issues.map((i: { title: string }) => i.title)).toEqual(['B', 'A', 'C']);

    const grouped = await run({ groupBy: `cf:${select.id}` });
    const groupValues = grouped.groups
      .map((g: { value: string | null }) => g.value)
      .sort((a: string | null, b: string | null) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
    expect(groupValues).toEqual([opt(select, 0), opt(select, 1), null]);
    const aGroup = grouped.groups.find((g: { value: string | null }) => g.value === opt(select, 0));
    expect(aGroup.issueIds).toHaveLength(1);
    const issueA = grouped.issues.find((i: { title: string }) => i.title === 'A');
    expect(issueA.customValues[select.id]).toBe(opt(select, 0));
  });

  it('validates field definitions and deletes them', async () => {
    const { admin } = await setupTeam(app);
    await seed(admin);
    const bad = await admin.call('POST', '/projects/WEB/fields', {
      name: 'X',
      type: 'select',
      options: [],
    });
    expect(bad.status).toBe(400);
    const details = await admin.ok('GET', '/projects/WEB');
    const sev = details.fields.find((f: { name: string }) => f.name === 'Severity');
    await admin.ok('DELETE', `/projects/WEB/fields/${sev.id}`);
    const after = await admin.ok('GET', '/projects/WEB');
    expect(after.fields.map((f: { name: string }) => f.name)).not.toContain('Severity');
  });
});
