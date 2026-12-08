// @vitest-environment happy-dom
import type { Page, CustomField, ViewResult } from '@app/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { caretColor } from './editor/collab.ts';
import { deleteConfirmMessage, descendantCount, subtreeIds } from './pages/move-page-dialog.tsx';
import { pageTemplates } from './pages/templates.ts';
import { patchForGroup } from './views/groups.tsx';
import { customValueText, isOverdue } from './views/issue-items.tsx';
import { projectCanWrite, type ProjectContext } from './projects/use-project.ts';
import { api, ApiError, uploadFile } from '@/lib/api.ts';
import { keepViewResultForSameGroupBy } from '@/lib/queries.ts';
import { parseDocLink } from '@/lib/doc-links.ts';
import { clearRecent, pushRecent, readRecent } from '@/lib/recent-issues.ts';
import { cn } from '@/lib/utils.ts';

function page(id: string, parentId: string | null, title = id): Page {
  return { id, parentId, title } as Page;
}

describe('project write access', () => {
  it('is disabled for viewers and archived projects', () => {
    expect(projectCanWrite({ myRole: 'admin', archivedAt: null })).toBe(true);
    expect(projectCanWrite({ myRole: 'member', archivedAt: null })).toBe(true);
    expect(projectCanWrite({ myRole: 'viewer', archivedAt: null })).toBe(false);
    expect(projectCanWrite({ myRole: 'admin', archivedAt: '2026-01-01T00:00:00.000Z' })).toBe(false);
  });
});

describe('document links', () => {
  it('classifies internal wiki and issue links', () => {
    const uuid = '123e4567-e89b-42d3-a456-426614174000';
    expect(parseDocLink(`/wiki/${uuid.toUpperCase()}`)).toEqual({ type: 'wiki', pageId: uuid });
    expect(parseDocLink('/issues/web-42')).toEqual({ type: 'issue', key: 'WEB-42' });
  });

  it('classifies safe external links and rejects unsafe/non-link input', () => {
    expect(parseDocLink('https://example.com/x')?.type).toBe('external');
    expect(parseDocLink('mailto:a@example.com')?.type).toBe('external');
    expect(parseDocLink('javascript:alert(1)')).toBeNull();
    expect(parseDocLink('ftp://example.com/file')).toBeNull();
    expect(parseDocLink('http://[invalid')).toBeNull();
  });
});

describe('recent issues', () => {
  afterEach(() => localStorage.clear());

  it('stores most-recent-first, deduplicates, caps at ten and is per-user', () => {
    for (let i = 0; i < 12; i++) pushRecent('u1', { key: `WEB-${i}`, title: `T${i}` });
    pushRecent('u1', { key: 'WEB-5', title: 'Moved' });
    const list = readRecent('u1');
    expect(list).toHaveLength(10);
    expect(list[0]).toEqual({ key: 'WEB-5', title: 'Moved' });
    expect(list.filter((issue) => issue.key === 'WEB-5')).toHaveLength(1);
    expect(readRecent('u2')).toEqual([]);
    clearRecent('u1');
    expect(readRecent('u1')).toEqual([]);
  });

  it('treats corrupt storage as empty', () => {
    localStorage.setItem('spolix-recent-issues:u1', '{broken');
    expect(readRecent('u1')).toEqual([]);
  });
});

describe('api client errors', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns 204 as undefined and parses successful JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(api('/x')).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })));
    await expect(api('/x')).resolves.toEqual({ ok: true });
  });

  it('preserves server error codes and maps network/malformed failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 })),
    );
    await expect(api('/x')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not json', { status: 500 })));
    await expect(api('/x')).rejects.toMatchObject({ code: 'INTERNAL_ERROR', status: 500 });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await expect(api('/x')).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 });
    await expect(uploadFile('/upload', new File(['x'], 'x.txt'))).rejects.toBeInstanceOf(ApiError);
  });
});

describe('view result placeholder data', () => {
  const result = { issues: [], groups: [], truncated: false } as ViewResult;
  const previousQuery = { queryKey: ['view-run', 'WEB', { groupBy: 'status' }] };

  it('keeps previous data only when grouping is unchanged', () => {
    const placeholder = keepViewResultForSameGroupBy({ groupBy: 'status' });
    expect(placeholder(result, previousQuery)).toBe(result);
    expect(keepViewResultForSameGroupBy({ groupBy: 'priority' })(result, previousQuery)).toBeUndefined();
    expect(keepViewResultForSameGroupBy({ groupBy: 'status' })(undefined, previousQuery)).toBeUndefined();
  });

  it('treats missing and null groupBy as equivalent', () => {
    const previous = { queryKey: ['view-run', 'WEB', {}] };
    expect(keepViewResultForSameGroupBy({ groupBy: null })(result, previous)).toBe(result);
    expect(keepViewResultForSameGroupBy({})(result, previous)).toBe(result);
    expect(keepViewResultForSameGroupBy({ groupBy: 'status' })(result, previous)).toBeUndefined();
  });
});

