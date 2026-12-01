import {
  type CustomField,
  customFieldIdOf,
  isCustomFieldRef,
  type Issue,
  type Priority,
  type UpdateIssueInput,
  type ViewResult,
} from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Check, MoreHorizontal, SquareCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/avatar.tsx';
import { LabelChip, PriorityIcon, StatusProgress, TypeIcon } from '@/components/issue-icons.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Menu, MenuItem } from '@/components/ui/menu.tsx';
import { api } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { useInvalidateIssue } from '../issues/use-issue-actions.ts';
import type { ProjectContext } from '../projects/use-project.ts';

const todayKey = () => {
  const d = new Date();
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};

/** Display text of a custom field value; null when unset. */
export function customValueText(field: CustomField, value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) {
    return value.length
      ? value.map((id) => field.options?.find((o) => o.id === id)?.name ?? id).join(', ')
      : null;
  }
  if (field.type === 'select') return field.options?.find((o) => o.id === value)?.name ?? String(value);
  if (field.type === 'checkbox') return value === true ? '✓' : null;
  return String(value);
}

export function isOverdue(issue: Issue, project: ProjectContext): boolean {
  if (!issue.dueDate || issue.dueDate >= todayKey()) return false;
  return project.statusById.get(issue.statusId)?.category !== 'done';
}

/** Checklist progress of the issue description: `☑ 3/5`, optionally with a thin progress bar. */
export function ChecklistBadge({
  checklist,
  bar,
}: {
  checklist: NonNullable<Issue['checklist']>;
  bar?: boolean;
}) {
  const { t } = useTranslation('issues');
  const complete = checklist.done >= checklist.total;
  return (
    <span
      className="inline-flex flex-col gap-0.5"
      title={t('checklist', { done: checklist.done, total: checklist.total })}
      data-checklist={`${checklist.done}/${checklist.total}`}
    >
      <span
        className={cn(
          'flex items-center gap-1 text-xs tabular-nums',
          complete ? 'text-green-600 dark:text-green-500' : 'text-muted-foreground',
        )}
      >
        <SquareCheck className="size-3.5" />
        {checklist.done}/{checklist.total}
      </span>
      {bar && (
        <span className="h-0.5 overflow-hidden rounded-full bg-muted">
          <span
            className={cn('block h-full rounded-full', complete ? 'bg-green-600' : 'bg-primary')}
            style={{ width: `${(checklist.done / checklist.total) * 100}%` }}
          />
        </span>
      )}
    </span>
  );
}

export function IssueMeta({
  issue,
  project,
  properties,
}: {
  issue: Issue;
  project: ProjectContext;
  properties: string[];
}) {
  const { t } = useTranslation('issues');
  const fmt = useFormatters();
  const show = (p: string) => properties.includes(p);
  const person = (id: string | null) => (id ? project.personById.get(id) : null);
  const assignee = person(issue.assigneeId);
  const reporter = person(issue.reporterId);
  const sprint = issue.sprintId ? project.sprintById.get(issue.sprintId) : null;
  const overdue = isOverdue(issue, project);
  return (
    <>
      {show('checklist') && issue.checklist && <ChecklistBadge checklist={issue.checklist} />}
      {show('labels') &&
        issue.labelIds.map((id) => {
          const label = project.labelById.get(id);
          return label ? <LabelChip key={id} name={label.name} color={label.color} /> : null;
        })}
      {show('estimate') && project.project.features.estimates && issue.estimate !== null && (
        <span className="rounded bg-muted px-1.5 text-xs text-muted-foreground">
          {t('points', { count: issue.estimate })}
        </span>
      )}
      {show('priority') && issue.priority !== 'none' && <PriorityIcon priority={issue.priority} />}
      {show('assignee') &&
        (assignee ? (
          <Avatar id={assignee.id} name={assignee.name} />
        ) : (
          <span className="size-6 rounded-full border border-dashed" title={t('unassigned')} />
        ))}
      {show('reporter') && reporter && <Avatar id={reporter.id} name={reporter.name} />}
      {show('sprint') && sprint && (
        <span className="max-w-28 truncate rounded bg-muted px-1.5 text-xs text-muted-foreground">
          {sprint.name}
        </span>
      )}
      {show('dueDate') && issue.dueDate && (
        <span
          className={cn(
            'flex items-center gap-1 text-xs',
            overdue ? 'font-medium text-destructive' : 'text-muted-foreground',
          )}
          title={t('fields.dueDate')}
        >
          {overdue && <CalendarClock className="size-3" />}
          {fmt.shortDate(issue.dueDate)}
        </span>
      )}
      {show('createdAt') && (
        <span className="text-xs text-muted-foreground" title={t('fields.createdAt')}>
          {fmt.shortDate(issue.createdAt)}
        </span>
      )}
      {show('updatedAt') && (
        <span className="text-xs text-muted-foreground" title={t('fields.updatedAt')}>
          {fmt.ago(issue.updatedAt)}
        </span>
      )}
      {properties.filter(isCustomFieldRef).map((ref) => {
        const field = project.fieldById.get(customFieldIdOf(ref));
        const value = issue.customValues?.[customFieldIdOf(ref)];
        if (!field) return null;
        const label = customValueText(field, value);
        return label ? (
          <span
            key={ref}
            className="max-w-32 truncate rounded bg-muted px-1.5 text-xs text-muted-foreground"
            title={`${field.name}: ${label}`}
          >
            {field.type === 'checkbox' ? label : `${field.name}: ${label}`}
          </span>
        ) : null;
      })}
    </>
  );
}

