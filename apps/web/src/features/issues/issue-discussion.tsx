import type { Activity, Attachment, Comment, DocumentContent, IssueDetails } from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/avatar.tsx';
import { FormError } from '@/components/form.tsx';
import { ProvenanceBadge } from '@/components/provenance-badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { api, uploadFile } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { activityQuery, commentsQuery, meQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { cn } from '@/lib/utils.ts';
import { EMPTY_DOC, Editor } from '../editor/editor.tsx';
import type { MentionUser } from '../editor/mention.tsx';
import type { ProjectContext } from '../projects/use-project.ts';

const uploadInlineImage = (issueKey: string) => async (file: File) =>
  (await uploadFile<Attachment>(`/issues/${issueKey}/attachments?inline=true`, file)).id;

export function IssueDiscussion({
  details,
  project,
  mentionUsers,
}: {
  details: IssueDetails;
  project: ProjectContext;
  mentionUsers: MentionUser[];
}) {
  const { t } = useTranslation('issues');
  const [tab, setTab] = useState<'comments' | 'history'>('comments');
  return (
    <section className="grid gap-3">
      <div className="flex gap-1 border-b">
        {(['comments', 'history'] as const).map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setTab(name)}
            className={cn(
              '-mb-px border-b-2 px-3 py-1.5 text-sm',
              tab === name
                ? 'border-primary font-medium'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {t(`tabs.${name}`)}
          </button>
        ))}
      </div>
      {tab === 'comments' ? (
        <Comments details={details} project={project} mentionUsers={mentionUsers} />
      ) : (
        <History details={details} project={project} />
      )}
    </section>
  );
}