describe('view grouping helpers', () => {
  it('maps drag targets to issue patches', () => {
    expect(patchForGroup('status', 's1')).toEqual({ statusId: 's1' });
    expect(patchForGroup('assignee', null)).toEqual({ assigneeId: null });
    expect(patchForGroup('priority', null)).toEqual({ priority: 'none' });
    expect(patchForGroup('type', 't1')).toEqual({ typeId: 't1' });
    expect(patchForGroup('parent', 'p1')).toEqual({ parentId: 'p1' });
    expect(patchForGroup('sprint', 'sp1')).toEqual({ sprintId: 'sp1' });
    expect(patchForGroup('cf:abc', 'x')).toEqual({});
    expect(patchForGroup('labels', 'x')).toEqual({});
  });

  it('formats custom values by field type', () => {
    const select = {
      type: 'select',
      options: [
        { id: 'a', name: 'Alpha' },
        { id: 'b', name: 'Beta' },
      ],
    } as CustomField;
    expect(customValueText(select, 'a')).toBe('Alpha');
    expect(customValueText(select, 'missing')).toBe('missing');
    expect(customValueText({ ...select, type: 'multi_select' }, ['b', 'missing'])).toBe('Beta, missing');
    expect(customValueText({ ...select, type: 'multi_select' }, [])).toBeNull();
    expect(customValueText({ ...select, type: 'checkbox' }, true)).toBe('✓');
    expect(customValueText({ ...select, type: 'checkbox' }, false)).toBeNull();
    expect(customValueText({ ...select, type: 'number' }, 3.5)).toBe('3.5');
    expect(customValueText(select, '')).toBeNull();
  });

  it('marks unfinished overdue issues only', () => {
    const today = new Date();
    const iso = (offset: number) => {
      const d = new Date(today);
      d.setDate(d.getDate() + offset);
      return `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-${`${d.getDate()}`.padStart(2, '0')}`;
    };
    const project = {
      statusById: new Map([
        ['open', { category: 'todo' }],
        ['done', { category: 'done' }],
      ]),
    } as ProjectContext;
    const base = { dueDate: iso(-1), statusId: 'open' } as Parameters<typeof isOverdue>[0];
    expect(isOverdue(base, project)).toBe(true);
    expect(isOverdue({ ...base, statusId: 'done' }, project)).toBe(false);
    expect(isOverdue({ ...base, dueDate: iso(0) }, project)).toBe(false);
    expect(isOverdue({ ...base, dueDate: null }, project)).toBe(false);
  });
});

describe('page tree and templates', () => {
  it('computes page subtrees and delete messages', () => {
    const pages = [page('root', null), page('child', 'root'), page('grand', 'child'), page('other', null)];
    expect([...subtreeIds(pages, 'root')].sort()).toEqual(['child', 'grand', 'root']);
    expect(descendantCount(pages, 'root')).toBe(2);
    const t = ((key: string, params?: Record<string, unknown>) =>
      `${key}:${JSON.stringify(params)}`) as never;
    expect(deleteConfirmMessage(t, pages, pages[0]!)).toContain('tree.deleteSubtreeConfirm');
    expect(deleteConfirmMessage(t, pages, pages[3]!)).toContain('tree.deleteConfirm');
    expect(deleteConfirmMessage(t, pages, pages[3]!)).not.toContain('Subtree');
  });

  it('builds all translated starter templates with valid document shapes', () => {
    const t = ((key: string) => key) as never;
    const templates = pageTemplates(t);
    expect(templates.map((template) => template.id)).toEqual(['meeting', 'spec', 'runbook', 'decision']);
    for (const template of templates) {
      expect(template.content.type).toBe('doc');
      expect(template.content.content!.length).toBeGreaterThan(2);
      expect(template.content.content!.some((node) => (node as { type: string }).type === 'heading')).toBe(
        true,
      );
    }
  });
});

describe('small pure helpers', () => {
  it('derives stable distinct caret colors and merges classes', () => {
    const a = caretColor('user-a');
    expect(a).toMatch(/^#[0-9a-f]{6}$/);
    expect(caretColor('user-a')).toBe(a);
    expect(caretColor('user-b')).toMatch(/^#[0-9a-f]{6}$/);
    const hidden = false;
    expect(cn('px-2', hidden && 'hidden', 'px-4')).toBe('px-4');
  });
});
