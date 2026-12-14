import {
  customFieldIdOf,
  isCustomFieldRef,
  type CreateIssueInput,
  type Issue,
  type ViewDisplay,
  type ViewGroup,
  type ViewQuery,
  type ViewResult,
} from '@app/shared';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/avatar.tsx';
import { LabelChip, PriorityIcon, StatusProgress, TypeIcon } from '@/components/issue-icons.tsx';
import { useFormatters } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import type { ProjectContext } from '../projects/use-project.ts';
import { type MoveEvent, SortableBoard, SortableContainer, SortableItem } from './dnd.tsx';
import { GroupTitle, patchForGroup } from './groups.tsx';
import { customValueText, IssueCard, isOverdue, IssueRow } from './issue-items.tsx';
import { QuickAdd } from './quick-add.tsx';

const ALL = '__all';

export type Selection = {
  selected: Set<string>;
  toggle: (id: string) => void;
  toggleAll: (ids: string[]) => void;
};

export type LayoutProps = {
  project: ProjectContext;
  result: ViewResult;
  query: ViewQuery;
  display: ViewDisplay;
  onOpen: (issueKey: string) => void;
  onMove: (move: { issue: Issue; prevId: string | null; nextId: string | null; group?: ViewGroup }) => void;
  onSort?: (sort: ViewQuery['sort']) => void;
  /** Row selection for bulk actions (list/table layouts only). */
  selection?: Selection;
  /** Extra header content per group (sprint actions in the backlog). */
  groupHeader?: (group: ViewGroup, issues: Issue[]) => ReactNode;
};

function useLayoutData(result: ViewResult) {
  return useMemo(() => {
    const issuesById = new Map(result.issues.map((i) => [i.id, i]));
    const groups = result.groups ?? [{ key: ALL, value: null, issueIds: result.issues.map((i) => i.id) }];
    const containers = Object.fromEntries(groups.map((g) => [g.key, g.issueIds]));
    return { issuesById, groups, containers };
  }, [result]);
}

const isRankSorted = (query: ViewQuery) => !query.sort?.length || query.sort[0]!.field === 'rank';

function useMoveHandler({ result, query, onMove }: Pick<LayoutProps, 'result' | 'query' | 'onMove'>) {
  const { issuesById, groups } = useLayoutData(result);
  return (event: MoveEvent) => {
    const issue = issuesById.get(event.id);
    if (!issue) return;
    const group = event.from !== event.to ? groups.find((g) => g.key === event.to) : undefined;
    const ranked = isRankSorted(query);
    if (!group && !ranked) return;
    onMove({ issue, prevId: ranked ? event.prevId : null, nextId: ranked ? event.nextId : null, group });
  };
}

function groupDefaults(groupBy: string | null | undefined, group: ViewGroup): Partial<CreateIssueInput> {
  if (!groupBy || group.key === ALL) return {};
  const patch = patchForGroup(groupBy, group.value);
  return groupBy === 'parent' ? {} : patch;
}