function Comments({
  details,
  project,
  mentionUsers,
}: {
  details: IssueDetails;
  project: ProjectContext;
  mentionUsers: MentionUser[];
}) {
  const { t } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const issueKey = details.issue.key;
  const { data } = useQuery(commentsQuery(issueKey));
  const { data: me } = useQuery(meQuery);
  const [draft, setDraft] = useState<{ content: DocumentContent; empty: boolean }>({
    content: EMPTY_DOC,
    empty: true,
  });
  const [composerKey, setComposerKey] = useState(0);
  const [internal, setInternal] = useState(false);
  const canUseInternal = me?.user.workspaceRole === 'admin' || me?.user.workspaceRole === 'member';
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: commentsQuery(issueKey).queryKey });
    void queryClient.invalidateQueries({ queryKey: activityQuery(issueKey).queryKey });
  };
  const create = useMutation({
    mutationFn: ({ body, internal }: { body: DocumentContent; internal: boolean }) =>
      api<Comment>(`/issues/${issueKey}/comments`, { method: 'POST', body: { body, internal } }),
    onSuccess: () => {
      setDraft({ content: EMPTY_DOC, empty: true });
      setInternal(false);
      setComposerKey((k) => k + 1);
      refresh();
    },
  });
  const submit = () => !draft.empty && create.mutate({ body: draft.content, internal });

  return (
    <div className="grid gap-4">
      {data?.comments.length === 0 && <p className="text-sm text-muted-foreground">{t('comments.empty')}</p>}
      {data?.comments.map((comment) => (
        <CommentItem
          key={comment.id}
          comment={comment}
          issueKey={issueKey}
          project={project}
          mentionUsers={mentionUsers}
          canEdit={project.canWrite && comment.authorId === me?.user.id}
          canDelete={project.canWrite && (comment.authorId === me?.user.id || project.canManage)}
          onChanged={refresh}
        />
      ))}
      {project.canWrite && (
        <div className="grid gap-2 rounded-md border p-3">
          <Editor
            key={composerKey}
            content={EMPTY_DOC}
            placeholder={t('comments.placeholder')}
            mentionUsers={mentionUsers}
            uploadImage={uploadInlineImage(issueKey)}
            onChange={(content, empty) => setDraft({ content, empty })}
            onSubmit={submit}
          />
          <FormError>{errorMessage(create.error)}</FormError>
          <div className="flex items-center justify-between gap-3">
            {canUseInternal ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
                <Lock className="size-3.5 text-muted-foreground" />
                {t('comments.internal')}
              </label>
            ) : (
              <span />
            )}
            <Button size="sm" disabled={draft.empty || create.isPending} onClick={submit}>
              {t('comments.submit')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function CommentItem({
  comment,
  issueKey,
  project,
  mentionUsers,
  canEdit,
  canDelete,
  onChanged,
}: {
  comment: Comment;
  issueKey: string;
  project: ProjectContext;
  mentionUsers: MentionUser[];
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation('issues');
  const fmt = useFormatters();
  const author = comment.authorId ? project.personById.get(comment.authorId) : null;
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(comment.body);
  const update = useMutation({
    mutationFn: () => api(`/issues/${issueKey}/comments/${comment.id}`, { method: 'PATCH', body: { body } }),
    onSuccess: () => {
      setEditing(false);
      onChanged();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/issues/${issueKey}/comments/${comment.id}`, { method: 'DELETE' }),
    onSuccess: onChanged,
  });

  return (
    <article
      className={cn(
        'grid grid-cols-[auto_1fr] gap-3',
        comment.internal && 'rounded-md bg-amber-50/80 p-3 dark:bg-amber-950/25',
      )}
      data-comment={comment.id}
    >
      <Avatar id={comment.authorId ?? '?'} name={author?.name ?? '?'} />
      <div className="grid gap-1">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{author?.name ?? t('unknownUser')}</span>
          <span title={fmt.dateTime(comment.createdAt)}>{fmt.ago(comment.createdAt)}</span>
          {comment.editedAt && <span>· {t('comments.edited')}</span>}
          {comment.internal && (
            <span
              className="inline-flex items-center gap-1 rounded border border-amber-300/70 bg-amber-100/80 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
              title={t('comments.internalHint')}
            >
              <Lock className="size-2.5" />
              {t('comments.internal')}
            </span>
          )}
          <span className="ml-auto flex gap-2">
            {canEdit && !editing && (
              <button type="button" className="hover:text-foreground" onClick={() => setEditing(true)}>
                {t('comments.edit')}
              </button>
            )}
            {canDelete && !editing && (
              <button type="button" className="hover:text-foreground" onClick={() => remove.mutate()}>
                {t('comments.delete')}
              </button>
            )}
          </span>
        </div>
        {editing ? (
          <div className="grid gap-2 rounded-md border p-2">
            <Editor
              content={comment.body}
              autofocus
              mentionUsers={mentionUsers}
              uploadImage={uploadInlineImage(issueKey)}
              onChange={(content) => setBody(content)}
              onSubmit={() => update.mutate()}
            />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                {t('close')}
              </Button>
              <Button size="sm" onClick={() => update.mutate()} disabled={update.isPending}>
                {t('comments.submit')}
              </Button>
            </div>
          </div>
        ) : (
          <Editor key={comment.editedAt ?? comment.createdAt} content={comment.body} editable={false} />
        )}
      </div>
    </article>
  );
}

const FIELD_LABELS: Record<string, string> = {
  statusId: 'status',
  typeId: 'type',
  priority: 'priority',
  assigneeId: 'assignee',
  sprintId: 'sprint',
  parentId: 'parent',
  estimate: 'estimate',
  dueDate: 'dueDate',
};

function History({ details, project }: { details: IssueDetails; project: ProjectContext }) {
  const { t } = useTranslation('issues');
  const fmt = useFormatters();
  const { data } = useQuery(activityQuery(details.issue.key));

  const value = (field: string, v: unknown): string => {
    if (v === null || v === undefined || v === '') return t('none');
    const id = String(v);
    switch (field) {
      case 'statusId':
        return project.statusById.get(id)?.name ?? '—';
      case 'typeId':
        return project.typeById.get(id)?.name ?? '—';
      case 'assigneeId':
        return project.personById.get(id)?.name ?? t('unknownUser');
      case 'sprintId':
        return project.sprintById.get(id)?.name ?? '—';
      case 'priority':
        return t(`priority.${id as 'none'}`);
      case 'dueDate':
        return fmt.date(id);
      case 'parentId':
        return details.parent?.id === id ? details.parent.key : '—';
      default:
        return id;
    }
  };

  const lines = (entry: Activity): string[] => {
    const actor = (entry.actorId && project.personById.get(entry.actorId)?.name) || t('unknownUser');
    const payload = (entry.payload ?? {}) as {
      changes?: Record<string, { from: unknown; to: unknown }>;
      target?: string;
    };
    switch (entry.action) {
      case 'issue.created':
        return [t('activity.created', { actor })];
      case 'comment.created':
        return [t('activity.commented', { actor })];
      case 'link.added':
        return [t('activity.linked', { actor, target: payload.target ?? '' })];
      case 'link.removed':
        return [t('activity.unlinked', { actor, target: payload.target ?? '' })];
      case 'issue.updated':
        return Object.entries(payload.changes ?? {}).flatMap(([field, change]) => {
          if (field === 'title') return [t('activity.renamed', { actor })];
          if (field === 'labelIds') return [t('activity.changedLabels', { actor })];
          const label = FIELD_LABELS[field];
          if (!label) return [];
          return [
            t('activity.changed', {
              actor,
              field: t(`fields.${label as 'status'}`).toLowerCase(),
              from: value(field, change.from),
              to: value(field, change.to),
            }),
          ];
        });
      default:
        return [];
    }
  };

  return (
    <ol className="grid gap-2 text-sm">
      {data?.activity.flatMap((entry) =>
        lines(entry).map((line, i) => (
          <li key={`${entry.id}-${i}`} className="flex gap-3">
            <span
              className="w-28 shrink-0 text-xs text-muted-foreground"
              title={fmt.dateTime(entry.createdAt)}
            >
              {fmt.ago(entry.createdAt)}
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <span>{line}</span>
              {i === 0 && <ProvenanceBadge via={entry.via} />}
            </span>
          </li>
        )),
      )}
    </ol>
  );
}
