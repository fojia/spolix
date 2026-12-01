import type { CompleteSprintInput, Issue, Sprint, StartSprintInput, UpdateSprintInput } from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BarChart3, Pencil, Play, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Dialog } from '@/components/ui/dialog.tsx';
import { Select } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { api } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import type { ProjectContext } from '../projects/use-project.ts';

const isoDay = (offset = 0) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

function useSprintMutation<T>(
  project: ProjectContext,
  path: (input: T) => [string, string, unknown?],
  onDone?: () => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: T) => {
      const [method, url, body] = path(input);
      return api<Sprint>(`/projects/${project.project.key}/sprints${url}`, { method, body });
    },
    onSuccess: () => {
      for (const key of ['project', 'view-run', 'sprints', 'burndown']) {
        void queryClient.invalidateQueries({ queryKey: [key, project.project.key] });
      }
      onDone?.();
    },
  });
}

export function CreateSprintButton({ project }: { project: ProjectContext }) {
  const { t } = useTranslation('sprints');
  const { t: tt } = useTranslation('templates');
  const errorMessage = useErrorMessage();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', goal: '' });
  const create = useSprintMutation<{ name?: string; goal?: string }>(
    project,
    (input) => ['POST', '', input],
    () => {
      setOpen(false);
      setForm({ name: '', goal: '' });
    },
  );
  const nextNumber = project.sprints.length + 1;
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        {t('create')}
      </Button>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title={t('create')}>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate({
                name: form.name.trim() || undefined,
                goal: form.goal.trim() || undefined,
              });
            }}
          >
            <Field
              label={t('name')}
              name="name"
              maxLength={100}
              placeholder={tt('sprint', { number: nextNumber })}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
            <div className="grid gap-2">
              <Label htmlFor="sprint-goal">{t('goal')}</Label>
              <Textarea
                id="sprint-goal"
                value={form.goal}
                maxLength={1000}
                onChange={(e) => setForm({ ...form, goal: e.target.value })}
              />
            </div>
            <FormError>{errorMessage(create.error)}</FormError>
            <Button type="submit" disabled={create.isPending}>
              {t('create')}
            </Button>
          </form>
        </Dialog>
      )}
    </>
  );
}

