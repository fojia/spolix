import { type CustomField, type IssueDetails, PRIORITIES, type UpdateIssueInput } from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ChevronDown, Gauge, IterationCcw, Layers, Plus } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/avatar.tsx';
import { LabelChip, PriorityIcon, StatusProgress, TypeIcon } from '@/components/issue-icons.tsx';
import { Input, Select } from '@/components/ui/input.tsx';
import { Menu, MenuItem } from '@/components/ui/menu.tsx';
import { api } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { LABEL_COLORS } from '@/lib/label-colors.ts';
import { viewResultQuery } from '@/lib/queries.ts';
import { cn } from '@/lib/utils.ts';
import { customValueText, isOverdue } from '../views/issue-items.tsx';
import type { ProjectContext } from '../projects/use-project.ts';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const compact = 'h-8 w-full';

/** `row`: full-width field in the inspector; `chip`: compact trigger in the inline properties bar. */
type Variant = 'row' | 'chip';

const TRIGGER: Record<Variant, string> = {
  row: 'flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2 text-sm',
  chip: 'flex h-7 min-w-0 max-w-72 cursor-pointer items-center gap-1.5 rounded-md border border-transparent px-2 text-sm hover:border-border hover:bg-muted aria-expanded:border-border aria-expanded:bg-muted',
};

function Picker({
  variant = 'row',
  label,
  valueText,
  disabled,
  display,
  defaultOpen,
  panelClassName = 'grid max-h-72 w-60 gap-0.5 overflow-y-auto rounded-md border bg-card p-1 shadow-pop',
  children,
}: {
  variant?: Variant;
  label: string;
  valueText: string;
  disabled?: boolean;
  display: ReactNode;
  defaultOpen?: boolean;
  panelClassName?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      label={`${label}: ${valueText}`}
      disabled={disabled}
      triggerClassName={TRIGGER[variant]}
      panelClassName={panelClassName}
      display={
        <>
          {display}
          {variant === 'row' && (
            <ChevronDown
              className={cn(
                'ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform',
                open && 'rotate-180',
              )}
            />
          )}
        </>
      }
    >
      {children}
    </Menu>
  );
}

/** Menu panel hosting a form control (date, number, custom field) rather than a list of options. */
const EDITOR_PANEL = 'grid w-64 gap-2 rounded-md border bg-card p-2 shadow-pop';

function PickOption({
  selected,
  onPick,
  children,
}: {
  selected?: boolean;
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <MenuItem
      selected={selected}
      onClick={onPick}
      className={cn(
        'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent',
        selected && 'bg-accent/60',
      )}
    >
      {children}
    </MenuItem>
  );
}

/** Number input that commits on blur, Enter and unmount (e.g. when its menu panel closes). */
function EstimateInput({
  value,
  disabled,
  onCommit,
  className,
}: {
  value: number | null;
  disabled: boolean;
  onCommit: (value: number | null) => void;
  className?: string;
}) {
  const { t } = useTranslation('issues');
  const [draft, setDraft] = useState(value?.toString() ?? '');
  const [source, setSource] = useState(value);
  if (source !== value) {
    setSource(value);
    setDraft(value?.toString() ?? '');
  }
  const latest = useRef({ draft, value, onCommit });
  // Last committed value, so an unmount right after a blur commit doesn't send it twice.
  const committed = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    latest.current = { draft, value, onCommit };
  });
  useEffect(
    () => () => {
      const { draft: pending, value: current, onCommit: commitLatest } = latest.current;
      const next = pending === '' ? null : Number.parseInt(pending, 10);
      if (next !== current && next !== committed.current) commitLatest(next);
    },
    [],
  );
  const commit = () => {
    const next = draft === '' ? null : Number.parseInt(draft, 10);
    if (next !== value && next !== committed.current) {
      committed.current = next;
      onCommit(next);
    }
  };
  return (
    <Input
      aria-label={t('fields.estimate')}
      data-autofocus
      className={className}
      type="number"
      min={0}
      max={1000}
      step={1}
      disabled={disabled}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
      }}
    />
  );
}

