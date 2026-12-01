import {
  customFieldIdOf,
  isCustomFieldRef,
  type CustomFieldType,
  type FilterCondition,
  PRIORITIES,
  STATUS_CATEGORIES,
} from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button.tsx';
import { Input, Select } from '@/components/ui/input.tsx';
import { viewResultQuery } from '@/lib/queries.ts';
import type { ProjectContext } from '../projects/use-project.ts';

export const BUILDER_FIELDS = [
  'status',
  'statusCategory',
  'type',
  'assignee',
  'reporter',
  'priority',
  'label',
  'sprint',
  'parent',
  'dueDate',
  'createdAt',
  'estimate',
  'text',
] as const;
type BuilderField = (typeof BUILDER_FIELDS)[number];
type Op = FilterCondition['op'];
const FIELD_OPS: Record<BuilderField, readonly Op[]> = {
  status: ['eq', 'neq'],
  statusCategory: ['eq', 'neq'],
  type: ['eq', 'neq'],
  assignee: ['eq', 'neq', 'isEmpty', 'isNotEmpty'],
  reporter: ['eq', 'neq'],
  priority: ['eq', 'neq'],
  label: ['eq', 'neq', 'isEmpty', 'isNotEmpty'],
  sprint: ['eq', 'neq', 'isEmpty', 'isNotEmpty'],
  parent: ['eq', 'neq', 'isEmpty', 'isNotEmpty'],
  dueDate: ['lt', 'gt', 'isEmpty', 'isNotEmpty'],
  createdAt: ['lt', 'gt'],
  estimate: ['eq', 'neq', 'lt', 'gt', 'isEmpty', 'isNotEmpty'],
  text: ['contains'],
};
const CF_OPS: Record<CustomFieldType, readonly string[]> = {
  text: ['contains', 'isEmpty', 'isNotEmpty'],
  number: ['eq', 'neq', 'lt', 'gt', 'isEmpty', 'isNotEmpty'],
  date: ['eq', 'neq', 'lt', 'gt', 'isEmpty', 'isNotEmpty'],
  select: ['eq', 'neq', 'isEmpty', 'isNotEmpty'],
  multi_select: ['eq', 'neq', 'isEmpty', 'isNotEmpty'],
  checkbox: ['eq', 'neq', 'isEmpty', 'isNotEmpty'],
};

function cfType(field: string, project: ProjectContext): CustomFieldType | null {
  if (!isCustomFieldRef(field)) return null;
  return project.fieldById.get(customFieldIdOf(field))?.type ?? null;
}

function opsFor(field: string, project: ProjectContext) {
  const type = cfType(field, project);
  if (type) return CF_OPS[type];
  return FIELD_OPS[field as BuilderField];
}

const DATE_PRESETS = ['0d', '-7d', '-30d', '+7d'] as const;

function useOptions(project: ProjectContext) {
  const { t } = useTranslation('issues');
  const { t: tp } = useTranslation('projects');
  const { t: tv } = useTranslation('views');
  const epics = useQuery({
    ...viewResultQuery(project.project.key, {
      filter: { field: 'level', op: 'eq', value: 'epic' },
      sort: [{ field: 'rank', dir: 'asc' }],
    }),
    enabled: project.project.features.epics,
  });
  return (field: string): { value: string; label: string }[] => {
    const type = cfType(field, project);
    if (type) {
      const cf = project.fieldById.get(customFieldIdOf(field))!;
      if (type === 'checkbox')
        return [
          { value: 'true', label: t('yes') },
          { value: 'false', label: t('no') },
        ];
      if (type === 'select' || type === 'multi_select')
        return (cf.options ?? []).map((o) => ({ value: o.id, label: o.name }));
      return [];
    }
    switch (field as BuilderField) {
      case 'status':
        return project.statuses.map((s) => ({ value: s.id, label: s.name }));
      case 'statusCategory':
        return STATUS_CATEGORIES.map((c) => ({ value: c, label: tp(`categories.${c}`) }));
      case 'type':
        return project.visibleTypes.map((ty) => ({ value: ty.id, label: ty.name }));
      case 'assignee':
      case 'reporter':
        return [
          { value: '@me', label: tv('me') },
          ...project.people.map((p) => ({ value: p.id, label: p.name })),
        ];
      case 'priority':
        return [...PRIORITIES].reverse().map((p) => ({ value: p, label: t(`priority.${p}`) }));
      case 'label':
        return project.labels.map((l) => ({ value: l.id, label: l.name }));
      case 'sprint':
        return [
          { value: '@active', label: tv('activeSprint') },
          ...project.sprints.map((s) => ({ value: s.id, label: s.name })),
        ];
      case 'parent':
        return (epics.data?.issues ?? []).map((e) => ({
          value: e.id,
          label: `${e.key} ${e.title}`,
        }));
      case 'text':
      case 'dueDate':
      case 'createdAt':
      case 'estimate':
        return [];
    }
  };
}