/** Actions shown in the backlog group header of a sprint. */
export function SprintHeader({
  project,
  sprint,
  issues,
  onDeleted,
  hideBurndownLink,
}: {
  project: ProjectContext;
  sprint: Sprint;
  issues: Issue[];
  /** Called after the sprint was deleted (e.g. to navigate away from its page). */
  onDeleted?: () => void;
  hideBurndownLink?: boolean;
}) {
  const { t } = useTranslation('sprints');
  const fmt = useFormatters();
  const [dialog, setDialog] = useState<'start' | 'complete' | 'edit' | null>(null);
  const remove = useSprintMutation<void>(project, () => ['DELETE', `/${sprint.id}`], onDeleted);
  const hasActive = project.sprints.some((s) => s.state === 'active');
  const points = issues.reduce((sum, i) => sum + (i.estimate ?? 0), 0);
  const canManage = project.canWrite;

  return (
    <>
      <span
        className={
          sprint.state === 'active'
            ? 'rounded bg-green-500/15 px-1.5 text-xs text-green-600'
            : 'text-xs text-muted-foreground'
        }
      >
        {t(sprint.state)}
      </span>
      {sprint.startDate && sprint.endDate && (
        <span className="text-xs text-muted-foreground">
          {t('dates', { start: fmt.shortDate(sprint.startDate), end: fmt.shortDate(sprint.endDate) })}
        </span>
      )}
      {project.project.features.estimates && (
        <span className="text-xs text-muted-foreground">Σ {points}</span>
      )}
      {sprint.goal && <span className="truncate text-xs text-muted-foreground">· {sprint.goal}</span>}
      <span className="ml-auto flex items-center gap-1">
        {sprint.state === 'active' && !hideBurndownLink && (
          <Link to="/p/$key/sprints/$sprintId" params={{ key: project.project.key, sprintId: sprint.id }}>
            <Button variant="ghost" size="sm">
              <BarChart3 className="size-4" />
              {t('burndown')}
            </Button>
          </Link>
        )}
        {canManage && sprint.state === 'planned' && !hasActive && (
          <Button size="sm" variant="outline" onClick={() => setDialog('start')}>
            <Play className="size-3" />
            {t('start')}
          </Button>
        )}
        {canManage && sprint.state === 'active' && (
          <Button size="sm" variant="outline" onClick={() => setDialog('complete')}>
            {t('complete')}
          </Button>
        )}
        {canManage && (
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            title={t('edit')}
            onClick={() => setDialog('edit')}
          >
            <Pencil className="size-3.5" />
          </Button>
        )}
        {canManage && sprint.state === 'planned' && (
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            title={t('delete')}
            onClick={() => confirm(t('deleteConfirm', { name: sprint.name })) && remove.mutate()}
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </span>
      {dialog === 'start' && (
        <StartSprintDialog project={project} sprint={sprint} onClose={() => setDialog(null)} />
      )}
      {dialog === 'complete' && (
        <CompleteSprintDialog
          project={project}
          sprint={sprint}
          openCount={issues.filter((i) => project.statusById.get(i.statusId)?.category !== 'done').length}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'edit' && (
        <EditSprintDialog project={project} sprint={sprint} onClose={() => setDialog(null)} />
      )}
    </>
  );
}

function StartSprintDialog({
  project,
  sprint,
  onClose,
}: {
  project: ProjectContext;
  sprint: Sprint;
  onClose: () => void;
}) {
  const { t } = useTranslation('sprints');
  const errorMessage = useErrorMessage();
  const [form, setForm] = useState({
    startDate: sprint.startDate ?? isoDay(),
    endDate: sprint.endDate ?? isoDay(14),
    goal: sprint.goal ?? '',
  });
  const start = useSprintMutation<StartSprintInput>(
    project,
    (input) => ['POST', `/${sprint.id}/start`, input],
    onClose,
  );
  return (
    <Dialog open onClose={onClose} title={`${t('start')}: ${sprint.name}`}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          start.mutate({ ...form, goal: form.goal || undefined });
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={t('startDate')}
            name="startDate"
            type="date"
            required
            value={form.startDate}
            onChange={(e) => setForm({ ...form, startDate: e.target.value })}
          />
          <Field
            label={t('endDate')}
            name="endDate"
            type="date"
            required
            min={form.startDate}
            value={form.endDate}
            onChange={(e) => setForm({ ...form, endDate: e.target.value })}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="goal">{t('goal')}</Label>
          <Textarea
            id="goal"
            value={form.goal}
            maxLength={1000}
            onChange={(e) => setForm({ ...form, goal: e.target.value })}
          />
        </div>
        <FormError>{errorMessage(start.error)}</FormError>
        <Button type="submit" disabled={start.isPending}>
          {t('start')}
        </Button>
      </form>
    </Dialog>
  );
}

function CompleteSprintDialog({
  project,
  sprint,
  openCount,
  onClose,
}: {
  project: ProjectContext;
  sprint: Sprint;
  openCount: number;
  onClose: () => void;
}) {
  const { t } = useTranslation('sprints');
  const { t: ti } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const planned = project.sprints.filter((s) => s.state === 'planned');
  const [target, setTarget] = useState<string>(planned[0]?.id ?? 'backlog');
  const complete = useSprintMutation<CompleteSprintInput>(
    project,
    (input) => ['POST', `/${sprint.id}/complete`, input],
    onClose,
  );
  return (
    <Dialog open onClose={onClose} title={`${t('complete')}: ${sprint.name}`}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          complete.mutate({ moveOpenIssuesTo: target });
        }}
      >
        <p className="text-sm">{t('openIssues', { count: openCount })}</p>
        {openCount > 0 && (
          <div className="grid gap-2">
            <Label htmlFor="target">{t('moveOpenTo')}</Label>
            <Select id="target" value={target} onChange={(e) => setTarget(e.target.value)}>
              {planned.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              <option value="backlog">{ti('backlog')}</option>
            </Select>
          </div>
        )}
        <FormError>{errorMessage(complete.error)}</FormError>
        <Button type="submit" disabled={complete.isPending}>
          {t('complete')}
        </Button>
      </form>
    </Dialog>
  );
}

function EditSprintDialog({
  project,
  sprint,
  onClose,
}: {
  project: ProjectContext;
  sprint: Sprint;
  onClose: () => void;
}) {
  const { t } = useTranslation('sprints');
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const [form, setForm] = useState({
    name: sprint.name,
    goal: sprint.goal ?? '',
    startDate: sprint.startDate ?? '',
    endDate: sprint.endDate ?? '',
  });
  const update = useSprintMutation<UpdateSprintInput>(
    project,
    (input) => ['PATCH', `/${sprint.id}`, input],
    onClose,
  );
  return (
    <Dialog open onClose={onClose} title={t('edit')}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate({
            name: form.name,
            goal: form.goal || null,
            startDate: form.startDate || null,
            endDate: form.endDate || null,
          });
        }}
      >
        <Field
          label={t('name')}
          name="name"
          required
          maxLength={100}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={t('startDate')}
            name="startDate"
            type="date"
            value={form.startDate}
            onChange={(e) => setForm({ ...form, startDate: e.target.value })}
          />
          <Field
            label={t('endDate')}
            name="endDate"
            type="date"
            value={form.endDate}
            onChange={(e) => setForm({ ...form, endDate: e.target.value })}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="goal">{t('goal')}</Label>
          <Textarea
            id="goal"
            value={form.goal}
            maxLength={1000}
            onChange={(e) => setForm({ ...form, goal: e.target.value })}
          />
        </div>
        <FormError>{errorMessage(update.error)}</FormError>
        <Button type="submit" disabled={update.isPending}>
          {tc('actions.save')}
        </Button>
      </form>
    </Dialog>
  );
}
