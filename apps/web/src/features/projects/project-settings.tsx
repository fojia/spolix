import {
  type TrashItem,
  type TrashRestoreResult,
  AUTOMATION_SET_FIELDS,
  IMPORT_MAX_CHARS,
  type AutomationAction,
  type AutomationRule,
  ISSUE_LEVELS,
  type IssueLevel,
  PROJECT_ROLES,
  PROJECT_VISIBILITIES,
  type ProjectFeatures,
  type ProjectRole,
  type ProjectVisibility,
  PRIORITIES,
  STATUS_CATEGORIES,
  type StatusCategory,
  WEBHOOK_EVENTS,
  type Webhook,
  type WebhookEvent,
  type WebhookDelivery,
  type UpdateProjectInput,
} from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, CircleDot, FileText, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/avatar.tsx';
import { Field, FormError } from '@/components/form.tsx';
import { LabelChip, StatusProgress, TYPE_ICONS, TypeIcon } from '@/components/issue-icons.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card.tsx';
import { Dialog } from '@/components/ui/dialog.tsx';
import { Input, Select } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { api, ApiError, type ClientErrorCode } from '@/lib/api.ts';
import { LABEL_COLORS } from '@/lib/label-colors.ts';
import { meQuery, usersQuery, webhooksQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { type ProjectContext, useProject } from './use-project.ts';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { useFormatters } from '@/lib/format.ts';

function useProjectMutation<T>(project: ProjectContext, request: (input: T) => [string, string, unknown?]) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: T) => {
      const [method, path, body] = request(input);
      return api(`/projects/${project.project.key}${path}`, { method, body });
    },
    onSettled: () => {
      for (const key of ['project', 'views', 'view-run'])
        void queryClient.invalidateQueries({ queryKey: [key, project.project.key] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">{children}</CardContent>
    </Card>
  );
}

export function ProjectSettingsPage({ projectKey }: { projectKey: string }) {
  const project = useProject(projectKey);
  const { t } = useTranslation('projects');
  useDocumentTitle(t('settings.title'), project.project.name);
  return (
    <div className="grid max-w-3xl gap-6">
      <h2 className="text-lg font-semibold">{t('settings.title')}</h2>
      <GeneralSettings project={project} />
      {project.archived ? (
        <>
          <MemberSettings project={project} />
          <TrashSettings project={project} />
          <DeleteProjectSettings project={project} />
        </>
      ) : (
        <>
          <FeatureSettings project={project} />
          <MemberSettings project={project} />
          <StatusSettings project={project} />
          <TypeSettings project={project} />
          <LabelSettings project={project} />
          <FieldSettings project={project} />
          <AutomationSettings project={project} />
          <WebhookSettings project={project} />
          <ImportSettings project={project} />
          <TrashSettings project={project} />
        </>
      )}
    </div>
  );
}

function GeneralSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const p = project.project;
  const [form, setForm] = useState({
    name: p.name,
    description: p.description ?? '',
    visibility: p.visibility,
    leadId: p.leadId ?? '',
  });
  const update = useProjectMutation<UpdateProjectInput>(project, (input) => ['PATCH', '', input]);
  if (p.archivedAt) {
    return (
      <Section title={t('settings.general')}>
        <FormError>{errorMessage(update.error)}</FormError>
        <div>
          <Button type="button" variant="outline" onClick={() => update.mutate({ archived: false })}>
            {t('settings.unarchive')}
          </Button>
        </div>
      </Section>
    );
  }
  return (
    <Section title={t('settings.general')}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate({
            name: form.name,
            description: form.description || null,
            visibility: form.visibility,
            leadId: form.leadId || null,
          });
        }}
      >
        <Field
          label={t('fields.name')}
          name="name"
          required
          maxLength={100}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <div className="grid gap-2">
          <Label htmlFor="description">{t('fields.description')}</Label>
          <Textarea
            id="description"
            maxLength={2000}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="visibility">{t('fields.visibility')}</Label>
            <Select
              id="visibility"
              value={form.visibility}
              onChange={(e) => setForm({ ...form, visibility: e.target.value as ProjectVisibility })}
            >
              {PROJECT_VISIBILITIES.map((v) => (
                <option key={v} value={v}>
                  {t(`visibility.${v}`)}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="lead">{t('fields.lead')}</Label>
            <Select
              id="lead"
              value={form.leadId}
              onChange={(e) => setForm({ ...form, leadId: e.target.value })}
            >
              <option value="">—</option>
              {project.people
                .filter((person) => person.isActive)
                .map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
            </Select>
          </div>
        </div>
        <FormError>{errorMessage(update.error)}</FormError>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={update.isPending}>
            {tc('actions.save')}
          </Button>
          {update.isSuccess && <span className="text-sm text-muted-foreground">{tc('saved')}</span>}
          <Button
            type="button"
            variant="outline"
            className="ml-auto"
            onClick={() => update.mutate({ archived: !p.archivedAt })}
          >
            {p.archivedAt ? t('settings.unarchive') : t('settings.archive')}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function DeleteProjectSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useQuery(meQuery);
  const [open, setOpen] = useState(false);
  const [confirmKey, setConfirmKey] = useState('');
  const key = project.project.key;
  const remove = useMutation({
    mutationFn: () => api(`/projects/${key}`, { method: 'DELETE', body: { confirmKey } }),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ['project', key] });
      queryClient.removeQueries({ queryKey: ['views', key] });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      await navigate({ to: '/projects' });
    },
  });
  if (me?.user.workspaceRole !== 'admin') return null;

  return (
    <Section title={t('settings.dangerZone')}>
      <p className="text-sm text-muted-foreground">{t('settings.deleteHint')}</p>
      <div>
        <Button
          type="button"
          variant="destructive"
          onClick={() => {
            setConfirmKey('');
            remove.reset();
            setOpen(true);
          }}
        >
          {t('settings.deleteButton')}
        </Button>
      </div>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title={t('settings.deleteTitle', { key })}>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (confirmKey === key) remove.mutate();
            }}
          >
            <p className="text-sm text-muted-foreground">{t('settings.deleteDescription')}</p>
            <div className="grid gap-2">
              <Label htmlFor="delete-project-confirm">{t('settings.deleteConfirmLabel', { key })}</Label>
              <Input
                id="delete-project-confirm"
                value={confirmKey}
                autoComplete="off"
                onChange={(event) => setConfirmKey(event.target.value)}
              />
            </div>
            <FormError>{errorMessage(remove.error)}</FormError>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {tc('actions.cancel')}
              </Button>
              <Button type="submit" variant="destructive" disabled={confirmKey !== key || remove.isPending}>
                {t('settings.deleteButton')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </Section>
  );
}

