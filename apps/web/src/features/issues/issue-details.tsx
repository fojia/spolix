import { type Attachment, type Issue, type IssueDocument, parseIssueKey } from '@app/shared';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Link2,
  Maximize2,
  PanelRight,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormError } from '@/components/form.tsx';
import { TypeIcon } from '@/components/issue-icons.tsx';
import { Button } from '@/components/ui/button.tsx';
import { api, uploadFile } from '@/lib/api.ts';
import { useHotkey } from '@/lib/hotkeys.ts';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { issueQuery, meQuery } from '@/lib/queries.ts';
import { pushRecent } from '@/lib/recent-issues.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { cn } from '@/lib/utils.ts';
import { DocumentEditor } from '../editor/document-editor.tsx';
import { useOpenDocLink } from '../editor/use-open-doc-link.ts';
import { useProject } from '../projects/use-project.ts';
import { IssueAttachments } from './issue-attachments.tsx';
import { IssueDiscussion } from './issue-discussion.tsx';
import { IssueProperties, IssuePropertyChips } from './issue-properties.tsx';
import { useIssueNeighbors } from './issue-nav.ts';
import { IssuePages } from './issue-pages.tsx';
import { IssueBacklinks, IssueChildren, IssueLinks } from './issue-relations.tsx';
import { IssueWatchers, WatchButton } from './issue-watchers.tsx';
import { useInvalidateIssue, useUpdateIssue } from './use-issue-actions.ts';

const INSPECTOR_KEY = 'spolix-issue-inspector';

function readInspector() {
  try {
    return localStorage.getItem(INSPECTOR_KEY) === 'open';
  } catch {
    return false;
  }
}

