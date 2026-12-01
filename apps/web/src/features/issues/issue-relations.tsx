import { type IssueDetails, LINK_TYPES, type LinkType, type SearchResult } from '@app/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FileText, MessageSquare, Plus, X } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormError } from '@/components/form.tsx';
import { StatusProgress, TypeIcon } from '@/components/issue-icons.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input, Select } from '@/components/ui/input.tsx';
import { api } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import type { ProjectContext } from '../projects/use-project.ts';
import { useCreateIssue, useInvalidateIssue } from './use-issue-actions.ts';

export function IssueChildren({
  details,
  project,
  onOpen,
}: {
  details: IssueDetails;
  project: ProjectContext;
  onOpen: (key: string) => void;
}) {
  const { t } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const { issue, children } = details;
  const level = project.typeById.get(issue.typeId)?.level;
  const [title, setTitle] = useState('');
  const create = useCreateIssue(project.project.key, issue.key);
  if (level === 'subtask') return null;
  const childType =
    level === 'epic'
      ? project.issueTypes.find((ty) => ty.level === 'standard')
      : project.issueTypes.find((ty) => ty.level === 'subtask');

  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-medium">{level === 'epic' ? t('children') : t('subtasks')}</h3>
      {children.length > 0 && (
        <div className="overflow-hidden rounded-md border">
          {children.map((child) => {
            const status = project.statusById.get(child.statusId);
            const type = project.typeById.get(child.typeId);
            return (
              <button
                key={child.id}
                type="button"
                onClick={() => onOpen(child.key)}
                className="flex w-full items-center gap-2 border-b px-3 py-2 text-left text-sm last:border-b-0 hover:bg-accent/50"
              >
                {type && <TypeIcon icon={type.icon} />}
                <span className="font-mono text-xs text-muted-foreground">{child.key}</span>
                <span className="flex-1 truncate">{child.title}</span>
                {status && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <StatusProgress category={status.category} color={status.color} />
                    {status.name}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {project.canWrite && childType && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            create.mutate(
              { title: title.trim(), typeId: childType.id, parentId: issue.id },
              { onSuccess: () => setTitle('') },
            );
          }}
        >
          <Input
            className="h-8"
            placeholder={level === 'epic' ? t('addChild') : t('addSubtask')}
            value={title}
            maxLength={500}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={create.isPending}
            aria-label={t('create')}
          >
            <Plus className="size-4" />
          </Button>
        </form>
      )}
      <FormError>{errorMessage(create.error)}</FormError>
    </section>
  );
}

export function IssueLinks({
  details,
  project,
  onOpen,
}: {
  details: IssueDetails;
  project: ProjectContext;
  onOpen: (key: string) => void;
}) {
  const { t } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const invalidate = useInvalidateIssue();
  const { issue, links } = details;
  const [adding, setAdding] = useState(false);
  const [type, setType] = useState<LinkType>('relates');
  const [targetKey, setTargetKey] = useState('');
  const [highlight, setHighlight] = useState(-1);
  const [suggestionsOpen, setSuggestionsOpen] = useState(true);
  const deferredKey = useDeferredValue(targetKey.trim());
  const { data: matches } = useQuery({
    queryKey: ['search', deferredKey],
    queryFn: () => api<SearchResult>(`/search?q=${encodeURIComponent(deferredKey)}`),
    enabled: adding && deferredKey.length >= 2,
  });
  const linkedIds = new Set(links.map((l) => l.issue.id));
  const suggestions = (matches?.issues ?? [])
    .filter((i) => i.id !== issue.id && !linkedIds.has(i.id))
    .slice(0, 8);
  const showSuggestions = suggestionsOpen && suggestions.length > 0;
  const listboxId = 'issue-link-suggestions';
  const optionId = (index: number) => `${listboxId}-${index}`;
  const done = () => invalidate(project.project.key, issue.key);
  const add = useMutation({
    mutationFn: (key?: string) =>
      api(`/issues/${issue.key}/links`, {
        method: 'POST',
        body: { type, targetKey: (key ?? targetKey).trim() },
      }),
    onSuccess: () => {
      setTargetKey('');
      setAdding(false);
      done();
    },
  });
  const remove = useMutation({
    mutationFn: (linkId: string) => api(`/issues/${issue.key}/links/${linkId}`, { method: 'DELETE' }),
    onSuccess: done,
  });

  if (links.length === 0 && !project.canWrite) return null;
  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{t('links.title')}</h3>
        {project.canWrite && !adding && (
          <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-4" />
            {t('links.add')}
          </Button>
        )}
      </div>
      {links.map((link) => (
        <div key={link.id} className="flex items-center gap-2 text-sm">
          <span className="w-32 shrink-0 text-muted-foreground">
            {t(`links.${link.type}_${link.direction}`)}
          </span>
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
            onClick={() => onOpen(link.issue.key)}
          >
            <span className="font-mono text-xs text-muted-foreground">{link.issue.key}</span>
            <span className="truncate">{link.issue.title}</span>
          </button>
          {project.canWrite && (
            <button
              type="button"
              title={t('links.remove')}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => remove.mutate(link.id)}
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      ))}
      {adding && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Select
            aria-label={t('links.title')}
            className="h-8 w-40"
            value={type}
            onChange={(e) => setType(e.target.value as LinkType)}
          >
            {LINK_TYPES.map((lt) => (
              <option key={lt} value={lt}>
                {t(`links.${lt}_outward`)}
              </option>
            ))}
          </Select>
          <div className="relative flex-1">
            <Input
              autoFocus
              className="h-8"
              required
              role="combobox"
              aria-expanded={showSuggestions}
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-activedescendant={highlight >= 0 ? optionId(highlight) : undefined}
              placeholder={t('links.targetKey', { key: project.project.key })}
              value={targetKey}
              onChange={(e) => {
                setTargetKey(e.target.value);
                setHighlight(-1);
                setSuggestionsOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (!showSuggestions) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setSuggestionsOpen(false);
                  return;
                }
                if (!showSuggestions) return;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const delta = e.key === 'ArrowDown' ? 1 : -1;
                  setHighlight((h) => (h + delta + suggestions.length) % suggestions.length);
                } else if (e.key === 'Enter' && highlight >= 0) {
                  e.preventDefault();
                  add.mutate(suggestions[highlight]!.key);
                }
              }}
              onBlur={() => setSuggestionsOpen(false)}
              onFocus={() => setSuggestionsOpen(true)}
            />
            {showSuggestions && (
              <div
                id={listboxId}
                role="listbox"
                className="absolute left-0 top-full z-20 mt-1 grid w-full gap-0.5 rounded-md border bg-card p-1 shadow-pop"
              >
                {suggestions.map((i, index) => (
                  <button
                    key={i.id}
                    id={optionId(index)}
                    type="button"
                    role="option"
                    aria-selected={index === highlight}
                    className={cn(
                      'flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent',
                      index === highlight && 'bg-accent',
                    )}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => add.mutate(i.key)}
                  >
                    <span className="font-mono text-xs text-muted-foreground">{i.key}</span>
                    <span className="truncate">{i.title}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <Button type="submit" size="sm" disabled={add.isPending}>
            {t('links.add')}
          </Button>
        </form>
      )}
      <FormError>{errorMessage(add.error)}</FormError>
    </section>
  );
}

export function IssueBacklinks({
  details,
  onOpen,
}: {
  details: IssueDetails;
  onOpen: (key: string) => void;
}) {
  const { t } = useTranslation('issues');
  // Page mentions are listed in the Pages section instead.
  const backlinks = details.backlinks.filter((link) => link.kind !== 'page_document');
  if (backlinks.length === 0) return null;
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-medium">{t('backlinks.title')}</h3>
      {backlinks.map((link) => {
        const suffix = t(
          link.kind === 'comment'
            ? 'backlinks.inComment'
            : link.kind === 'page_document'
              ? 'backlinks.inPage'
              : 'backlinks.inDocument',
        );
        const body = (
          <>
            {link.kind === 'comment' ? (
              <MessageSquare className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <FileText className="size-4 shrink-0 text-muted-foreground" />
            )}
            {link.issueKey && (
              <span className="font-mono text-xs text-muted-foreground">{link.issueKey}</span>
            )}
            <span className="min-w-0 flex-1 truncate text-left">{link.issueTitle ?? link.pageTitle}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{suffix}</span>
          </>
        );
        const className = 'flex items-center gap-2 text-sm hover:underline';
        if (link.kind === 'page_document' && link.pageId) {
          return (
            <Link key={link.id} to="/wiki/$pageId" params={{ pageId: link.pageId }} className={className}>
              {body}
            </Link>
          );
        }
        if (!link.issueKey) return null;
        return (
          <button key={link.id} type="button" onClick={() => onOpen(link.issueKey!)} className={className}>
            {body}
          </button>
        );
      })}
    </section>
  );
}