export function useConditionLabel(project: ProjectContext) {
  const { t } = useTranslation('views');
  const options = useOptions(project);
  return (condition: FilterCondition): string => {
    const field = isCustomFieldRef(condition.field)
      ? (project.fieldById.get(customFieldIdOf(condition.field))?.name ?? condition.field)
      : t(`filterFields.${condition.field as BuilderField}`);
    const op = t(`ops.${condition.op}`);
    if (condition.op === 'isEmpty' || condition.op === 'isNotEmpty') return `${field} ${op}`;
    const raw = String(condition.value ?? '');
    const preset =
      condition.field === 'dueDate' || condition.field === 'createdAt'
        ? DATE_PRESETS.find((p) => p === raw)
        : undefined;
    const value =
      (preset ? t(`datePresets.${preset}`) : options(condition.field).find((o) => o.value === raw)?.label) ??
      raw;
    return `${field} ${op} ${value}`;
  };
}

export function FilterBuilder({
  project,
  conditions,
  onChange,
}: {
  project: ProjectContext;
  conditions: FilterCondition[];
  onChange: (conditions: FilterCondition[]) => void;
}) {
  const { t } = useTranslation('views');
  const options = useOptions(project);
  const features = project.project.features;
  const fields = [
    ...BUILDER_FIELDS.filter(
      (f) =>
        (f !== 'sprint' || features.sprints) &&
        (f !== 'parent' || features.epics) &&
        (f !== 'estimate' || features.estimates),
    ),
    ...project.fields.map((f) => `cf:${f.id}`),
  ];
  const fieldLabel = (field: string) =>
    isCustomFieldRef(field)
      ? (project.fieldById.get(customFieldIdOf(field))?.name ?? field)
      : t(`filterFields.${field as BuilderField}`);
  const freeText = (field: string) => {
    const type = cfType(field, project);
    return (
      field === 'text' || field === 'estimate' || type === 'text' || type === 'number' || type === 'date'
    );
  };
  const isDateField = (field: string) => field === 'dueDate' || field === 'createdAt';

  const update = (index: number, next: FilterCondition) =>
    onChange(conditions.map((c, i) => (i === index ? next : c)));
  const defaultFor = (field: string): FilterCondition => ({
    field,
    op: opsFor(field, project)[0] as FilterCondition['op'],
    value: isDateField(field) ? '0d' : freeText(field) ? '' : (options(field)[0]?.value ?? null),
  });

  return (
    <div className="grid gap-2 rounded-md border p-3">
      {conditions.map((condition, index) => {
        const field = condition.field;
        const needsValue = condition.op !== 'isEmpty' && condition.op !== 'isNotEmpty';
        return (
          <div key={index} className="flex flex-wrap items-center gap-2" data-filter-row={index}>
            <Select
              aria-label={t('filter')}
              className="h-8 w-44"
              value={field}
              onChange={(e) => update(index, defaultFor(e.target.value))}
            >
              {fields.map((f) => (
                <option key={f} value={f}>
                  {fieldLabel(f)}
                </option>
              ))}
            </Select>
            <Select
              aria-label={t('filter')}
              className="h-8 w-36"
              value={condition.op}
              onChange={(e) => update(index, { ...condition, op: e.target.value as FilterCondition['op'] })}
            >
              {opsFor(field, project).map((op) => (
                <option key={op} value={op}>
                  {t(`ops.${op as FilterCondition['op']}`)}
                </option>
              ))}
            </Select>
            {needsValue &&
              (isDateField(field) ? (
                <DateValueEditor
                  value={String(condition.value ?? '')}
                  onChange={(value) => update(index, { ...condition, value })}
                />
              ) : freeText(field) ? (
                <Input
                  type={field === 'estimate' ? 'number' : undefined}
                  className="h-8 w-56"
                  value={String(condition.value ?? '')}
                  onChange={(e) => update(index, { ...condition, value: e.target.value })}
                />
              ) : (
                <Select
                  aria-label={t('filter')}
                  className="h-8 w-56"
                  value={String(condition.value ?? '')}
                  onChange={(e) => update(index, { ...condition, value: e.target.value })}
                >
                  {options(field).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ))}
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              onClick={() => onChange(conditions.filter((_, i) => i !== index))}
            >
              <X className="size-4" />
            </Button>
          </div>
        );
      })}
      <div>
        <Button variant="ghost" size="sm" onClick={() => onChange([...conditions, defaultFor('assignee')])}>
          <Plus className="size-4" />
          {t('addFilter')}
        </Button>
      </div>
    </div>
  );
}

function DateValueEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation('views');
  const preset = (DATE_PRESETS as readonly string[]).includes(value) ? value : 'custom';
  return (
    <>
      <Select
        aria-label={t('filter')}
        className="h-8 w-40"
        value={preset}
        onChange={(e) => onChange(e.target.value === 'custom' ? '' : e.target.value)}
      >
        {DATE_PRESETS.map((p) => (
          <option key={p} value={p}>
            {t(`datePresets.${p}`)}
          </option>
        ))}
        <option value="custom">{t('datePresets.custom')}</option>
      </Select>
      {preset === 'custom' && (
        <Input type="date" className="h-8 w-40" value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </>
  );
}