type Property = {
  id: string;
  label: string;
  /** Has a value; unset optional properties are hidden from the chips bar. */
  isSet: boolean;
  /** Offered by "+ Property" while unset. */
  optional?: boolean;
  /** Shown only in the inspector. */
  inspectorOnly?: boolean;
  render: (variant: Variant, defaultOpen?: boolean) => ReactNode;
};

/** Single source of the issue property editors, rendered as inspector rows or as chips. */
function useIssueProperties(
  details: IssueDetails,
  project: ProjectContext,
  onChange: (patch: UpdateIssueInput) => void,
): Property[] {
  const { t } = useTranslation('issues');
  const fmt = useFormatters();
  const { issue } = details;
  const type = project.typeById.get(issue.typeId);
  const status = project.statusById.get(issue.statusId);
  const assignee = issue.assigneeId ? project.personById.get(issue.assigneeId) : null;
  const level = type?.level ?? 'standard';
  const disabled = !project.canWrite;
  const features = project.project.features;
  const reporter = issue.reporterId ? project.personById.get(issue.reporterId) : null;
  const overdue = isOverdue(issue, project);
  const sprint = issue.sprintId ? project.sprintById.get(issue.sprintId) : null;
  const hasEpic = features.epics && level === 'standard';

  const epics = useQuery({
    ...viewResultQuery(project.project.key, {
      filter: { field: 'level', op: 'eq', value: 'epic' },
      sort: [{ field: 'rank', dir: 'asc' }],
    }),
    enabled: hasEpic,
  });
  const epic = issue.parentId
    ? (epics.data?.issues.find((e) => e.id === issue.parentId) ??
      (details.parent?.id === issue.parentId ? details.parent : null))
    : null;

  const muted = (text: string) => <span className="truncate text-muted-foreground">{text}</span>;
  const list: (Property | false)[] = [
    {
      id: 'type',
      label: t('fields.type'),
      isSet: true,
      render: (variant, defaultOpen) => (
        <Picker
          variant={variant}
          defaultOpen={defaultOpen}
          label={t('fields.type')}
          valueText={type?.name ?? '—'}
          disabled={disabled}
          display={
            type ? (
              <>
                <TypeIcon icon={type.icon} className="size-3.5" />
                <span className="truncate">{type.name}</span>
              </>
            ) : (
              '—'
            )
          }
        >
          {project.visibleTypes
            .filter((ty) => (level === 'subtask') === (ty.level === 'subtask'))
            .map((ty) => (
              <PickOption
                key={ty.id}
                selected={ty.id === issue.typeId}
                onPick={() => onChange({ typeId: ty.id })}
              >
                <TypeIcon icon={ty.icon} className="size-3.5" />
                <span className="flex-1 truncate">{ty.name}</span>
              </PickOption>
            ))}
        </Picker>
      ),
    },
    {
      id: 'status',
      label: t('fields.status'),
      isSet: true,
      render: (variant, defaultOpen) => (
        <Picker
          variant={variant}
          defaultOpen={defaultOpen}
          label={t('fields.status')}
          valueText={status?.name ?? '—'}
          disabled={disabled}
          display={
            status ? (
              <>
                <StatusProgress category={status.category} color={status.color} />
                <span className="truncate">{status.name}</span>
              </>
            ) : (
              '—'
            )
          }
        >
          {project.statuses.map((s) => (
            <PickOption
              key={s.id}
              selected={s.id === issue.statusId}
              onPick={() => onChange({ statusId: s.id })}
            >
              <StatusProgress category={s.category} color={s.color} />
              <span className="flex-1 truncate">{s.name}</span>
            </PickOption>
          ))}
        </Picker>
      ),
    },
    {
      id: 'priority',
      label: t('fields.priority'),
      isSet: true,
      render: (variant, defaultOpen) => (
        <Picker
          variant={variant}
          defaultOpen={defaultOpen}
          label={t('fields.priority')}
          valueText={t(`priority.${issue.priority}`)}
          disabled={disabled}
          display={
            <>
              <PriorityIcon priority={issue.priority} className="size-3.5" />
              {variant === 'chip' && issue.priority === 'none' ? (
                muted(t('fields.priority'))
              ) : (
                <span className="truncate">{t(`priority.${issue.priority}`)}</span>
              )}
            </>
          }
        >
          {[...PRIORITIES].reverse().map((p) => (
            <PickOption key={p} selected={p === issue.priority} onPick={() => onChange({ priority: p })}>
              <PriorityIcon priority={p} className="size-3.5" />
              <span className="flex-1 truncate">{t(`priority.${p}`)}</span>
            </PickOption>
          ))}
        </Picker>
      ),
    },
    {
      id: 'assignee',
      label: t('fields.assignee'),
      isSet: true,
      render: (variant, defaultOpen) => (
        <Picker
          variant={variant}
          defaultOpen={defaultOpen}
          label={t('fields.assignee')}
          valueText={assignee?.name ?? t('unassigned')}
          disabled={disabled}
          display={
            assignee ? (
              <>
                <Avatar
                  id={assignee.id}
                  name={assignee.name}
                  className={variant === 'chip' ? 'size-4 text-[8px]' : 'size-5'}
                />
                <span className="truncate">{assignee.name}</span>
              </>
            ) : variant === 'chip' ? (
              <>
                <span className="size-4 shrink-0 rounded-full border border-dashed border-muted-foreground/60" />
                {muted(t('fields.assignee'))}
              </>
            ) : (
              muted(t('unassigned'))
            )
          }
        >
          <PickOption selected={!issue.assigneeId} onPick={() => onChange({ assigneeId: null })}>
            <span className="size-5 rounded-full border border-dashed" />
            <span className="flex-1 truncate text-muted-foreground">{t('unassigned')}</span>
          </PickOption>
          {project.people
            .filter((p) => p.isActive || p.id === issue.assigneeId)
            .map((p) => (
              <PickOption
                key={p.id}
                selected={p.id === issue.assigneeId}
                onPick={() => onChange({ assigneeId: p.id })}
              >
                <Avatar id={p.id} name={p.name} className="size-5" />
                <span className="flex-1 truncate">{p.name}</span>
              </PickOption>
            ))}
        </Picker>
      ),
    },
    features.sprints &&
      level === 'standard' && {
        id: 'sprint',
        label: t('fields.sprint'),
        isSet: true,
        render: (variant, defaultOpen) => (
          <Picker
            variant={variant}
            defaultOpen={defaultOpen}
            label={t('fields.sprint')}
            valueText={issue.sprintId ? (sprint?.name ?? '—') : t('backlog')}
            disabled={disabled}
            display={
              <>
                {variant === 'chip' && <IterationCcw className="size-3.5 shrink-0 text-muted-foreground" />}
                {issue.sprintId ? (
                  <span className="truncate">{sprint?.name ?? '—'}</span>
                ) : (
                  muted(t('backlog'))
                )}
              </>
            }
          >
            <PickOption selected={!issue.sprintId} onPick={() => onChange({ sprintId: null })}>
              <span className="flex-1 truncate text-muted-foreground">{t('backlog')}</span>
            </PickOption>
            {project.sprints.map((s) => (
              <PickOption
                key={s.id}
                selected={s.id === issue.sprintId}
                onPick={() => onChange({ sprintId: s.id })}
              >
                <span className="flex-1 truncate">{s.name}</span>
              </PickOption>
            ))}
          </Picker>
        ),
      },
    features.estimates &&
      level !== 'epic' && {
        id: 'estimate',
        label: t('fields.estimate'),
        isSet: issue.estimate !== null,
        optional: true,
        render: (variant, defaultOpen) => {
          const input = (
            <EstimateInput
              value={issue.estimate}
              disabled={disabled}
              className={compact}
              onCommit={(estimate) => onChange({ estimate })}
            />
          );
          if (variant === 'row') return input;
          return (
            <Picker
              variant="chip"
              defaultOpen={defaultOpen}
              label={t('fields.estimate')}
              valueText={issue.estimate === null ? '—' : String(issue.estimate)}
              disabled={disabled}
              panelClassName={EDITOR_PANEL}
              display={
                <>
                  <Gauge className="size-3.5 shrink-0 text-muted-foreground" />
                  {issue.estimate === null ? (
                    muted(t('fields.estimate'))
                  ) : (
                    <span className="truncate">{t('points', { count: issue.estimate })}</span>
                  )}
                </>
              }
            >
              {input}
            </Picker>
          );
        },
      },
    {
      id: 'dueDate',
      label: t('fields.dueDate'),
      isSet: issue.dueDate !== null,
      optional: true,
      render: (variant, defaultOpen) => {
        const input = (
          <Input
            aria-label={t('fields.dueDate')}
            data-autofocus
            className={cn(compact, overdue && 'font-medium text-destructive')}
            type="date"
            disabled={disabled}
            value={issue.dueDate ?? ''}
            onChange={(e) => onChange({ dueDate: e.target.value || null })}
          />
        );
        if (variant === 'row') return input;
        return (
          <Picker
            variant="chip"
            defaultOpen={defaultOpen}
            label={t('fields.dueDate')}
            valueText={issue.dueDate ? fmt.date(issue.dueDate) : '—'}
            disabled={disabled}
            panelClassName={EDITOR_PANEL}
            display={
              <span
                className={cn('flex min-w-0 items-center gap-1.5', overdue && 'font-medium text-destructive')}
              >
                <CalendarDays className={cn('size-3.5 shrink-0', !overdue && 'text-muted-foreground')} />
                {issue.dueDate ? (
                  <span className="truncate">{fmt.shortDate(issue.dueDate)}</span>
                ) : (
                  muted(t('fields.dueDate'))
                )}
              </span>
            }
          >
            {input}
          </Picker>
        );
      },
    },
    hasEpic && {
      id: 'epic',
      label: t('fields.epic'),
      isSet: issue.parentId !== null,
      optional: true,
      render: (variant, defaultOpen) => (
        <Picker
          variant={variant}
          defaultOpen={defaultOpen}
          label={t('fields.epic')}
          valueText={epic ? `${epic.key} ${epic.title}` : t('none')}
          disabled={disabled}
          display={
            <>
              {variant === 'chip' && <Layers className="size-3.5 shrink-0 text-muted-foreground" />}
              {epic ? (
                <span className="truncate">
                  <span className="font-mono text-xs text-muted-foreground">{epic.key}</span> {epic.title}
                </span>
              ) : (
                muted(variant === 'chip' ? t('fields.epic') : t('none'))
              )}
            </>
          }
        >
          <PickOption selected={!issue.parentId} onPick={() => onChange({ parentId: null })}>
            <span className="flex-1 truncate text-muted-foreground">{t('none')}</span>
          </PickOption>
          {epics.data?.issues.map((e) => (
            <PickOption
              key={e.id}
              selected={e.id === issue.parentId}
              onPick={() => onChange({ parentId: e.id })}
            >
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{e.key}</span>
              <span className="flex-1 truncate">{e.title}</span>
            </PickOption>
          ))}
        </Picker>
      ),
    },
    {
      id: 'labels',
      label: t('fields.labels'),
      isSet: issue.labelIds.length > 0,
      optional: true,
      render: (variant, defaultOpen) => (
        <LabelPicker
          variant={variant}
          defaultOpen={defaultOpen}
          project={project}
          selected={issue.labelIds}
          disabled={disabled}
          onChange={(labelIds) => onChange({ labelIds })}
        />
      ),
    },
    ...project.fields.map((field): Property => {
      const value = issue.customValues?.[field.id];
      const text = customValueText(field, value);
      return {
        id: `cf:${field.id}`,
        label: field.name,
        isSet: text !== null,
        optional: true,
        render: (variant, defaultOpen) => {
          const editor = (
            <CustomFieldEditor
              field={field}
              value={value}
              disabled={disabled}
              onChange={(next) => onChange({ customValues: { [field.id]: next } })}
            />
          );
          if (variant === 'row') return editor;
          return (
            <Picker
              variant="chip"
              defaultOpen={defaultOpen}
              label={field.name}
              valueText={text ?? '—'}
              disabled={disabled}
              panelClassName={EDITOR_PANEL}
              display={
                <span className="truncate">
                  <span className="text-muted-foreground">{field.name}:</span> {text ?? '—'}
                </span>
              }
            >
              {editor}
            </Picker>
          );
        },
      };
    }),
    {
      id: 'reporter',
      label: t('fields.reporter'),
      isSet: true,
      inspectorOnly: true,
      render: () => <span>{reporter?.name ?? t('unknownUser')}</span>,
    },
    {
      id: 'createdAt',
      label: t('fields.createdAt'),
      isSet: true,
      inspectorOnly: true,
      render: () => <span title={fmt.dateTime(issue.createdAt)}>{fmt.date(issue.createdAt)}</span>,
    },
    {
      id: 'updatedAt',
      label: t('fields.updatedAt'),
      isSet: true,
      inspectorOnly: true,
      render: () => <span title={fmt.dateTime(issue.updatedAt)}>{fmt.ago(issue.updatedAt)}</span>,
    },
  ];
  return list.filter((p): p is Property => Boolean(p));
}

