import type { ProjectDetails } from '@app/shared';
import { useSuspenseQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { projectQuery } from '@/lib/queries.ts';

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((item) => [item.id, item]));

export type ProjectContext = ProjectDetails & {
  statusById: Map<string, ProjectDetails['statuses'][number]>;
  typeById: Map<string, ProjectDetails['issueTypes'][number]>;
  labelById: Map<string, ProjectDetails['labels'][number]>;
  personById: Map<string, ProjectDetails['people'][number]>;
  sprintById: Map<string, ProjectDetails['sprints'][number]>;
  fieldById: Map<string, ProjectDetails['fields'][number]>;
  canWrite: boolean;
  canManage: boolean;
  archived: boolean;
  /** Issue types available for new issues (epics hidden when the feature is off). */
  visibleTypes: ProjectDetails['issueTypes'];
};

export function projectCanWrite(project: { myRole: string; archivedAt: string | null }) {
  return project.myRole !== 'viewer' && !project.archivedAt;
}

export function useProject(key: string): ProjectContext {
  const { data } = useSuspenseQuery(projectQuery(key));
  const { t } = useTranslation('issues');
  const deletedUserName = t('deletedUser');
  return useMemo(() => {
    const people = data.people.map((person) =>
      person.deleted ? { ...person, name: deletedUserName } : person,
    );
    return {
      ...data,
      people,
      statusById: byId(data.statuses),
      typeById: byId(data.issueTypes),
      labelById: byId(data.labels),
      personById: byId(people),
      sprintById: byId(data.sprints),
      fieldById: byId(data.fields),
      canWrite: projectCanWrite(data.project),
      canManage: data.project.myRole === 'admin',
      archived: Boolean(data.project.archivedAt),
      visibleTypes: data.issueTypes.filter((t) => data.project.features.epics || t.level !== 'epic'),
    };
  }, [data, deletedUserName]);
}