function daysUntil(iso: string) {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));
}

function TrashSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const key = project.project.key;
  const [purging, setPurging] = useState<TrashItem | null>(null);
  const { data } = useQuery({
    queryKey: ['trash', key],
    queryFn: () => api<{ items: TrashItem[] }>(`/projects/${key}/trash`),
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['trash', key] });
    void queryClient.invalidateQueries({ queryKey: ['project', key] });
    void queryClient.invalidateQueries({ queryKey: ['view-run', key] });
    void queryClient.invalidateQueries({ queryKey: ['views', key] });
  };
  const restore = useMutation({
    mutationFn: (item: TrashItem) =>
      api<TrashRestoreResult>(`/projects/${key}/trash/${item.id}/restore`, { method: 'POST' }),
    onSuccess: async (result) => {
      invalidate();
      if (result.kind === 'issue' && result.issueKey)
        await navigate({ to: '/issues/$issueKey', params: { issueKey: result.issueKey } });
      else if (result.kind === 'page' && result.pageId)
        await navigate({ to: '/p/$key/pages/$pageId', params: { key, pageId: result.pageId } });
    },
  });
  const purge = useMutation({
    mutationFn: (item: TrashItem) => api(`/projects/${key}/trash/${item.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setPurging(null);
      invalidate();
    },
  });
  const items = data?.items ?? [];

  return (
    <Section title={t('trash.title')}>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('trash.empty')}</p>
      ) : (
        <div className="grid gap-2">
          {items.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center gap-3 text-sm">
              {item.kind === 'issue' ? (
                <CircleDot className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <FileText className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="font-medium">{item.label}</span>
              {item.label !== item.title && <span className="min-w-0 flex-1 truncate">{item.title}</span>}
              <span className="text-muted-foreground">
                {t('trash.deletedByAt', {
                  name: item.deletedBy
                    ? item.deletedBy.deleted
                      ? tc('deletedUser')
                      : item.deletedBy.name
                    : '—',
                  date: fmt.dateTime(item.deletedAt),
                })}
              </span>
              <span className="text-muted-foreground">
                {t('trash.purgesIn', { count: daysUntil(item.purgeAt) })}
              </span>
              {project.canWrite && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate(item)}
                >
                  {t('trash.restore')}
                </Button>
              )}
              {project.canManage && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  disabled={purge.isPending}
                  onClick={() => setPurging(item)}
                >
                  {t('trash.deletePermanently')}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      <FormError>{errorMessage(restore.error ?? purge.error)}</FormError>
      {purging && (
        <Dialog open onClose={() => setPurging(null)} title={t('trash.purgeTitle')}>
          <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">
              {t('trash.purgeConfirm', { label: purging.label })}
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setPurging(null)}>
                {tc('actions.cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={purge.isPending}
                onClick={() => purge.mutate(purging)}
              >
                {t('trash.deletePermanently')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </Section>
  );
}

function FeatureSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const update = useProjectMutation<Partial<ProjectFeatures>>(project, (features) => [
    'PATCH',
    '',
    { features },
  ]);
  return (
    <Section title={t('settings.features')}>
      {(['sprints', 'estimates', 'epics'] as const).map((feature) => (
        <label key={feature} className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={project.project.features[feature]}
            onChange={(e) => update.mutate({ [feature]: e.target.checked })}
          />
          <span>
            <span className="font-medium">{t(`features.${feature}`)}</span>
            <span className="block text-muted-foreground">{t(`features.${feature}Hint`)}</span>
          </span>
        </label>
      ))}
    </Section>
  );
}

function MemberSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const errorMessage = useErrorMessage();
  const { data } = useQuery(usersQuery);
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<ProjectRole>('member');
  const add = useProjectMutation<{ userId: string; role: ProjectRole }>(project, (input) => [
    'POST',
    '/members',
    input,
  ]);
  const change = useProjectMutation<{ userId: string; role: ProjectRole }>(
    project,
    ({ userId: id, role: r }) => ['PATCH', `/members/${id}`, { role: r }],
  );
  const remove = useProjectMutation<string>(project, (id) => ['DELETE', `/members/${id}`]);
  const users = data?.users ?? [];
  const userById = new Map(users.map((u) => [u.id, u]));
  const memberIds = new Set(project.members.map((m) => m.userId));
  const candidates = users.filter((u) => u.isActive && !memberIds.has(u.id));

  return (
    <Section title={t('settings.members')}>
      <p className="text-sm text-muted-foreground">
        {project.project.visibility === 'workspace' ? t('members.hintWorkspace') : t('members.hintPrivate')}
      </p>
      <div className="grid gap-2">
        {project.members.map((member) => {
          const user = userById.get(member.userId) ?? project.personById.get(member.userId);
          return (
            <div key={member.userId} className="flex items-center gap-3 text-sm">
              <Avatar id={member.userId} name={user?.name ?? '?'} />
              <span className="flex-1">{user?.name ?? member.userId}</span>
              <Select
                aria-label={t('members.role')}
                className="h-8 w-48"
                value={member.role}
                onChange={(e) =>
                  change.mutate({ userId: member.userId, role: e.target.value as ProjectRole })
                }
              >
                {PROJECT_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {t(`roles.${r}`)}
                  </option>
                ))}
              </Select>
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                title={t('members.remove')}
                onClick={() => remove.mutate(member.userId)}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          );
        })}
      </div>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (userId) add.mutate({ userId, role }, { onSuccess: () => setUserId('') });
        }}
      >
        <Select
          aria-label={t('members.select')}
          className="h-9 flex-1"
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
        >
          <option value="">{t('members.select')}</option>
          {candidates.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} ({u.email})
            </option>
          ))}
        </Select>
        <Select
          aria-label={t('members.role')}
          className="h-9 w-48"
          value={role}
          onChange={(e) => setRole(e.target.value as ProjectRole)}
        >
          {PROJECT_ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`roles.${r}`)}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={!userId || add.isPending}>
          {t('members.add')}
        </Button>
      </form>
      <FormError>{errorMessage(add.error ?? change.error ?? remove.error)}</FormError>
    </Section>
  );
}

/** Ordered list with up/down/delete; deleting an item in use asks where to move its issues. */
function OrderedList<T extends { id: string; name: string }>({
  project,
  items,
  path,
  render,
  moveTargets,
}: {
  project: ProjectContext;
  items: T[];
  path: string;
  render: (item: T) => ReactNode;
  moveTargets: (item: T) => T[];
}) {
  const { t } = useTranslation('projects');
  const errorMessage = useErrorMessage();
  const [moving, setMoving] = useState<{ item: T; target: string } | null>(null);
  const reorder = useProjectMutation<string[]>(project, (ids) => ['POST', `${path}/reorder`, { ids }]);
  const remove = useProjectMutation<{ id: string; moveTo?: string }>(project, ({ id, moveTo }) => [
    'DELETE',
    `${path}/${id}${moveTo ? `?moveTo=${moveTo}` : ''}`,
  ]);
  const swap = (index: number, delta: number) => {
    const ids = items.map((i) => i.id);
    [ids[index], ids[index + delta]] = [ids[index + delta]!, ids[index]!];
    reorder.mutate(ids);
  };

  return (
    <div className="grid gap-2">
      {items.map((item, index) => (
        <div key={item.id} className="flex items-center gap-2 text-sm">
          <div className="flex flex-1 items-center gap-2">{render(item)}</div>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            title={t('config.moveUp')}
            disabled={index === 0}
            onClick={() => swap(index, -1)}
          >
            <ArrowUp className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            title={t('config.moveDown')}
            disabled={index === items.length - 1}
            onClick={() => swap(index, 1)}
          >
            <ArrowDown className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            title={t('config.delete')}
            onClick={() =>
              remove.mutate(
                { id: item.id },
                {
                  onError: (error) => {
                    const target = moveTargets(item)[0];
                    if (error instanceof ApiError && error.code === 'IN_USE' && target)
                      setMoving({ item, target: target.id });
                  },
                },
              )
            }
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      ))}
      {moving && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
          <span>
            {moving.item.name}: {t('config.moveIssuesTo')}
          </span>
          <Select
            aria-label={t('config.moveIssuesTo')}
            className="h-8 w-48"
            value={moving.target}
            onChange={(e) => setMoving({ ...moving, target: e.target.value })}
          >
            {moveTargets(moving.item).map((target) => (
              <option key={target.id} value={target.id}>
                {target.name}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            variant="destructive"
            onClick={() =>
              remove.mutate(
                { id: moving.item.id, moveTo: moving.target },
                { onSuccess: () => setMoving(null) },
              )
            }
          >
            {t('config.delete')}
          </Button>
        </div>
      )}
      <FormError>
        {remove.error && !(remove.error instanceof ApiError && remove.error.code === 'IN_USE')
          ? errorMessage(remove.error)
          : null}
      </FormError>
    </div>
  );
}

function StatusSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const [form, setForm] = useState({ name: '', color: '#78716c', category: 'todo' as StatusCategory });
  const create = useProjectMutation<typeof form>(project, (input) => ['POST', '/statuses', input]);
  const rename = useProjectMutation<{ id: string; name: string }>(project, ({ id, name }) => [
    'PATCH',
    `/statuses/${id}`,
    { name },
  ]);
  return (
    <Section title={t('settings.statuses')}>
      <OrderedList
        project={project}
        items={project.statuses}
        path="/statuses"
        moveTargets={(s) => project.statuses.filter((o) => o.id !== s.id)}
        render={(status) => (
          <>
            <StatusProgress category={status.category} color={status.color} />
            <Input
              aria-label={t('fields.name')}
              className="h-8 max-w-56"
              defaultValue={status.name}
              onBlur={(e) =>
                e.target.value.trim() &&
                e.target.value !== status.name &&
                rename.mutate({ id: status.id, name: e.target.value.trim() })
              }
            />
            <span className="text-xs text-muted-foreground">{t(`categories.${status.category}`)}</span>
          </>
        )}
      />
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(form, { onSuccess: () => setForm({ ...form, name: '' }) });
        }}
      >
        <Input
          aria-label={t('fields.name')}
          className="h-9 flex-1"
          required
          maxLength={60}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <input
          aria-label={t('config.color')}
          type="color"
          className="h-9 w-12 rounded border"
          value={form.color}
          onChange={(e) => setForm({ ...form, color: e.target.value })}
        />
        <Select
          aria-label={t('config.category')}
          className="h-9 w-40"
          value={form.category}
          onChange={(e) => setForm({ ...form, category: e.target.value as StatusCategory })}
        >
          {STATUS_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(`categories.${c}`)}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={create.isPending}>
          {t('config.add')}
        </Button>
      </form>
    </Section>
  );
}

function TypeSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const [form, setForm] = useState({
    name: '',
    icon: 'square',
    // Type icons render monochrome; the API still stores a (neutral) color.
    color: '#78716c',
    level: 'standard' as IssueLevel,
  });
  const create = useProjectMutation<typeof form>(project, (input) => ['POST', '/issue-types', input]);
  const rename = useProjectMutation<{ id: string; name: string }>(project, ({ id, name }) => [
    'PATCH',
    `/issue-types/${id}`,
    { name },
  ]);
  return (
    <Section title={t('settings.types')}>
      <OrderedList
        project={project}
        items={project.issueTypes}
        path="/issue-types"
        moveTargets={(ty) => project.issueTypes.filter((o) => o.id !== ty.id && o.level === ty.level)}
        render={(type) => (
          <>
            <TypeIcon icon={type.icon} />
            <Input
              aria-label={t('fields.name')}
              className="h-8 max-w-56"
              defaultValue={type.name}
              onBlur={(e) =>
                e.target.value.trim() &&
                e.target.value !== type.name &&
                rename.mutate({ id: type.id, name: e.target.value.trim() })
              }
            />
            <span className="text-xs text-muted-foreground">{t(`levels.${type.level}`)}</span>
          </>
        )}
      />
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(form, { onSuccess: () => setForm({ ...form, name: '' }) });
        }}
      >
        <Input
          aria-label={t('fields.name')}
          className="h-9 flex-1"
          required
          maxLength={60}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <Select
          aria-label={t('config.icon')}
          className="h-9 w-36"
          value={form.icon}
          onChange={(e) => setForm({ ...form, icon: e.target.value })}
        >
          {Object.keys(TYPE_ICONS).map((icon) => (
            <option key={icon} value={icon}>
              {icon}
            </option>
          ))}
        </Select>
        <Select
          aria-label={t('config.level')}
          className="h-9 w-36"
          value={form.level}
          onChange={(e) => setForm({ ...form, level: e.target.value as IssueLevel })}
        >
          {ISSUE_LEVELS.map((l) => (
            <option key={l} value={l}>
              {t(`levels.${l}`)}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={create.isPending}>
          {t('config.add')}
        </Button>
      </form>
    </Section>
  );
}

function LabelSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const errorMessage = useErrorMessage();
  const [form, setForm] = useState({ name: '', color: LABEL_COLORS[0] as string });
  const create = useProjectMutation<typeof form>(project, (input) => ['POST', '/labels', input]);
  const remove = useProjectMutation<string>(project, (id) => ['DELETE', `/labels/${id}`]);
  const recolor = useProjectMutation<{ id: string; color: string }>(project, ({ id, color }) => [
    'PATCH',
    `/labels/${id}`,
    { color },
  ]);
  return (
    <Section title={t('settings.labels')}>
      <div className="flex flex-wrap gap-2">
        {project.labels.map((label) => (
          <span key={label.id} className="flex items-center gap-1">
            <LabelChip name={label.name} color={label.color} />
            <details className="group relative">
              <summary
                title={t('config.color')}
                aria-label={t('config.color')}
                className="size-3 cursor-pointer list-none rounded-full border"
                style={{ backgroundColor: label.color }}
              />
              <div className="absolute z-10 mt-1 flex gap-1 rounded-md border bg-card p-1 shadow-md">
                {LABEL_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    title={color}
                    aria-label={color}
                    className="size-4 rounded-full"
                    style={{ backgroundColor: color }}
                    onClick={(e) => {
                      e.currentTarget.closest('details')?.removeAttribute('open');
                      recolor.mutate({ id: label.id, color });
                    }}
                  />
                ))}
              </div>
            </details>
            <button
              type="button"
              title={t('config.delete')}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => remove.mutate(label.id)}
            >
              <Trash2 className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(form, { onSuccess: () => setForm({ ...form, name: '' }) });
        }}
      >
        <Input
          aria-label={t('fields.name')}
          className="h-9 flex-1"
          required
          maxLength={60}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <input
          aria-label={t('config.color')}
          type="color"
          className="h-9 w-12 rounded border"
          value={form.color}
          onChange={(e) => setForm({ ...form, color: e.target.value })}
        />
        <Button type="submit" disabled={create.isPending}>
          {t('config.add')}
        </Button>
      </form>
      <FormError>{errorMessage(create.error)}</FormError>
    </Section>
  );
}

const FIELD_TYPES = ['text', 'number', 'select', 'multi_select', 'date', 'checkbox'] as const;
type FieldType = (typeof FIELD_TYPES)[number];
const OPTION_TYPES = new Set<FieldType>(['select', 'multi_select']);

function FieldSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const errorMessage = useErrorMessage();
  const [form, setForm] = useState({ name: '', type: 'text' as FieldType, options: '' });
  const create = useProjectMutation<typeof form>(project, (input) => [
    'POST',
    '/fields',
    {
      name: input.name,
      type: input.type,
      options: OPTION_TYPES.has(input.type)
        ? input.options
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((name) => ({ name }))
        : undefined,
    },
  ]);
  const remove = useProjectMutation<string>(project, (id) => ['DELETE', `/fields/${id}`]);
  return (
    <Section title={t('settings.fields')}>
      <div className="grid gap-1">
        {project.fields.map((field) => (
          <div key={field.id} className="flex items-center gap-2 text-sm">
            <span className="flex-1">{field.name}</span>
            <span className="text-xs text-muted-foreground">{t(`fieldTypes.${field.type}`)}</span>
            <button
              type="button"
              title={t('config.delete')}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => remove.mutate(field.id)}
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        ))}
        {project.fields.length === 0 && <p className="text-sm text-muted-foreground">—</p>}
      </div>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(form, {
            onSuccess: () => setForm({ name: '', type: 'text', options: '' }),
          });
        }}
      >
        <div className="flex gap-2">
          <Input
            aria-label={t('fields.name')}
            className="h-9 flex-1"
            required
            maxLength={100}
            placeholder={t('settings.fieldName')}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <Select
            aria-label={t('settings.fieldType')}
            className="h-9 w-40"
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value as FieldType })}
          >
            {FIELD_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`fieldTypes.${type}`)}
              </option>
            ))}
          </Select>
          <Button type="submit" disabled={create.isPending}>
            {t('config.add')}
          </Button>
        </div>
        {OPTION_TYPES.has(form.type) && (
          <Input
            aria-label={t('settings.fieldOptions')}
            className="h-9"
            placeholder={t('settings.fieldOptionsHint')}
            value={form.options}
            onChange={(e) => setForm({ ...form, options: e.target.value })}
          />
        )}
      </form>
      <FormError>{errorMessage(create.error ?? remove.error)}</FormError>
    </Section>
  );
}

type ActionDraft = { kind: 'set' | 'set_custom' | 'add_label'; field: string; value: string };

const AUTOMATION_FIELD_LABELS = {
  statusId: 'status',
  typeId: 'type',
  assigneeId: 'assignee',
  priority: 'priority',
  sprintId: 'sprint',
  parentId: 'epic',
  estimate: 'estimate',
  dueDate: 'dueDate',
} as const;

function AutomationSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const { t: ti } = useTranslation('issues');
  const { t: te } = useTranslation('errors');
  const errorMessage = useErrorMessage();
  const format = useFormatters();
  const queryClient = useQueryClient();
  const key = project.project.key;
  const rulesQuery = useQuery({
    queryKey: ['automation', key],
    queryFn: () => api<{ rules: AutomationRule[] }>(`/projects/${key}/automation`),
  });
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['automation', key] });
  const toggle = useProjectMutation<{ id: string; enabled: boolean }>(project, ({ id, enabled }) => [
    'PATCH',
    `/automation/${id}`,
    { enabled },
  ]);
  const remove = useProjectMutation<string>(project, (id) => ['DELETE', `/automation/${id}`]);
  const [form, setForm] = useState({
    name: '',
    triggerEvent: 'issue.updated' as AutomationRule['triggerEvent'],
    triggerField: '',
    actions: [{ kind: 'set', field: 'statusId', value: '' }] as ActionDraft[],
  });
  const create = useProjectMutation<typeof form>(project, (input) => [
    'POST',
    '/automation',
    {
      name: input.name,
      enabled: true,
      triggerEvent: input.triggerEvent,
      triggerField: input.triggerField || null,
      actions: input.actions
        .filter((a) => a.field)
        .map((a): AutomationAction =>
          a.kind === 'set'
            ? { type: 'set', field: a.field as never, value: a.value }
            : a.kind === 'set_custom'
              ? { type: 'set_custom', fieldId: a.field, value: a.value === '' ? null : a.value }
              : { type: 'add_label', labelId: a.field },
        ),
    },
  ]);

  const setAction = (i: number, patch: Partial<ActionDraft>) =>
    setForm((f) => ({ ...f, actions: f.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) }));

  const valueOptions = (a: ActionDraft): { value: string; label: string }[] | null => {
    if (a.kind === 'add_label') return project.labels.map((l) => ({ value: l.id, label: l.name }));
    if (a.kind === 'set_custom') return null;
    switch (a.field) {
      case 'statusId':
        return project.statuses.map((s) => ({ value: s.id, label: s.name }));
      case 'typeId':
        return project.visibleTypes.map((ty) => ({ value: ty.id, label: ty.name }));
      case 'assigneeId':
        return [
          { value: '', label: ti('unassigned') },
          ...project.people.map((p) => ({ value: p.id, label: p.name })),
        ];
      case 'priority':
        return [...PRIORITIES].reverse().map((p) => ({ value: p, label: ti(`priority.${p}`) }));
      case 'sprintId':
        return [
          { value: '', label: ti('backlog') },
          ...project.sprints.map((s) => ({ value: s.id, label: s.name })),
        ];
      case 'parentId':
        return [{ value: '', label: ti('none') }];
      default:
        return null;
    }
  };

  const actionFieldOptions = (a: ActionDraft) =>
    a.kind === 'set'
      ? AUTOMATION_SET_FIELDS.map((f) => ({
          value: f,
          label: ti(`fields.${AUTOMATION_FIELD_LABELS[f] ?? f}`),
        }))
      : a.kind === 'set_custom'
        ? project.fields.map((f) => ({ value: f.id, label: f.name }))
        : project.labels.map((l) => ({ value: l.id, label: l.name }));

  return (
    <Section title={t('settings.automation')}>
      <div className="grid gap-1">
        {(rulesQuery.data?.rules ?? []).map((rule) => (
          <div key={rule.id}>
            <div className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                aria-label={rule.name}
                checked={rule.enabled}
                onChange={(e) =>
                  toggle.mutate({ id: rule.id, enabled: e.target.checked }, { onSettled: invalidate })
                }
              />
              <span className="flex-1">{rule.name}</span>
              <span className="text-xs text-muted-foreground">
                {t(`automation.${rule.triggerEvent === 'issue.created' ? 'onCreate' : 'onUpdate'}`)}
                {rule.triggerField ? ` · ${rule.triggerField}` : ''}
              </span>
              <button
                type="button"
                title={t('config.delete')}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => remove.mutate(rule.id, { onSettled: invalidate })}
              >
                <Trash2 className="size-3" />
              </button>
            </div>
            {rule.lastError && (
              <p className="ml-6 text-xs text-destructive">
                {t('automation.lastRunFailed', {
                  error: te(rule.lastError as ClientErrorCode),
                  time: rule.lastErrorAt ? format.ago(rule.lastErrorAt) : '',
                })}
              </p>
            )}
          </div>
        ))}
        {rulesQuery.data?.rules.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('automation.empty')}</p>
        )}
      </div>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(form, {
            onSuccess: () =>
              setForm({
                name: '',
                triggerEvent: 'issue.updated',
                triggerField: '',
                actions: [{ kind: 'set', field: 'statusId', value: '' }],
              }),
            onSettled: invalidate,
          });
        }}
      >
        <Input
          aria-label={t('automation.name')}
          className="h-9"
          required
          maxLength={100}
          placeholder={t('automation.name')}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <div className="flex flex-wrap gap-2">
          <Select
            aria-label={t('automation.trigger')}
            className="h-9 w-44"
            value={form.triggerEvent}
            onChange={(e) =>
              setForm({ ...form, triggerEvent: e.target.value as AutomationRule['triggerEvent'] })
            }
          >
            <option value="issue.created">{t('automation.onCreate')}</option>
            <option value="issue.updated">{t('automation.onUpdate')}</option>
          </Select>
          {form.triggerEvent === 'issue.updated' && (
            <Select
              aria-label={t('automation.field')}
              className="h-9 w-44"
              value={form.triggerField}
              onChange={(e) => setForm({ ...form, triggerField: e.target.value })}
            >
              <option value="">{t('automation.anyChange')}</option>
              {AUTOMATION_SET_FIELDS.map((f) => (
                <option key={f} value={f}>
                  {ti(`fields.${AUTOMATION_FIELD_LABELS[f] ?? f}`)}
                </option>
              ))}
              {project.fields.map((f) => (
                <option key={f.id} value={`cf:${f.id}`}>
                  {f.name}
                </option>
              ))}
            </Select>
          )}
        </div>
        {form.actions.map((a, i) => {
          const options = valueOptions(a);
          const fields = actionFieldOptions(a);
          return (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Select
                aria-label={t('automation.action')}
                className="h-9 w-40"
                value={a.kind}
                onChange={(e) =>
                  setAction(i, {
                    kind: e.target.value as ActionDraft['kind'],
                    field:
                      actionFieldOptions({ ...a, kind: e.target.value as ActionDraft['kind'] })[0]?.value ??
                      '',
                    value: '',
                  })
                }
              >
                <option value="set">{t('automation.setField')}</option>
                <option value="set_custom">{t('automation.setCustom')}</option>
                <option value="add_label">{t('automation.addLabel')}</option>
              </Select>
              <Select
                aria-label={t('automation.field')}
                className="h-9 w-44"
                value={a.field}
                onChange={(e) => setAction(i, { field: e.target.value, value: '' })}
              >
                {fields.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </Select>
              {options ? (
                <Select
                  aria-label={t('automation.value')}
                  className="h-9 w-44"
                  value={a.value}
                  onChange={(e) => setAction(i, { value: e.target.value })}
                >
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ) : a.kind === 'set' && (a.field === 'estimate' || a.field === 'dueDate') ? (
                <Input
                  aria-label={t('automation.value')}
                  className="h-9 w-32"
                  type={a.field === 'estimate' ? 'number' : 'date'}
                  min={a.field === 'estimate' ? 0 : undefined}
                  max={a.field === 'estimate' ? 1000 : undefined}
                  step={a.field === 'estimate' ? 1 : undefined}
                  value={a.value}
                  onChange={(e) => setAction(i, { value: e.target.value })}
                />
              ) : (
                <Input
                  aria-label={t('automation.value')}
                  className="h-9 w-44"
                  value={a.value}
                  onChange={(e) => setAction(i, { value: e.target.value })}
                />
              )}
              {form.actions.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  onClick={() => setForm((f) => ({ ...f, actions: f.actions.filter((_, j) => j !== i) }))}
                >
                  <Trash2 className="size-4" />
                </Button>
              )}
            </div>
          );
        })}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              setForm((f) => ({
                ...f,
                actions: [...f.actions, { kind: 'set', field: 'statusId', value: '' }],
              }))
            }
          >
            {t('automation.addAction')}
          </Button>
          <Button type="submit" disabled={create.isPending}>
            {t('config.add')}
          </Button>
        </div>
      </form>
      <FormError>{errorMessage(create.error)}</FormError>
    </Section>
  );
}

function ImportSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const errorMessage = useErrorMessage();
  const [source, setSource] = useState<'jira-csv' | 'trello'>('jira-csv');
  const [file, setFile] = useState<File | null>(null);
  const [clientError, setClientError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<{
    created: number;
    skipped: number;
    errors: { row: number; message: string }[];
  } | null>(null);
  const run = useMutation({
    mutationFn: async () => {
      const data = await file!.text();
      return api<typeof result>(`/projects/${project.project.key}/import`, {
        method: 'POST',
        body: { source, data },
      });
    },
    onSuccess: (r) => {
      setResult(r);
      setFile(null);
    },
  });
  return (
    <Section title={t('settings.import')}>
      <p className="text-sm text-muted-foreground">{t('import.hint')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={t('import.source')}
          className="h-9 w-52"
          value={source}
          onChange={(e) => setSource(e.target.value as 'jira-csv' | 'trello')}
        >
          <option value="jira-csv">{t('import.jira')}</option>
          <option value="trello">{t('import.trello')}</option>
        </Select>
        <Input
          aria-label={t('import.file')}
          className="h-9 flex-1"
          type="file"
          accept={source === 'jira-csv' ? '.csv,text/csv' : '.json,application/json'}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setClientError(null);
          }}
        />
        <Button
          type="button"
          disabled={!file || run.isPending}
          onClick={() => {
            if (file!.size > IMPORT_MAX_CHARS) {
              setClientError(new ApiError('PAYLOAD_TOO_LARGE', 413));
              return;
            }
            setClientError(null);
            run.mutate();
          }}
        >
          {t('import.run')}
        </Button>
      </div>
      {result && (
        <p className="text-sm">
          {t('import.result', { created: result.created, skipped: result.skipped })}
          {result.errors.length > 0 && ` · ${t('import.errors', { count: result.errors.length })}`}
        </p>
      )}
      <FormError>{errorMessage(clientError ?? run.error)}</FormError>
    </Section>
  );
}

function WebhookSettings({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('projects');
  const errorMessage = useErrorMessage();
  const key = project.project.key;
  const queryClient = useQueryClient();
  const { data } = useQuery(webhooksQuery(key));
  const webhooks = data?.webhooks ?? [];
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(['issue.updated']);
  const [secret, setSecret] = useState<string | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['webhooks', key] });
  const create = useMutation({
    mutationFn: () =>
      api<Webhook & { secret: string }>(`/projects/${key}/webhooks`, {
        method: 'POST',
        body: { url: url.trim(), events },
      }),
    onSuccess: (hook) => {
      setSecret(hook.secret);
      setUrl('');
      refresh();
    },
  });
  const update = useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) =>
      api(`/projects/${key}/webhooks/${input.id}`, {
        method: 'PATCH',
        body: { enabled: input.enabled },
      }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/projects/${key}/webhooks/${id}`, { method: 'DELETE' }),
    onSettled: refresh,
  });
  const toggleEvent = (event: WebhookEvent) =>
    setEvents((prev) => (prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event]));
  const eventLabels: Record<WebhookEvent, string> = {
    'issue.created': t('webhooks.eventIssueCreated'),
    'issue.updated': t('webhooks.eventIssueUpdated'),
    'issue.deleted': t('webhooks.eventIssueDeleted'),
    'project.updated': t('webhooks.eventProjectUpdated'),
    'comment.created': t('webhooks.eventCommentCreated'),
    'comment.updated': t('webhooks.eventCommentUpdated'),
    'comment.deleted': t('webhooks.eventCommentDeleted'),
  };
  return (
    <Section title={t('webhooks.title')}>
      <p className="text-sm text-muted-foreground">{t('webhooks.secretHint')}</p>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim() && events.length > 0) create.mutate();
        }}
      >
        <Field
          label={t('webhooks.url')}
          name="webhook-url"
          type="url"
          required
          maxLength={2000}
          placeholder="https://example.com/hook"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <div className="flex flex-wrap gap-3">
          {WEBHOOK_EVENTS.map((event) => (
            <label key={event} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={events.includes(event)} onChange={() => toggleEvent(event)} />
              {eventLabels[event]}
            </label>
          ))}
        </div>
        <FormError>{errorMessage(create.error)}</FormError>
        <div>
          <Button type="submit" disabled={!url.trim() || events.length === 0 || create.isPending}>
            {t('webhooks.add')}
          </Button>
        </div>
      </form>
      {secret && (
        <div className="grid gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
          <p className="text-xs text-muted-foreground">{t('webhooks.secretHint')}</p>
          <code className="overflow-x-auto rounded bg-background px-2 py-1 text-xs">{secret}</code>
        </div>
      )}
      {webhooks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('webhooks.empty')}</p>
      ) : (
        <ul className="divide-y">
          {webhooks.map((hook) => (
            <WebhookRow
              key={hook.id}
              projectKey={key}
              hook={hook}
              update={update}
              remove={remove}
              refresh={refresh}
              eventLabels={eventLabels}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}
function WebhookRow({
  projectKey,
  hook,
  update,
  remove,
  refresh,
  eventLabels,
}: {
  projectKey: string;
  hook: Webhook;
  update: ReturnType<typeof useMutation<unknown, Error, { id: string; enabled: boolean }>>;
  remove: ReturnType<typeof useMutation<unknown, Error, string>>;
  refresh: () => void;
  eventLabels: Record<WebhookEvent, string>;
}) {
  const { t } = useTranslation('projects');
  const [expanded, setExpanded] = useState(false);
  const queryClient = useQueryClient();
  const test = useMutation({
    mutationFn: () =>
      api<WebhookDelivery>(`/projects/${projectKey}/webhooks/${hook.id}/test`, { method: 'POST' }),
    onSettled: () => {
      refresh();
      void queryClient.invalidateQueries({ queryKey: ['webhook-deliveries', hook.id] });
    },
  });
  return (
    <li className="py-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{hook.url}</p>
          <p className="text-xs text-muted-foreground">
            {hook.events.map((event) => eventLabels[event]).join(', ')} ·{' '}
            {hook.lastDeliveryAt
              ? `${t('webhooks.lastDelivery')} ${new Date(hook.lastDeliveryAt).toLocaleString()}`
              : '—'}
            {hook.lastStatus !== null && ` · HTTP ${hook.lastStatus}`}
            {hook.lastError && ` · ${hook.lastError}`}
          </p>
        </div>
        <label className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={hook.enabled}
            onChange={(e) => update.mutate({ id: hook.id, enabled: e.target.checked })}
          />
          {t('webhooks.enabled')}
        </label>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={test.isPending}
          onClick={() => test.mutate()}
        >
          {t('webhooks.sendTest')}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setExpanded(!expanded)}>
          {t('webhooks.recentDeliveries')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={remove.isPending}
          onClick={() => remove.mutate(hook.id)}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
      {expanded && <WebhookDeliveries projectKey={projectKey} hook={hook} />}
    </li>
  );
}

function WebhookDeliveries({ projectKey, hook }: { projectKey: string; hook: Webhook }) {
  const { t } = useTranslation('projects');
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['webhook-deliveries', hook.id],
    queryFn: () =>
      api<{ deliveries: WebhookDelivery[] }>(`/projects/${projectKey}/webhooks/${hook.id}/deliveries`),
    refetchInterval: 10_000,
  });
  const redeliver = useMutation({
    mutationFn: (deliveryId: string) =>
      api<WebhookDelivery>(`/projects/${projectKey}/webhooks/${hook.id}/deliveries/${deliveryId}/redeliver`, {
        method: 'POST',
      }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['webhook-deliveries', hook.id] }),
  });
  const deliveries = data?.deliveries ?? [];
  if (!deliveries.length)
    return <p className="py-2 text-xs text-muted-foreground">{t('webhooks.noDeliveries')}</p>;
  return (
    <ul className="mt-2 grid gap-1 rounded-md border p-2">
      {deliveries.map((delivery) => (
        <li key={delivery.id} className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={
              delivery.status === 'success'
                ? 'rounded bg-green-600/15 px-1.5 py-0.5 text-green-700 dark:text-green-400'
                : delivery.status === 'failed'
                  ? 'rounded bg-red-600/15 px-1.5 py-0.5 text-red-700 dark:text-red-400'
                  : 'rounded bg-amber-600/15 px-1.5 py-0.5 text-amber-700 dark:text-amber-400'
            }
          >
            {t(`webhooks.status.${delivery.status}`)}
          </span>
          <span className="font-medium">{delivery.event}</span>
          <span className="text-muted-foreground">
            {t('webhooks.attempts', { count: delivery.attempts })} ·{' '}
            {delivery.responseStatus !== null ? `HTTP ${delivery.responseStatus}` : (delivery.error ?? '—')} ·{' '}
            {fmt.ago(delivery.createdAt)}
            {delivery.status === 'pending' && delivery.nextAttemptAt
              ? ` · ${t('webhooks.nextRetry')} ${fmt.ago(delivery.nextAttemptAt)}`
              : ''}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={redeliver.isPending}
            onClick={() => redeliver.mutate(delivery.id)}
          >
            {t('webhooks.redeliver')}
          </Button>
        </li>
      ))}
    </ul>
  );
}