export function IssueRow({
  issue,
  project,
  properties,
  onOpen,
  selected,
  showSelect,
  onSelectToggle,
}: {
  issue: Issue;
  project: ProjectContext;
  properties: string[];
  onOpen: (key: string) => void;
  selected?: boolean;
  /** Keeps the checkbox visible while any row is selected. */
  showSelect?: boolean;
  onSelectToggle?: () => void;
}) {
  const { t } = useTranslation('views');
  const type = project.typeById.get(issue.typeId);
  const status = project.statusById.get(issue.statusId);
  return (
    <div
      role="button"
      tabIndex={0}
      data-issue={issue.key}
      onClick={() => onOpen(issue.key)}
      onKeyDown={(e) => e.key === 'Enter' && onOpen(issue.key)}
      className="group flex h-10 cursor-pointer items-center gap-3 border-b bg-card px-3 text-sm transition-colors last:border-b-0 hover:bg-accent/40"
    >
      {onSelectToggle && (
        <input
          type="checkbox"
          checked={selected ?? false}
          aria-label={t('bulk.select', { key: issue.key })}
          className={cn('shrink-0', !selected && !showSelect && 'opacity-0 group-hover:opacity-100')}
          onClick={(e) => e.stopPropagation()}
          onChange={onSelectToggle}
        />
      )}
      {properties.includes('type') && type && <TypeIcon icon={type.icon} />}
      <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{issue.key}</span>
      {properties.includes('status') && status && (
        <span
          className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
          title={status.name}
        >
          <StatusProgress category={status.category} color={status.color} />
        </span>
      )}
      <span
        className={cn(
          'min-w-0 flex-1 truncate',
          status?.category === 'done' && 'text-muted-foreground line-through',
        )}
      >
        {issue.title}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <IssueMeta issue={issue} project={project} properties={properties} />
      </span>
    </div>
  );
}

const PRIORITY_STRIPE: Partial<Record<Priority, string>> = {
  urgent: 'bg-destructive',
  high: 'bg-[#ea580c]',
};

export function IssueCard({
  issue,
  project,
  properties,
  onOpen,
  quickActions,
  dense,
}: {
  issue: Issue;
  project: ProjectContext;
  properties: string[];
  onOpen: (key: string) => void;
  quickActions?: boolean;
  /** Compact card: single-line title and one inline meta row. */
  dense?: boolean;
}) {
  const type = project.typeById.get(issue.typeId);
  const status = project.statusById.get(issue.statusId);
  const stripe = PRIORITY_STRIPE[issue.priority];
  const assignee = issue.assigneeId ? project.personById.get(issue.assigneeId) : null;
  // The card renders the checklist itself (with a progress bar), so IssueMeta skips it.
  const metaProperties = properties.filter((p) => p !== 'checklist');
  const typeIcon = properties.includes('type') && type && <TypeIcon icon={type.icon} />;
  const statusIcon = properties.includes('status') && status && (
    <span title={status.name} className="inline-flex">
      <StatusProgress category={status.category} color={status.color} />
    </span>
  );
  return (
    <div
      role="button"
      tabIndex={0}
      data-issue={issue.key}
      data-priority={issue.priority}
      onClick={() => onOpen(issue.key)}
      onKeyDown={(e) => e.key === 'Enter' && onOpen(issue.key)}
      className={cn(
        'card-lift group/card relative grid cursor-pointer overflow-hidden rounded-lg border bg-card text-sm shadow-card hover:border-primary/40',
        dense ? 'gap-1 px-2.5 py-1.5' : 'gap-2 p-3',
      )}
    >
      {stripe && (
        <span aria-hidden data-priority-stripe className={cn('absolute inset-y-0 left-0 w-[3px]', stripe)} />
      )}
      {quickActions && project.canWrite && <CardQuickMenu issue={issue} project={project} />}
      {dense ? (
        <>
          <div className="truncate pr-6">{issue.title}</div>
          <div className="flex min-w-0 items-center gap-1.5">
            {typeIcon}
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{issue.key}</span>
            {statusIcon}
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {issue.checklist && <ChecklistBadge checklist={issue.checklist} />}
              {properties.includes('assignee') && assignee && (
                <Avatar id={assignee.id} name={assignee.name} className="size-5" />
              )}
            </span>
          </div>
        </>
      ) : (
        <>
          <div className="line-clamp-3">{issue.title}</div>
          <div className="flex flex-wrap items-center gap-2">
            {typeIcon}
            {statusIcon}
            <span className="font-mono text-xs text-muted-foreground">{issue.key}</span>
            {issue.checklist && <ChecklistBadge checklist={issue.checklist} bar />}
            <span className="ml-auto flex items-center gap-2">
              <IssueMeta issue={issue} project={project} properties={metaProperties} />
            </span>
          </div>
        </>
      )}
    </div>
  );
}