const CHIP_ORDER = [
  'type',
  'status',
  'assignee',
  'priority',
  'sprint',
  'estimate',
  'dueDate',
  'epic',
  'labels',
];
const chipRank = (id: string) => {
  const index = CHIP_ORDER.indexOf(id);
  return index < 0 ? CHIP_ORDER.length : index;
};

/** Full property list (inspector panel). */
export function IssueProperties({
  details,
  project,
  onChange,
  children,
}: {
  details: IssueDetails;
  project: ProjectContext;
  onChange: (patch: UpdateIssueInput) => void;
  /** Extra rows appended to the grid (watchers). */
  children?: ReactNode;
}) {
  const properties = useIssueProperties(details, project, onChange);
  return (
    <div className="grid content-start gap-3 md:grid-cols-2 md:gap-x-8">
      {properties.map((p) => (
        <Row key={p.id} label={p.label}>
          {p.render('row')}
        </Row>
      ))}
      {children}
    </div>
  );
}

/** Inline properties bar under the issue title. */
export function IssuePropertyChips({
  details,
  project,
  onChange,
}: {
  details: IssueDetails;
  project: ProjectContext;
  onChange: (patch: UpdateIssueInput) => void;
}) {
  const { t } = useTranslation('issues');
  const properties = useIssueProperties(details, project, onChange);
  // An unset optional property picked from "+ Property" is shown (with its editor open).
  const [revealed, setRevealed] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const chips = properties
    .filter((p) => !p.inspectorOnly && (!p.optional || p.isSet || p.id === revealed))
    .sort((a, b) => chipRank(a.id) - chipRank(b.id));
  const addable = properties.filter((p) => p.optional && !p.isSet && p.id !== revealed);
  return (
    <div className="-mx-2 flex flex-wrap items-center gap-0.5" data-issue-properties>
      {chips.map((p) => (
        <Fragment key={p.id}>{p.render('chip', p.id === revealed)}</Fragment>
      ))}
      {project.canWrite && addable.length > 0 && (
        <Menu
          open={addOpen}
          onOpenChange={setAddOpen}
          label={t('addPropertyMenu')}
          triggerClassName={cn(TRIGGER.chip, 'text-muted-foreground')}
          panelClassName="grid max-h-72 w-56 gap-0.5 overflow-y-auto rounded-md border bg-card p-1 shadow-pop"
          display={
            <>
              <Plus className="size-3.5 shrink-0" />
              {t('addProperty')}
            </>
          }
        >
          {addable.map((p) => (
            <PickOption key={p.id} onPick={() => setRevealed(p.id)}>
              <span className="flex-1 truncate">{p.label}</span>
            </PickOption>
          ))}
        </Menu>
      )}
    </div>
  );
}

