import { useDocumentTitle } from '@/lib/use-document-title.ts';
import {
  isCustomFieldRef,
  customFieldIdOf,
  type FilterCondition,
  type FilterNode,
  GROUP_FIELDS,
  type GroupField,
  type MoveIssueInput,
  PRIORITIES,
  SORT_FIELDS,
  VIEW_PROPERTIES,
  type View,
  type ViewInput,
  type ViewProperty,
  type ViewQuery,
  type ViewResult,
} from '@app/shared';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  ArrowDown,
  ArrowUp,
  Download,
  Filter,
  FilterX,
  Inbox,
  Search,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/empty-state.tsx';
import { Field, FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { Dialog } from '@/components/ui/dialog.tsx';
import { Input, Select } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { api } from '@/lib/api.ts';
import { useHotkey } from '@/lib/hotkeys.ts';
import { Menu, MenuItem } from '@/components/ui/menu.tsx';
import { viewResultQuery, viewsQuery } from '@/lib/queries.ts';
import { useCreateIssueDialog } from '../issues/create-issue.tsx';
import { setIssueNavKeys } from '../issues/issue-nav.ts';
import { useInvalidateIssue } from '../issues/use-issue-actions.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { cn } from '@/lib/utils.ts';
import { useProject } from '../projects/use-project.ts';
import { CreateSprintButton, SprintHeader } from '../sprints/sprint-actions.tsx';
import { csvFilename, issuesToCsv } from './export-csv.ts';
import { FilterBuilder, useConditionLabel } from './filter-builder.tsx';
import { patchForGroup } from './groups.tsx';
import { BoardLayout, type LayoutProps, ListLayout, type Selection, TableLayout } from './layouts.tsx';
import { CalendarLayout, TimelineLayout } from './calendar-timeline.tsx';

type Overrides = {
  conditions: FilterCondition[];
  search: string;
  mine: boolean;
  groupBy?: ViewQuery['groupBy'];
  sort?: ViewQuery['sort'];
};
const EMPTY: Overrides = { conditions: [], search: '', mine: false };
export type ViewSearch = {
  q?: string;
  mine?: boolean;
  c?: FilterCondition[];
  g?: ViewQuery['groupBy'];
  s?: ViewQuery['sort'];
  /** From the parent project route: an open issue drawer. */
  issue?: string;
};
type MoveVars = { issueKey: string; issueId: string; input: MoveIssueInput };

const QUICK_FILTERS: {
  key: 'overdue' | 'dueIn7' | 'unassigned' | 'reportedByMe';
  conditions: FilterCondition[];
}[] = [
  {
    key: 'overdue',
    conditions: [
      { field: 'dueDate', op: 'lt', value: '0d' },
      { field: 'statusCategory', op: 'neq', value: 'done' },
    ],
  },
  {
    key: 'dueIn7',
    conditions: [
      { field: 'dueDate', op: 'gt', value: '-1d' },
      { field: 'dueDate', op: 'lt', value: '+7d' },
    ],
  },
  { key: 'unassigned', conditions: [{ field: 'assignee', op: 'isEmpty' }] },
  { key: 'reportedByMe', conditions: [{ field: 'reporter', op: 'eq', value: '@me' }] },
];
const sameCondition = (a: FilterCondition, b: FilterCondition) =>
  a.field === b.field && a.op === b.op && String(a.value ?? '') === String(b.value ?? '');

function combine(base: FilterNode | undefined, extra: FilterCondition[]): FilterNode | undefined {
  const parts = [...(base ? [base] : []), ...extra];
  if (parts.length === 0) return undefined;
  return parts.length === 1 ? parts[0] : { and: parts };
}

export function ViewPage({
  projectKey,
  viewId,
  search,
}: {
  projectKey: string;
  viewId: string;
  search: ViewSearch;
}) {
  const project = useProject(projectKey);
  const { data } = useSuspenseQuery(viewsQuery(projectKey));
  const view = data.views.find((v) => v.id === viewId);
  useDocumentTitle(view?.name, project.project.name);
  if (!view) return null;
  return (
    <ViewContent
      key={view.id}
      projectKey={projectKey}
      view={view}
      views={data.views}
      project={project}
      search={search}
    />
  );
}

function ViewContent({
  projectKey,
  view,
  views,
  project,
  search,
}: {
  projectKey: string;
  view: View;
  views: View[];
  project: ReturnType<typeof useProject>;
  search: ViewSearch;
}) {
  const { t } = useTranslation('views');
  const { t: tSprints } = useTranslation('sprints');
  const { t: ti } = useTranslation('issues');
  const openCreate = useCreateIssueDialog();
  const conditionLabel = useConditionLabel(project);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const overrides: Overrides = useMemo(
    () => ({
      conditions: search.c ?? [],
      search: search.q ?? '',
      mine: search.mine ?? false,
      groupBy: search.g,
      sort: search.s,
    }),
    [search],
  );
  // Overrides live in the URL; undefined params are dropped, issue is preserved.
  const setOverrides = (update: Overrides | ((o: Overrides) => Overrides)) => {
    const next = typeof update === 'function' ? update(overrides) : update;
    void navigate({
      to: '.',
      replace: true,
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        q: next.search || undefined,
        mine: next.mine || undefined,
        c: next.conditions.length ? next.conditions : undefined,
        g: next.groupBy,
        s: next.sort,
      }),
    });
  };
  const [showFilters, setShowFilters] = useState(false);
  const [saveAs, setSaveAs] = useState(false);
  const [settings, setSettings] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const query: ViewQuery = useMemo(() => {
    const extra = overrides.conditions.filter((c) => c.field !== 'text' || String(c.value ?? '').trim());
    if (overrides.search.trim())
      extra.push({ field: 'text', op: 'contains', value: overrides.search.trim() });
    if (overrides.mine) extra.push({ field: 'assignee', op: 'eq', value: '@me' });
    const groupBy = overrides.groupBy !== undefined ? overrides.groupBy : view.query.groupBy;
    return {
      filter: combine(view.query.filter, extra),
      groupBy:
        view.layout === 'board' ? (groupBy ?? 'status') : view.layout === 'backlog' ? 'sprint' : groupBy,
      sort: overrides.sort ?? view.query.sort,
    };
  }, [overrides, view]);

  const resultKey = viewResultQuery(projectKey, query).queryKey;
  const { data: result } = useQuery(viewResultQuery(projectKey, query));

  // Selection resets when the effective query changes; Escape clears it unless
  // the drawer (issue param) is open, in which case Escape closes the drawer only.
  const queryJson = JSON.stringify(query);
  const [selectionBase, setSelectionBase] = useState(queryJson);
  if (selectionBase !== queryJson) {
    setSelectionBase(queryJson);
    setSelectedIds(new Set());
  }
  useHotkey('escape', () => setSelectedIds(new Set()), selectedIds.size > 0 && !search.issue);

  useEffect(() => {
    if (result?.groups) {
      // j/k follows the visible order: group by group, as rendered.
      const keyById = new Map(result.issues.map((i) => [i.id, i.key]));
      setIssueNavKeys(
        result.groups
          .flatMap((g) => g.issueIds.map((id) => keyById.get(id)))
          .filter((k): k is string => Boolean(k)),
      );
    } else {
      setIssueNavKeys(result?.issues.map((i) => i.key) ?? []);
    }
    return () => setIssueNavKeys([]);
  }, [result]);
  const hasOverrides =
    overrides.search !== '' ||
    overrides.mine ||
    overrides.conditions.length > 0 ||
    overrides.groupBy !== undefined ||
    overrides.sort !== undefined;
  const dirty = hasOverrides && JSON.stringify(query) !== JSON.stringify(view.query);
  const canEdit =
    !project.archived && (view.isSystem ? project.canManage : view.isPersonal || project.canWrite);

  const openIssue = (issueKey: string) =>
    void navigate({ to: '.', search: (prev: Record<string, unknown>) => ({ ...prev, issue: issueKey }) });

  const exportCsv = () => {
    if (!result) return;
    const blob = new Blob([issuesToCsv(result, project)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = csvFilename(projectKey, view);
    a.click();
    URL.revokeObjectURL(url);
  };

  const move = useMutation({
    mutationFn: ({ issueKey, input }: MoveVars) =>
      api(`/issues/${issueKey}/move`, { method: 'POST', body: input }),
    onMutate: async ({ issueId, input }: MoveVars) => {
      await queryClient.cancelQueries({ queryKey: resultKey });
      queryClient.setQueryData<ViewResult>(resultKey, (current) =>
        current && input.patch
          ? {
              ...current,
              issues: current.issues.map((i) => (i.id === issueId ? { ...i, ...input.patch } : i)),
            }
          : current,
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['view-run', projectKey] }),
  });

  const onMove: LayoutProps['onMove'] = ({ issue, prevId, nextId, group }) => {
    const input: MoveIssueInput = {};
    const rankSorted = !query.sort?.length || query.sort[0]!.field === 'rank';
    if (rankSorted && (prevId !== null || nextId !== null)) Object.assign(input, { prevId, nextId });
    if (group && query.groupBy) input.patch = patchForGroup(query.groupBy, group.value);
    if (!input.patch && !('prevId' in input)) return;
    move.mutate({ issueKey: issue.key, issueId: issue.id, input });
  };

  const save = useMutation({
    mutationFn: () =>
      api<View>(`/projects/${projectKey}/views/${view.id}`, { method: 'PATCH', body: { query } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: viewsQuery(projectKey).queryKey });
      setOverrides(EMPTY);
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/projects/${projectKey}/views/${view.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: viewsQuery(projectKey).queryKey });
      void navigate({ to: '/p/$key', params: { key: projectKey } });
    },
  });

  const selection: Selection | undefined =
    project.canWrite && (view.layout === 'list' || view.layout === 'table')
      ? {
          selected: selectedIds,
          toggle: (id) =>
            setSelectedIds((s) => {
              const next = new Set(s);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            }),
          toggleAll: (ids) =>
            setSelectedIds((s) => {
              const next = new Set(s);
              if (ids.every((id) => next.has(id))) ids.forEach((id) => next.delete(id));
              else ids.forEach((id) => next.add(id));
              return next;
            }),
        }
      : undefined;

  const layoutProps: LayoutProps | null = result
    ? {
        project,
        result,
        query,
        display: view.display,
        onOpen: openIssue,
        onMove,
        selection,
        onSort: (sort) => setOverrides((o) => ({ ...o, sort })),
        groupHeader:
          view.layout === 'backlog'
            ? (group, issues) => {
                const sprint = group.value ? project.sprintById.get(group.value) : null;
                return sprint ? <SprintHeader project={project} sprint={sprint} issues={issues} /> : null;
              }
            : undefined,
      }
    : null;

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="h-9 w-56 pl-8"
            placeholder={t('search')}
            value={overrides.search}
            onChange={(e) => setOverrides((o) => ({ ...o, search: e.target.value }))}
          />
        </div>
        <Button
          variant={overrides.mine ? 'secondary' : 'outline'}
          size="sm"
          aria-pressed={overrides.mine}
          onClick={() => setOverrides((o) => ({ ...o, mine: !o.mine }))}
        >
          {t('onlyMine')}
        </Button>
        <Button
          variant={showFilters ? 'secondary' : 'outline'}
          size="sm"
          onClick={() => setShowFilters((s) => !s)}
        >
          <Filter className="size-4" />
          {t('filter')}
          {overrides.conditions.length > 0 && (
            <span className="rounded bg-primary px-1 text-xs text-primary-foreground">
              {overrides.conditions.length}
            </span>
          )}
        </Button>
        {['list', 'board', 'timeline'].includes(view.layout) && (
          <Select
            aria-label={t('groupBy')}
            className="h-8 w-auto"
            value={query.groupBy ?? ''}
            onChange={(e) =>
              setOverrides((o) => ({ ...o, groupBy: (e.target.value || null) as GroupField | null }))
            }
          >
            {view.layout !== 'board' && <option value="">{t('noGrouping')}</option>}
            {GROUP_FIELDS.filter((g) => g !== 'sprint' || project.project.features.sprints).map((g) => (
              <option key={g} value={g}>
                {t('groupBy')}: {t(`groups.${g}`)}
              </option>
            ))}
            {project.fields.map((f) => (
              <option key={f.id} value={`cf:${f.id}`}>
                {t('groupBy')}: {f.name}
              </option>
            ))}
          </Select>
        )}
        {['list', 'board'].includes(view.layout) && (
          <>
            <Select
              aria-label={t('sortBy')}
              className="h-8 w-auto"
              value={query.sort?.[0]?.field ?? 'rank'}
              onChange={(e) =>
                setOverrides((o) => ({
                  ...o,
                  sort: [
                    {
                      field: e.target.value as NonNullable<ViewQuery['sort']>[number]['field'],
                      dir: query.sort?.[0]?.dir ?? 'asc',
                    },
                  ],
                }))
              }
            >
              {SORT_FIELDS.map((f) => (
                <option key={f} value={f}>
                  {t('sortBy')}: {t(`sortFields.${f}`)}
                </option>
              ))}
              {project.fields.map((f) => (
                <option key={f.id} value={`cf:${f.id}`}>
                  {t('sortBy')}: {f.name}
                </option>
              ))}
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="h-8 px-2"
              title={t(query.sort?.[0]?.dir === 'desc' ? 'sortDir.desc' : 'sortDir.asc')}
              onClick={() =>
                setOverrides((o) => {
                  const first = query.sort?.[0];
                  return {
                    ...o,
                    sort: first ? [{ ...first, dir: first.dir === 'asc' ? 'desc' : 'asc' }] : o.sort,
                  };
                })
              }
            >
              {query.sort?.[0]?.dir === 'desc' ? (
                <ArrowDown className="size-4" />
              ) : (
                <ArrowUp className="size-4" />
              )}
            </Button>
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          {view.layout === 'backlog' && (
            <Link
              to="/p/$key/sprints"
              params={{ key: projectKey }}
              className="text-sm text-muted-foreground hover:text-foreground"
            >
              {tSprints('closedSprints')}
            </Link>
          )}
          {view.layout === 'backlog' && project.canWrite && <CreateSprintButton project={project} />}
          {result && (
            <Button variant="ghost" size="sm" title={t('exportCsv')} onClick={exportCsv}>
              <Download className="size-4" />
              {t('exportCsv')}
            </Button>
          )}
          {dirty && (
            <>
              <Button variant="ghost" size="sm" onClick={() => setOverrides(EMPTY)}>
                {t('reset')}
              </Button>
              {canEdit && (
                <Button variant="outline" size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
                  {t('save')}
                </Button>
              )}
              {!project.archived && (
                <Button variant="outline" size="sm" onClick={() => setSaveAs(true)}>
                  {t('saveAsNew')}
                </Button>
              )}
            </>
          )}
          {canEdit && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              title={t('settings')}
              onClick={() => setSettings(true)}
            >
              <Settings2 className="size-4" />
            </Button>
          )}
          {!view.isSystem && canEdit && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              title={t('delete')}
              onClick={() => remove.mutate()}
            >
              <Trash2 className="size-4" />
            </Button>
          )}
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-2 overflow-x-auto max-sm:pb-1">
        {QUICK_FILTERS.map((chip) => {
          const active = chip.conditions.every((c) => overrides.conditions.some((o) => sameCondition(o, c)));
          return (
            <Button
              key={chip.key}
              variant={active ? 'secondary' : 'outline'}
              size="sm"
              className="shrink-0"
              aria-pressed={active}
              onClick={() =>
                setOverrides((o) => ({
                  ...o,
                  conditions: active
                    ? o.conditions.filter((o2) => !chip.conditions.some((c) => sameCondition(o2, c)))
                    : [
                        ...o.conditions,
                        ...chip.conditions.filter((c) => !o.conditions.some((o2) => sameCondition(o2, c))),
                      ],
                }))
              }
            >
              {t(`quickChips.${chip.key}`)}
            </Button>
          );
        })}
        {overrides.conditions.map((condition, index) => (
          <span
            key={index}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-secondary px-2 py-1 text-xs"
          >
            {conditionLabel(condition)}
            <button
              type="button"
              aria-label={t('removeFilter')}
              className="text-muted-foreground hover:text-foreground"
              onClick={() =>
                setOverrides((o) => ({
                  ...o,
                  conditions: o.conditions.filter((_, i) => i !== index),
                }))
              }
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
      </div>
      {showFilters && (
        <FilterBuilder
          project={project}
          conditions={overrides.conditions}
          onChange={(conditions) => setOverrides((o) => ({ ...o, conditions }))}
        />
      )}
      {result?.truncated && (
        <p className="text-sm text-muted-foreground">{t('truncated', { count: result.issues.length })}</p>
      )}
      <div className={cn(!result && 'opacity-50')}>
        {!result && (
          <div className="grid gap-2" aria-hidden>
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        )}
        {layoutProps &&
          (view.layout === 'board' ? (
            <BoardLayout {...layoutProps} />
          ) : view.layout === 'table' ? (
            <TableLayout {...layoutProps} />
          ) : view.layout === 'calendar' ? (
            <CalendarLayout {...layoutProps} />
          ) : view.layout === 'timeline' ? (
            <TimelineLayout {...layoutProps} />
          ) : (
            <ListLayout {...layoutProps} />
          ))}
        {result &&
          result.issues.length === 0 &&
          (view.layout === 'list' || view.layout === 'table') &&
          (hasOverrides ? (
            <EmptyState
              icon={FilterX}
              title={t('emptyFiltered')}
              action={
                <Button variant="outline" size="sm" onClick={() => setOverrides(EMPTY)}>
                  {t('clearFilters')}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Inbox}
              title={t('emptyIssues')}
              action={
                project.canWrite && (
                  <Button variant="outline" size="sm" onClick={() => openCreate(projectKey)}>
                    {ti('new')}
                  </Button>
                )
              }
            />
          ))}
      </div>
      {selection && selectedIds.size > 0 && (
        <BulkBar project={project} ids={selectedIds} onClear={() => setSelectedIds(new Set())} />
      )}
      {saveAs && (
        <NewViewDialog
          projectKey={projectKey}
          base={{ layout: view.layout, query, display: view.display }}
          onClose={() => setSaveAs(false)}
          onCreated={() => setOverrides(EMPTY)}
        />
      )}
      {settings && (
        <ViewSettingsDialog
          projectKey={projectKey}
          project={project}
          view={view}
          views={views}
          onClose={() => setSettings(false)}
        />
      )}
    </div>
  );
}

export function NewViewDialog({
  projectKey,
  base,
  onClose,
  onCreated,
}: {
  projectKey: string;
  base: Pick<ViewInput, 'layout' | 'query' | 'display'>;
  onClose: () => void;
  onCreated?: () => void;
}) {
  const { t } = useTranslation('views');
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [layout, setLayout] = useState(base.layout);
  const [personal, setPersonal] = useState(false);
  const create = useMutation({
    mutationFn: (input: ViewInput) =>
      api<View>(`/projects/${projectKey}/views`, { method: 'POST', body: input }),
    onSuccess: async (view) => {
      await queryClient.invalidateQueries({ queryKey: viewsQuery(projectKey).queryKey });
      onCreated?.();
      onClose();
      void navigate({ to: '/p/$key/v/$viewId', params: { key: projectKey, viewId: view.id } });
    },
  });
  return (
    <Dialog open onClose={onClose} title={t('new')}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const query =
            layout === 'board' && !base.query.groupBy
              ? { ...base.query, groupBy: 'status' as const }
              : base.query;
          create.mutate({ ...base, name, layout, query, personal });
        }}
      >
        <Field
          label={t('name')}
          name="viewName"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="grid gap-2">
          <Label htmlFor="layout">{t('layout')}</Label>
          <Select
            id="layout"
            value={layout}
            onChange={(e) => setLayout(e.target.value as ViewInput['layout'])}
          >
            {(['list', 'board', 'table', 'calendar', 'timeline'] as const).map((l) => (
              <option key={l} value={l}>
                {t(`layouts.${l}`)}
              </option>
            ))}
          </Select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
          {t('personal')}
        </label>
        <FormError>{errorMessage(create.error)}</FormError>
        <Button type="submit" disabled={create.isPending}>
          {t('new')}
        </Button>
      </form>
    </Dialog>
  );
}