function CardQuickMenu({ issue, project }: { issue: Issue; project: ProjectContext }) {
  const { t } = useTranslation('issues');
  const queryClient = useQueryClient();
  const invalidate = useInvalidateIssue();
  const update = useMutation({
    mutationFn: (patch: UpdateIssueInput) =>
      api<Issue>(`/issues/${issue.key}`, { method: 'PATCH', body: patch }),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: ['view-run', project.project.key] });
      queryClient.setQueriesData<ViewResult>({ queryKey: ['view-run', project.project.key] }, (current) =>
        current
          ? {
              ...current,
              issues: current.issues.map((i) => (i.id === issue.id ? { ...i, ...patch } : i)),
            }
          : current,
      );
    },
    onSettled: () => invalidate(project.project.key, issue.key),
  });
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const people = project.people.filter(
    (p) => p.isActive && p.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const itemClass = 'flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent';
  const section = 'px-2 pb-0.5 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground';
  return (
    <div
      className={cn(
        'absolute right-2 top-2 z-10 transition-opacity',
        open ? 'opacity-100' : 'opacity-0 focus-within:opacity-100 group-hover/card:opacity-100',
      )}
    >
      <Menu
        open={open}
        onOpenChange={setOpen}
        label={t('quickActions')}
        align="end"
        triggerClassName="flex size-6 cursor-pointer items-center justify-center rounded-md border bg-card text-muted-foreground shadow-sm hover:text-foreground"
        panelClassName="grid max-h-80 w-52 gap-0.5 overflow-y-auto rounded-md border bg-card p-1.5 shadow-pop"
        display={<MoreHorizontal className="size-3.5" />}
      >
        <div className={section}>{t('fields.status')}</div>
        {project.statuses.map((s) => (
          <MenuItem key={s.id} onClick={() => update.mutate({ statusId: s.id })} className={itemClass}>
            <StatusProgress category={s.category} color={s.color} />
            <span className="flex-1 truncate">{s.name}</span>
            {s.id === issue.statusId && <Check className="size-3.5 text-muted-foreground" />}
          </MenuItem>
        ))}
        <div className="my-1 border-t" />
        <div className={section}>{t('fields.assignee')}</div>
        {project.people.filter((p) => p.isActive).length > 8 && (
          <Input
            data-autofocus
            className="mb-1 h-7"
            placeholder={t('fields.assignee')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        )}
        <MenuItem onClick={() => update.mutate({ assigneeId: null })} className={itemClass}>
          <span className="size-5 rounded-full border border-dashed" />
          <span className="flex-1 truncate text-muted-foreground">{t('unassigned')}</span>
          {!issue.assigneeId && <Check className="size-3.5 text-muted-foreground" />}
        </MenuItem>
        {people.map((p) => (
          <MenuItem key={p.id} onClick={() => update.mutate({ assigneeId: p.id })} className={itemClass}>
            <Avatar id={p.id} name={p.name} className="size-5" />
            <span className="flex-1 truncate">{p.name}</span>
            {p.id === issue.assigneeId && <Check className="size-3.5 text-muted-foreground" />}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}