function LabelPicker({
  variant,
  defaultOpen,
  project,
  selected,
  disabled,
  onChange,
}: {
  variant: Variant;
  defaultOpen?: boolean;
  project: ProjectContext;
  selected: string[];
  disabled: boolean;
  onChange: (labelIds: string[]) => void;
}) {
  const { t } = useTranslation('projects');
  const { t: ti } = useTranslation('issues');
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: (labelName: string) =>
      api<{ id: string }>(`/projects/${project.project.key}/labels`, {
        method: 'POST',
        body: { name: labelName, color: LABEL_COLORS[project.labels.length % LABEL_COLORS.length] },
      }),
    onSuccess: async (label) => {
      setName('');
      await queryClient.invalidateQueries({ queryKey: ['project', project.project.key] });
      onChange([...selected, label.id]);
    },
  });
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((l) => l !== id) : [...selected, id]);
  const chosen = selected.map((id) => project.labelById.get(id)).filter((l) => l !== undefined);

  return (
    <Picker
      variant={variant}
      defaultOpen={defaultOpen}
      label={ti('fields.labels')}
      valueText={chosen.length ? chosen.map((l) => l.name).join(', ') : '—'}
      disabled={disabled}
      panelClassName={EDITOR_PANEL}
      display={
        <span className="flex min-w-0 flex-wrap items-center gap-1">
          {chosen.length === 0 && variant === 'row' && <span className="text-muted-foreground">—</span>}
          {chosen.map((label) => (
            <LabelChip key={label.id} name={label.name} color={label.color} />
          ))}
          {variant === 'chip' && (
            <Plus className="size-3.5 shrink-0 text-muted-foreground" aria-label={ti('addLabel')} />
          )}
        </span>
      }
    >
      {project.labels.map((label) => (
        <label key={label.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={selected.includes(label.id)} onChange={() => toggle(label.id)} />
          <LabelChip name={label.name} color={label.color} />
        </label>
      ))}
      <form
        className="flex gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate(name.trim());
        }}
      >
        <Input
          data-autofocus
          className="h-7"
          value={name}
          maxLength={60}
          placeholder={t('settings.labels')}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="rounded border px-2" aria-label={t('config.add')}>
          <Plus className="size-3" />
        </button>
      </form>
    </Picker>
  );
}