function ViewSettingsDialog({
  projectKey,
  project,
  view,
  views,
  onClose,
}: {
  projectKey: string;
  project: ReturnType<typeof useProject>;
  view: View;
  views: View[];
  onClose: () => void;
}) {
  const { t } = useTranslation('views');
  const { t: ti } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const [name, setName] = useState(view.name);
  const [layout, setLayout] = useState(view.layout);
  const [properties, setProperties] = useState<string[]>(view.display.properties);
  const [dense, setDense] = useState(view.display.dense ?? false);
  // Shared views and the user's own personal views are ordered in separate sets.
  const set = views.filter((v) => v.isPersonal === view.isPersonal);
  const index = set.findIndex((v) => v.id === view.id);
  const canReorder = view.isPersonal || project.canManage;
  const refresh = () => queryClient.invalidateQueries({ queryKey: viewsQuery(projectKey).queryKey });
  const patch = (body: Record<string, unknown>) =>
    api<View>(`/projects/${projectKey}/views/${view.id}`, { method: 'PATCH', body });
  const save = useMutation({
    mutationFn: () => patch({ name: name.trim(), layout, display: { ...view.display, properties, dense } }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const move = useMutation({
    mutationFn: (position: number) => patch({ position }),
    onSuccess: () => void refresh(),
  });

  const propertyOptions = [
    ...VIEW_PROPERTIES.filter((p) => p !== 'sprint' || project.project.features.sprints),
    ...project.fields.map((f) => `cf:${f.id}`),
  ];
  const propLabel = (p: string) =>
    isCustomFieldRef(p)
      ? (project.fieldById.get(customFieldIdOf(p))?.name ?? p)
      : ti(`fields.${p as ViewProperty}`);
  const toggle = (p: string) =>
    setProperties((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));

  return (
    <Dialog open onClose={onClose} title={t('settings')} className="max-w-lg">
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <Field
          label={t('name')}
          name="viewName"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {!view.isSystem && (
          <div className="grid gap-2">
            <Label htmlFor="view-layout">{t('layout')}</Label>
            <Select
              id="view-layout"
              value={layout}
              onChange={(e) => setLayout(e.target.value as ViewInput['layout'])}
            >
              {(['list', 'board', 'table', 'backlog', 'calendar', 'timeline'] as const)
                .filter((l) => l !== 'backlog' || project.project.features.sprints)
                .map((l) => (
                  <option key={l} value={l}>
                    {t(`layouts.${l}`)}
                  </option>
                ))}
            </Select>
          </div>
        )}
        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium">{t('properties')}</legend>
          <div className="grid grid-cols-2 gap-1.5">
            {propertyOptions.map((p) => (
              <label key={p} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={properties.includes(p)} onChange={() => toggle(p)} />
                {propLabel(p)}
              </label>
            ))}
          </div>
        </fieldset>
        {layout === 'board' && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={dense} onChange={(e) => setDense(e.target.checked)} />
            {t('denseCards')}
          </label>
        )}
        {canReorder && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t('position')}:</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index <= 0 || move.isPending}
              onClick={() => move.mutate(index - 1)}
            >
              {t('moveEarlier')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index < 0 || index >= set.length - 1 || move.isPending}
              onClick={() => move.mutate(index + 1)}
            >
              {t('moveLater')}
            </Button>
            <span className="ml-auto text-xs text-muted-foreground">
              {index + 1} / {set.length}
            </span>
          </div>
        )}
        <FormError>{errorMessage(save.error ?? move.error)}</FormError>
        <div className="flex justify-end">
          <Button
            type="submit"
            disabled={
              save.isPending ||
              !name.trim() ||
              (name.trim() === view.name &&
                layout === view.layout &&
                dense === (view.display.dense ?? false) &&
                JSON.stringify(properties) === JSON.stringify(view.display.properties))
            }
          >
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function BulkBar({
  project,
  ids,
  onClear,
}: {
  project: ReturnType<typeof useProject>;
  ids: Set<string>;
  onClear: () => void;
}) {
  const { t } = useTranslation('views');
  const { t: ti } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const invalidateIssue = useInvalidateIssue();
  const [menu, setMenu] = useState<string | null>(null);
  const projectKey = project.project.key;
  const list = [...ids];

  const update = useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api(`/projects/${projectKey}/issues/bulk`, { method: 'POST', body: { ids: list, patch } }),
    onSuccess: () => {
      invalidateIssue(projectKey);
      onClear();
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      api(`/projects/${projectKey}/issues/bulk-delete`, { method: 'POST', body: { ids: list } }),
    onSuccess: () => {
      invalidateIssue(projectKey);
      onClear();
    },
  });

  const itemClass = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent';
  const trigger = 'flex h-8 cursor-pointer items-center gap-1 rounded-md px-2 text-sm hover:bg-accent';
  const panel = 'grid max-h-72 w-56 gap-0.5 overflow-y-auto rounded-md border bg-card p-1 shadow-pop';

  return (
    <div className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-lg border bg-card px-3 py-2 shadow-lg">
      <span className="whitespace-nowrap px-1 text-sm font-medium">
        {t('bulk.selected', { count: ids.size })}
      </span>
      <Menu
        open={menu === 'status'}
        onOpenChange={(o) => setMenu(o ? 'status' : null)}
        label={ti('fields.status')}
        display={ti('fields.status')}
        triggerClassName={trigger}
        panelClassName={panel}
      >
        {project.statuses.map((s) => (
          <MenuItem key={s.id} className={itemClass} onClick={() => update.mutate({ statusId: s.id })}>
            {s.name}
          </MenuItem>
        ))}
      </Menu>
      <Menu
        open={menu === 'assignee'}
        onOpenChange={(o) => setMenu(o ? 'assignee' : null)}
        label={ti('fields.assignee')}
        display={ti('fields.assignee')}
        triggerClassName={trigger}
        panelClassName={panel}
      >
        <MenuItem className={itemClass} onClick={() => update.mutate({ assigneeId: null })}>
          {ti('unassigned')}
        </MenuItem>
        {project.people.map((p) => (
          <MenuItem key={p.id} className={itemClass} onClick={() => update.mutate({ assigneeId: p.id })}>
            {p.name}
          </MenuItem>
        ))}
      </Menu>
      <Menu
        open={menu === 'priority'}
        onOpenChange={(o) => setMenu(o ? 'priority' : null)}
        label={ti('fields.priority')}
        display={ti('fields.priority')}
        triggerClassName={trigger}
        panelClassName={panel}
      >
        {[...PRIORITIES].reverse().map((p) => (
          <MenuItem key={p} className={itemClass} onClick={() => update.mutate({ priority: p })}>
            {ti(`priority.${p}`)}
          </MenuItem>
        ))}
      </Menu>
      {project.project.features.sprints && (
        <Menu
          open={menu === 'sprint'}
          onOpenChange={(o) => setMenu(o ? 'sprint' : null)}
          label={ti('fields.sprint')}
          display={ti('fields.sprint')}
          triggerClassName={trigger}
          panelClassName={panel}
        >
          <MenuItem className={itemClass} onClick={() => update.mutate({ sprintId: null })}>
            {ti('none')}
          </MenuItem>
          {project.sprints.map((s) => (
            <MenuItem key={s.id} className={itemClass} onClick={() => update.mutate({ sprintId: s.id })}>
              {s.name}
            </MenuItem>
          ))}
        </Menu>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="text-destructive"
        onClick={() => confirm(t('bulk.deleteConfirm', { count: ids.size })) && remove.mutate()}
      >
        <Trash2 className="size-4" />
        {t('bulk.delete')}
      </Button>
      <Button variant="ghost" size="icon" className="size-8" title={t('bulk.clear')} onClick={onClear}>
        <X className="size-4" />
      </Button>
      <FormError>{errorMessage(update.error ?? remove.error)}</FormError>
    </div>
  );
}
