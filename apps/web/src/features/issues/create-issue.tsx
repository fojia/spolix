import { type DocumentContent, PRIORITIES, type Priority } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, Suspense, useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Dialog } from '@/components/ui/dialog.tsx';
import { Select } from '@/components/ui/input.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { Label } from '@/components/ui/label.tsx';
import { projectsQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { EMPTY_DOC, Editor } from '../editor/editor.tsx';
import { issueTemplates } from './issue-templates.ts';
import { useProject } from '../projects/use-project.ts';
import { useCreateIssue } from './use-issue-actions.ts';

type Open = (projectKey?: string) => void;
const CreateIssueContext = createContext<Open>(() => {});

export const useCreateIssueDialog = () => useContext(CreateIssueContext);

export function CreateIssueProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ projectKey?: string } | null>(null);
  return (
    <CreateIssueContext.Provider value={(projectKey) => setState({ projectKey })}>
      {children}
      {state && <CreateIssueDialog initialProject={state.projectKey} onClose={() => setState(null)} />}
    </CreateIssueContext.Provider>
  );
}

function CreateIssueDialog({ initialProject, onClose }: { initialProject?: string; onClose: () => void }) {
  const { t } = useTranslation('issues');
  const { data } = useQuery(projectsQuery);
  const writable = (data?.projects ?? []).filter((p) => p.myRole !== 'viewer' && !p.archivedAt);
  const [projectKey, setProjectKey] = useState(initialProject);
  const selected = projectKey ?? writable[0]?.key;

  return (
    <Dialog open onClose={onClose} title={t('new')} className="max-w-2xl">
      <div className="grid gap-2">
        <Label htmlFor="project">{t('fields.project')}</Label>
        <Select id="project" value={selected ?? ''} onChange={(e) => setProjectKey(e.target.value)}>
          {writable.map((p) => (
            <option key={p.id} value={p.key}>
              {p.key} · {p.name}
            </option>
          ))}
        </Select>
      </div>
      {selected && (
        <Suspense
          fallback={
            <div className="grid gap-3" aria-hidden>
              <Skeleton className="h-9" />
              <Skeleton className="h-40" />
            </div>
          }
        >
          <CreateIssueForm key={selected} projectKey={selected} onClose={onClose} />
        </Suspense>
      )}
    </Dialog>
  );
}

function CreateIssueForm({ projectKey, onClose }: { projectKey: string; onClose: () => void }) {
  const { t } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const project = useProject(projectKey);
  const create = useCreateIssue(projectKey);
  const standardTypes = project.visibleTypes.filter((ty) => ty.level !== 'subtask');
  const [form, setForm] = useState({
    title: '',
    typeId: standardTypes.find((ty) => ty.level === 'standard')?.id ?? '',
    assigneeId: '',
    priority: 'none' as Priority,
  });
  const [content, setContent] = useState<DocumentContent>(EMPTY_DOC);
  const [initialContent, setInitialContent] = useState<DocumentContent>(EMPTY_DOC);
  const [templateId, setTemplateId] = useState('');
  const [another, setAnother] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const templates = issueTemplates(t);

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(
          {
            title: form.title.trim(),
            typeId: form.typeId,
            priority: form.priority,
            assigneeId: form.assigneeId || null,
            content,
          },
          {
            onSuccess: () => {
              if (!another) return onClose();
              setForm((f) => ({ ...f, title: '' }));
              setContent(EMPTY_DOC);
              setInitialContent(EMPTY_DOC);
              setTemplateId('');
              setEditorKey((k) => k + 1);
            },
          },
        );
      }}
    >
      <Field
        label={t('fields.title')}
        name="title"
        required
        autoFocus
        maxLength={500}
        placeholder={t('titlePlaceholder')}
        value={form.title}
        onChange={(e) => setForm({ ...form, title: e.target.value })}
      />
      <div className="grid grid-cols-3 gap-3">
        <div className="grid gap-2">
          <Label htmlFor="new-type">{t('fields.type')}</Label>
          <Select
            id="new-type"
            value={form.typeId}
            onChange={(e) => setForm({ ...form, typeId: e.target.value })}
          >
            {standardTypes.map((ty) => (
              <option key={ty.id} value={ty.id}>
                {ty.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="new-assignee">{t('fields.assignee')}</Label>
          <Select
            id="new-assignee"
            value={form.assigneeId}
            onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
          >
            <option value="">{t('unassigned')}</option>
            {project.people
              .filter((p) => p.isActive)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="new-priority">{t('fields.priority')}</Label>
          <Select
            id="new-priority"
            value={form.priority}
            onChange={(e) => setForm({ ...form, priority: e.target.value as Priority })}
          >
            {[...PRIORITIES].reverse().map((p) => (
              <option key={p} value={p}>
                {t(`priority.${p}`)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="new-template">{t('templates.label')}</Label>
        <Select
          id="new-template"
          value={templateId}
          onChange={(e) => {
            const template = templates.find((tp) => tp.id === e.target.value);
            // Confirm only when the user actually edited the description; switching
            // between templates with untouched template content replaces silently.
            const currentTemplate = templates.find((tp) => tp.id === templateId);
            const pristine = [EMPTY_DOC, currentTemplate?.content]
              .filter(Boolean)
              .some((base) => JSON.stringify(content) === JSON.stringify(base));
            if (!pristine && !confirm(t('templates.overwriteConfirm'))) {
              e.target.value = templateId;
              return;
            }
            setTemplateId(e.target.value);
            const next = template?.content ?? EMPTY_DOC;
            setContent(next);
            setInitialContent(next);
            setEditorKey((k) => k + 1);
          }}
        >
          <option value="">{t('templates.blank')}</option>
          {templates.map((tp) => (
            <option key={tp.id} value={tp.id}>
              {tp.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="max-h-80 overflow-y-auto rounded-md border p-3">
        <Editor
          key={editorKey}
          content={initialContent}
          placeholder={t('descriptionPlaceholder')}
          mentionUsers={project.people.filter((p) => p.isActive).map((p) => ({ id: p.id, name: p.name }))}
          onChange={(doc) => setContent(doc)}
        />
      </div>
      <FormError>{errorMessage(create.error)}</FormError>
      <div className="flex items-center justify-between gap-4">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={another} onChange={(e) => setAnother(e.target.checked)} />
          {t('createAnother')}
        </label>
        <Button type="submit" disabled={create.isPending}>
          {t('create')}
        </Button>
      </div>
    </form>
  );
}