export function ListLayout(props: LayoutProps) {
  const { project, result, query, display, onOpen, groupHeader, selection } = props;
  const { t } = useTranslation('issues');
  const { t: tv } = useTranslation('views');
  const { issuesById, groups, containers } = useLayoutData(result);
  const onMove = useMoveHandler(props);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const grouped = Boolean(result.groups && query.groupBy);
  const render = (id: string) => {
    const issue = issuesById.get(id);
    return issue ? (
      <IssueRow
        issue={issue}
        project={project}
        properties={display.properties}
        onOpen={onOpen}
        selected={selection?.selected.has(id)}
        showSelect={selection ? selection.selected.size > 0 : undefined}
        onSelectToggle={selection ? () => selection.toggle(id) : undefined}
      />
    ) : null;
  };

  return (
    <SortableBoard
      containers={containers}
      onMove={onMove}
      renderOverlay={render}
      disabled={!project.canWrite}
    >
      <div className="grid gap-4">
        {groups.map((group) => {
          const isCollapsed = collapsed.has(group.key);
          const list = group.issueIds.map((id) => issuesById.get(id)!).filter(Boolean);
          return (
            <section key={group.key} data-group={group.key} className="overflow-hidden rounded-md border">
              {grouped && (
                <header className="flex flex-wrap items-center gap-3 border-b bg-muted/40 px-3 py-2 text-sm">
                  <button
                    type="button"
                    className="flex items-center gap-1 font-medium"
                    onClick={() =>
                      setCollapsed((s) => {
                        const next = new Set(s);
                        if (next.has(group.key)) next.delete(group.key);
                        else next.add(group.key);
                        return next;
                      })
                    }
                  >
                    {isCollapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                    <GroupTitle
                      groupBy={query.groupBy!}
                      group={group}
                      project={project}
                      issuesById={issuesById}
                      t={t}
                    />
                  </button>
                  <span className="text-xs text-muted-foreground">
                    {tv('count', { count: group.issueIds.length })}
                  </span>
                  {groupHeader?.(group, list)}
                </header>
              )}
              {!isCollapsed && (
                <>
                  <SortableContainer id={group.key} className="min-h-2">
                    {(ids) =>
                      ids.map((id) => (
                        <SortableItem key={id} id={id} disabled={!project.canWrite}>
                          {render(id)}
                        </SortableItem>
                      ))
                    }
                  </SortableContainer>
                  {project.canWrite && (
                    <QuickAdd
                      projectKey={project.project.key}
                      defaults={groupDefaults(query.groupBy, group)}
                    />
                  )}
                </>
              )}
            </section>
          );
        })}
      </div>
    </SortableBoard>
  );
}

export function BoardLayout(props: LayoutProps) {
  const { project, result, query, display, onOpen } = props;
  const { t } = useTranslation('issues');
  const { t: tv } = useTranslation('views');
  const { issuesById, groups, containers } = useLayoutData(result);
  const onMove = useMoveHandler(props);
  const render = (id: string) => {
    const issue = issuesById.get(id);
    return issue ? (
      <IssueCard
        issue={issue}
        project={project}
        properties={display.properties}
        onOpen={onOpen}
        quickActions
        dense={display.dense}
      />
    ) : null;
  };

  return (
    <SortableBoard
      containers={containers}
      onMove={onMove}
      renderOverlay={render}
      disabled={!project.canWrite}
    >
      <div className="flex min-w-0 snap-x gap-3 overflow-x-auto px-1 pb-4 max-sm:w-[calc(100vw-1.5rem)] [contain:inline-size]">
        {groups.map((group) => (
          <section
            key={group.key}
            data-group={group.key}
            className="flex w-72 shrink-0 snap-start flex-col rounded-xl bg-secondary ring-1 ring-border/60"
          >
            <header className="flex items-center gap-2 px-3.5 pb-1 pt-3 text-[13px] font-medium">
              {query.groupBy && (
                <GroupTitle
                  groupBy={query.groupBy}
                  group={group}
                  project={project}
                  issuesById={issuesById}
                  t={t}
                />
              )}
              <span className="rounded-full bg-background px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground ring-1 ring-border/60">
                {group.issueIds.length}
              </span>
              <span className="sr-only">{tv('count', { count: group.issueIds.length })}</span>
            </header>
            <SortableContainer
              id={group.key}
              className={cn(
                'flex min-h-24 flex-1 flex-col px-2.5 pb-2.5 pt-1',
                display.dense ? 'gap-1.5' : 'gap-2',
              )}
            >
              {(ids) =>
                ids.map((id) => (
                  <SortableItem key={id} id={id} disabled={!project.canWrite}>
                    {render(id)}
                  </SortableItem>
                ))
              }
            </SortableContainer>
            {project.canWrite && (
              <QuickAdd projectKey={project.project.key} defaults={groupDefaults(query.groupBy, group)} />
            )}
          </section>
        ))}
      </div>
    </SortableBoard>
  );
}

const TABLE_SORTABLE: Record<string, NonNullable<ViewQuery['sort']>[number]['field']> = {
  key: 'number',
  title: 'title',
  priority: 'priority',
  dueDate: 'dueDate',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
};

export function TableLayout({ project, result, query, display, onOpen, onSort, selection }: LayoutProps) {
  const { t } = useTranslation('issues');
  const { t: tv } = useTranslation('views');
  const fmt = useFormatters();
  const columns = ['key', 'title', ...display.properties.filter((p) => p !== 'title')];
  const current = query.sort?.[0];
  const visibleIds = result.issues.map((i) => i.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selection?.selected.has(id));

  const cell = (issue: Issue, column: string): ReactNode => {
    switch (column) {
      case 'key':
        return <span className="font-mono text-xs text-muted-foreground">{issue.key}</span>;
      case 'title':
        return issue.title;
      case 'type': {
        const type = project.typeById.get(issue.typeId);
        return (
          type && (
            <span className="flex items-center gap-1.5">
              <TypeIcon icon={type.icon} />
              {type.name}
            </span>
          )
        );
      }
      case 'status': {
        const status = project.statusById.get(issue.statusId);
        return (
          status && (
            <span className="flex items-center gap-1.5">
              <StatusProgress category={status.category} color={status.color} />
              {status.name}
            </span>
          )
        );
      }
      case 'priority':
        return (
          <span className="flex items-center gap-1.5">
            <PriorityIcon priority={issue.priority} />
            {t(`priority.${issue.priority}`)}
          </span>
        );
      case 'assignee':
      case 'reporter': {
        const id = column === 'assignee' ? issue.assigneeId : issue.reporterId;
        const person = id ? project.personById.get(id) : null;
        return person ? (
          <span className="flex items-center gap-1.5">
            <Avatar id={person.id} name={person.name} />
            {person.name}
          </span>
        ) : column === 'assignee' ? (
          <span className="text-muted-foreground">{t('unassigned')}</span>
        ) : null;
      }
      case 'sprint':
        return issue.sprintId ? (project.sprintById.get(issue.sprintId)?.name ?? '—') : '';
      case 'estimate':
        return issue.estimate ?? '';
      case 'dueDate':
        return issue.dueDate ? (
          <span className={isOverdue(issue, project) ? 'font-medium text-destructive' : ''}>
            {fmt.date(issue.dueDate)}
          </span>
        ) : (
          ''
        );
      case 'labels':
        return (
          <span className="flex flex-wrap gap-1">
            {issue.labelIds.map((id) => {
              const label = project.labelById.get(id);
              return label && <LabelChip key={id} name={label.name} color={label.color} />;
            })}
          </span>
        );
      case 'checklist':
        return issue.checklist ? (
          <span className="tabular-nums">
            {issue.checklist.done}/{issue.checklist.total}
          </span>
        ) : (
          ''
        );
      case 'createdAt':
        return fmt.date(issue.createdAt);
      case 'updatedAt':
        return fmt.date(issue.updatedAt);
      default:
        if (isCustomFieldRef(column)) {
          const fieldId = customFieldIdOf(column);
          const field = project.fieldById.get(fieldId);
          return field ? (customValueText(field, issue.customValues?.[fieldId]) ?? '') : '';
        }
        return null;
    }
  };
  const columnLabel = (column: string) =>
    isCustomFieldRef(column)
      ? (project.fieldById.get(customFieldIdOf(column))?.name ?? column)
      : t(`fields.${column as 'key'}`);

  return (
    <div className="min-w-0 overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead className="bg-muted/40 text-left text-muted-foreground">
          <tr>
            {selection && (
              <th className="w-8 px-3 py-2">
                <input
                  type="checkbox"
                  checked={allSelected}
                  aria-label={tv('bulk.selectAll')}
                  onChange={() => selection.toggleAll(visibleIds)}
                />
              </th>
            )}
            {columns.map((column) => {
              const field = TABLE_SORTABLE[column];
              const active = field && current?.field === field;
              return (
                <th key={column} className="whitespace-nowrap px-3 py-2 font-medium">
                  {field && onSort ? (
                    <button
                      type="button"
                      className="flex items-center gap-1 hover:text-foreground"
                      onClick={() =>
                        onSort([{ field, dir: active && current?.dir === 'asc' ? 'desc' : 'asc' }])
                      }
                    >
                      {columnLabel(column)}
                      {active &&
                        (current?.dir === 'asc' ? (
                          <ArrowUp className="size-3" />
                        ) : (
                          <ArrowDown className="size-3" />
                        ))}
                    </button>
                  ) : (
                    columnLabel(column)
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {result.issues.map((issue) => (
            <tr
              key={issue.id}
              data-issue={issue.key}
              tabIndex={0}
              onClick={() => onOpen(issue.key)}
              onKeyDown={(e) => e.key === 'Enter' && onOpen(issue.key)}
              className={cn('cursor-pointer border-t hover:bg-accent/50 focus-visible:bg-accent/50')}
            >
              {selection && (
                <td className="w-8 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={selection.selected.has(issue.id)}
                    aria-label={tv('bulk.select', { key: issue.key })}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => selection.toggle(issue.id)}
                  />
                </td>
              )}
              {columns.map((column) => (
                <td key={column} className={cn('px-3 py-2', column === 'title' && 'min-w-64')}>
                  {cell(issue, column)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