export function IssueDetailsView({
  issueKey,
  onOpen,
  onClose,
}: {
  issueKey: string;
  onOpen: (key: string) => void;
  /** Shown as a drawer when provided; full page otherwise. */
  onClose?: () => void;
}) {
  const projectKey = parseIssueKey(issueKey)?.projectKey ?? '';
  const project = useProject(projectKey);
  const { data: details } = useSuspenseQuery(issueQuery(issueKey));
  const { data: me } = useQuery(meQuery);
  const { t } = useTranslation('issues');
  useDocumentTitle(details ? `${issueKey} ${details.issue.title}` : issueKey);
  const { t: tc } = useTranslation();
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const openDocLink = useOpenDocLink(onOpen);
  const invalidate = useInvalidateIssue();
  const update = useUpdateIssue(projectKey, issueKey);
  const issue = details.issue;
  const type = project.typeById.get(issue.typeId);
  const { prev, next } = useIssueNeighbors(issue.key);
  useHotkey('j', () => next && onOpen(next));
  useHotkey('k', () => prev && onOpen(prev));
  useEffect(() => {
    if (me?.user.id) pushRecent(me.user.id, { key: issue.key, title: issue.title });
  }, [me?.user.id, issue.key, issue.title]);
  const mentionUsers = project.people.filter((p) => p.isActive).map((p) => ({ id: p.id, name: p.name }));
  const [title, setTitle] = useState(issue.title);
  const [titleSource, setTitleSource] = useState(issue.title);
  const [copied, setCopied] = useState(false);
  const [copiedAi, setCopiedAi] = useState(false);
  const [copyAiError, setCopyAiError] = useState<unknown>(null);
  const [inspector, setInspector] = useState(readInspector);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);
  const toggleInspector = () => {
    const next = !inspector;
    setInspector(next);
    try {
      localStorage.setItem(INSPECTOR_KEY, next ? 'open' : 'closed');
    } catch {
      // storage unavailable
    }
  };
  const sprint = issue.sprintId ? project.sprintById.get(issue.sprintId) : null;
  if (titleSource !== issue.title) {
    setTitleSource(issue.title);
    setTitle(issue.title);
  }

  const remove = useMutation({
    mutationFn: () => api(`/issues/${issueKey}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate(projectKey);
      if (onClose) onClose();
      else void navigate({ to: '/p/$key', params: { key: projectKey } });
    },
  });

  const clone = useMutation({
    mutationFn: () =>
      api<Issue>(`/projects/${projectKey}/issues`, {
        method: 'POST',
        body: {
          title: t('cloneTitle', { title: issue.title }),
          typeId: issue.typeId,
          priority: issue.priority,
          assigneeId: issue.assigneeId,
          labelIds: issue.labelIds,
          estimate: issue.estimate,
          dueDate: issue.dueDate,
          sprintId: issue.sprintId,
          parentId: issue.parentId,
          customValues: issue.customValues,
          content: details.document.content,
        },
      }),
    onSuccess: (created) => {
      invalidate(projectKey);
      onOpen(created.key);
    },
  });

  const saveTitle = () => {
    const next = title.trim();
    if (next && next !== issue.title) update.mutate({ title: next });
    else setTitle(issue.title);
  };

  const crumb = 'truncate text-sm text-muted-foreground';
  const separator = <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden />;

  return (
    <div
      className="mx-auto grid w-full min-w-0 max-w-4xl grid-cols-[minmax(0,1fr)] gap-6"
      data-issue-details={issue.key}
    >
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label={t('breadcrumbs')} className="flex min-w-0 items-center gap-1.5">
          <Link to="/p/$key" params={{ key: projectKey }} className={cn(crumb, 'hover:text-foreground')}>
            {project.project.name}
          </Link>
          {sprint && (
            <>
              {separator}
              <span className={cn(crumb, 'max-w-40')}>{sprint.name}</span>
            </>
          )}
          {details.parent && (
            <>
              {separator}
              <button
                type="button"
                className="shrink-0 font-mono text-xs text-muted-foreground hover:underline"
                title={details.parent.title}
                onClick={() => onOpen(details.parent!.key)}
              >
                {details.parent.key}
              </button>
            </>
          )}
          {separator}
          {type && <TypeIcon icon={type.icon} className="size-3.5" />}
          <span className="shrink-0 font-mono text-sm text-muted-foreground">{issue.key}</span>
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {prev && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 max-sm:size-9"
              title={`${t('prevIssue')} (${prev})`}
              onClick={() => onOpen(prev)}
            >
              <ChevronUp className="size-4" />
            </Button>
          )}
          {next && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 max-sm:size-9"
              title={`${t('nextIssue')} (${next})`}
              onClick={() => onOpen(next)}
            >
              <ChevronDown className="size-4" />
            </Button>
          )}
          <WatchButton details={details} />
          <Button
            variant="ghost"
            size="icon"
            className={cn('size-8 max-sm:size-9', inspector && 'bg-accent text-foreground')}
            title={t('inspector')}
            aria-label={t('inspector')}
            aria-pressed={inspector}
            onClick={toggleInspector}
          >
            <PanelRight className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 max-sm:size-9"
            title={copied ? tc('actions.copied') : t('copyLink')}
            onClick={async () => {
              await navigator.clipboard.writeText(
                new URL(`/issues/${issue.key}`, location.origin).toString(),
              );
              setCopied(true);
            }}
          >
            <Link2 className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 max-sm:size-9"
            title={copiedAi ? tc('actions.copied') : t('copyForAi')}
            onClick={async () => {
              try {
                const markdown = await api<string>(`/issues/${issue.key}/markdown`, { text: true });
                await navigator.clipboard.writeText(markdown);
                setCopiedAi(true);
                setTimeout(() => setCopiedAi(false), 2000);
              } catch (error) {
                setCopyAiError(error);
              }
            }}
          >
            <Bot className="size-4" />
          </Button>
          {onClose && (
            <Link to="/issues/$issueKey" params={{ issueKey: issue.key }} title={t('openFull')}>
              <Button variant="ghost" size="icon" className="size-8 max-sm:size-9">
                <Maximize2 className="size-4" />
              </Button>
            </Link>
          )}
          {project.canWrite && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 max-sm:size-9"
              title={t('duplicate')}
              disabled={clone.isPending}
              onClick={() => clone.mutate()}
            >
              <Copy className="size-4" />
            </Button>
          )}
          {project.canWrite && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 max-sm:size-9"
              title={t('delete')}
              onClick={() => confirm(t('deleteConfirm', { key: issue.key })) && remove.mutate()}
            >
              <Trash2 className="size-4" />
            </Button>
          )}
          {onClose && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 max-sm:size-9"
              title={t('close')}
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          )}
        </div>
      </div>

      <div className="grid min-w-0 gap-3">
        <textarea
          ref={titleRef}
          aria-label={t('fields.title')}
          className="w-full resize-none overflow-hidden bg-transparent text-2xl font-bold tracking-tight placeholder:text-muted-foreground focus:outline-none"
          rows={1}
          value={title}
          maxLength={500}
          readOnly={!project.canWrite}
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
        <IssuePropertyChips details={details} project={project} onChange={(patch) => update.mutate(patch)} />
        <FormError>{errorMessage(update.error ?? remove.error ?? copyAiError)}</FormError>
        {inspector && (
          <section aria-label={t('inspector')} className="rounded-lg border bg-card/50 p-4" data-inspector>
            <IssueProperties details={details} project={project} onChange={(patch) => update.mutate(patch)}>
              <IssueWatchers details={details} project={project} />
            </IssueProperties>
          </section>
        )}
      </div>

      <DocumentEditor
        document={details.document}
        editable={project.canWrite}
        placeholder={t('descriptionPlaceholder')}
        mentionUsers={mentionUsers}
        save={(content, version) =>
          api<IssueDocument>(`/issues/${issueKey}/document`, {
            method: 'PUT',
            body: { content, version },
          })
        }
        reload={async () =>
          (await queryClient.fetchQuery({ ...issueQuery(issueKey), staleTime: 0 })).document
        }
        onSaved={(saved) =>
          queryClient.setQueryData(issueQuery(issueKey).queryKey, (current) =>
            current ? { ...current, document: saved } : current,
          )
        }
        onLinkClick={openDocLink}
        projectKey={projectKey}
        uploadImage={
          project.canWrite
            ? async (file) =>
                (await uploadFile<Attachment>(`/issues/${issueKey}/attachments?inline=true`, file)).id
            : undefined
        }
        collab={
          project.canWrite && me?.user
            ? { documentId: details.document.documentId, user: { id: me.user.id, name: me.user.name } }
            : undefined
        }
      />

      <div className="grid min-w-0 gap-6 border-t pt-6">
        <IssueChildren details={details} project={project} onOpen={onOpen} />
        <IssueLinks details={details} project={project} onOpen={onOpen} />
        <IssuePages details={details} project={project} />
        <IssueBacklinks details={details} onOpen={onOpen} />
        <IssueAttachments issueKey={issue.key} project={project} />
        <IssueDiscussion details={details} project={project} mentionUsers={mentionUsers} />
      </div>
    </div>
  );
}
