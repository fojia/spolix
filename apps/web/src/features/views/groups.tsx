import {
  customFieldIdOf,
  isCustomFieldRef,
  type CustomFieldOption,
  type GroupField,
  type Issue,
  type Priority,
  type UpdateIssueInput,
  type ViewGroup,
} from '@app/shared';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { Avatar } from '@/components/avatar.tsx';
import { PriorityIcon, StatusProgress, TypeIcon } from '@/components/issue-icons.tsx';
import type { ProjectContext } from '../projects/use-project.ts';

/** Patch applied to an issue dropped into a group. Custom fields aren't drag targets. */
export function patchForGroup(groupBy: string, value: string | null): UpdateIssueInput {
  if (isCustomFieldRef(groupBy)) return {};
  switch (groupBy as GroupField) {
    case 'status':
      return { statusId: value! };
    case 'assignee':
      return { assigneeId: value };
    case 'priority':
      return { priority: (value ?? 'none') as Priority };
    case 'type':
      return { typeId: value! };
    case 'parent':
      return { parentId: value };
    case 'sprint':
      return { sprintId: value };
    default:
      return {};
  }
}

export function GroupTitle({
  groupBy,
  group,
  project,
  issuesById,
  t,
}: {
  groupBy: string;
  group: ViewGroup;
  project: ProjectContext;
  issuesById: Map<string, Issue>;
  t: TFunction<'issues'>;
}): ReactNode {
  const value = group.value;
  if (isCustomFieldRef(groupBy)) {
    const field = project.fieldById.get(customFieldIdOf(groupBy));
    if (!field) return value ?? t('none');
    const option = field.options?.find((o: CustomFieldOption) => o.id === value);
    return (
      <span className="flex items-center gap-2">
        <span className="text-muted-foreground">{field.name}:</span>
        {option?.name ?? value ?? t('none')}
      </span>
    );
  }
  switch (groupBy as GroupField) {
    case 'status': {
      const status = value ? project.statusById.get(value) : null;
      return (
        <span className="flex items-center gap-2">
          {status && <StatusProgress category={status.category} color={status.color} />}
          {status?.name ?? t('none')}
        </span>
      );
    }
    case 'assignee': {
      const person = value ? project.personById.get(value) : null;
      if (!value) return t('unassigned');
      return (
        <span className="flex items-center gap-2">
          <Avatar id={value} name={person?.name ?? '?'} />
          {person?.name ?? t('unknownUser')}
        </span>
      );
    }
    case 'priority':
      return (
        <span className="flex items-center gap-2">
          <PriorityIcon priority={(value ?? 'none') as Priority} />
          {t(`priority.${(value ?? 'none') as Priority}`)}
        </span>
      );
    case 'type': {
      const type = value ? project.typeById.get(value) : null;
      return (
        <span className="flex items-center gap-2">
          {type && <TypeIcon icon={type.icon} />}
          {type?.name ?? t('none')}
        </span>
      );
    }
    case 'parent': {
      if (!value) return t('noParent');
      const parent = issuesById.get(value);
      return parent ? `${parent.key} ${parent.title}` : t('fields.parent');
    }
    case 'sprint':
      return value ? (project.sprintById.get(value)?.name ?? t('fields.sprint')) : t('backlog');
  }
}