function CustomFieldEditor({
  field,
  value,
  disabled,
  onChange,
}: {
  field: CustomField;
  value: unknown;
  disabled: boolean;
  onChange: (value: string | number | boolean | string[] | null) => void;
}) {
  const { t } = useTranslation('projects');
  const compactInput = 'h-8 w-full';
  switch (field.type) {
    case 'text':
      return (
        <Input
          aria-label={field.name}
          data-autofocus
          className={compactInput}
          disabled={disabled}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value || null)}
        />
      );
    case 'number':
      return (
        <Input
          aria-label={field.name}
          data-autofocus
          className={compactInput}
          type="number"
          step="any"
          disabled={disabled}
          value={typeof value === 'number' ? value : ''}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        />
      );
    case 'checkbox':
      return (
        <input
          aria-label={field.name}
          data-autofocus
          type="checkbox"
          className="size-4"
          disabled={disabled}
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
      );
    case 'date':
      return (
        <Input
          aria-label={field.name}
          data-autofocus
          className={compactInput}
          type="date"
          disabled={disabled}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value || null)}
        />
      );
    case 'select':
      return (
        <Select
          aria-label={field.name}
          data-autofocus
          className={compactInput}
          disabled={disabled}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">—</option>
          {(field.options ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      );
    case 'multi_select': {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      const toggle = (id: string) =>
        onChange(selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id]);
      return (
        <details className="group relative">
          <summary className="flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-1 rounded-md border px-2 py-1">
            {selected.length === 0 && <span className="text-muted-foreground">—</span>}
            {selected.map((id) => {
              const option = field.options?.find((o) => o.id === id);
              return option ? (
                <span key={id} className="rounded bg-muted px-1.5 text-xs">
                  {option.name}
                </span>
              ) : null;
            })}
          </summary>
          {!disabled && (
            <div className="absolute z-10 mt-1 grid w-full gap-1 rounded-md border bg-card p-2 shadow-md">
              {(field.options ?? []).map((o) => (
                <label key={o.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={selected.includes(o.id)} onChange={() => toggle(o.id)} />
                  {o.name}
                </label>
              ))}
              {selected.length > 0 && (
                <button
                  type="button"
                  className="text-left text-xs text-muted-foreground"
                  onClick={() => onChange(null)}
                >
                  {t('config.clear')}
                </button>
              )}
            </div>
          )}
        </details>
      );
    }
  }
}
