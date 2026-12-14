import type { DocumentContent, Issue } from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Editor as TiptapEditor } from '@tiptap/react';
import { KanbanSquare, ListTodo } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button.tsx';
import { Dialog } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { api, ApiError } from '@/lib/api.ts';
import { viewsQuery } from '@/lib/queries.ts';
import { Editor } from './editor.tsx';
import { docBlockExtensions, DocBlocksContext } from './doc-blocks.tsx';
import { caretColor, useCollabSession } from './collab.ts';

const SAVE_DELAY = 800;

type SavedDocument = { content: DocumentContent; version: number };

/**
 * Document body editor with debounced autosave and optimistic locking.
 * `save`/`reload` are provided by the caller so the same component works for
 * issue descriptions and wiki pages. When `projectKey` is set, the editor also
 * supports embedded views and task references.
 */
export function DocumentEditor<TDoc extends SavedDocument>({
  document,
  editable,
  placeholder,
  mentionUsers,
  save,
  reload,
  onSaved,
  onLinkClick,
  projectKey,
  collab,
  uploadImage,
}: {
  document: TDoc;
  editable: boolean;
  placeholder?: string;
  mentionUsers?: { id: string; name: string }[];
  save: (content: DocumentContent, version: number) => Promise<TDoc>;
  /** Fetches the latest document (used to resolve version conflicts). */
  reload: () => Promise<TDoc>;
  onSaved?: (saved: TDoc) => void;
  onLinkClick?: (href: string) => void;
  /** Enables document block nodes (view embeds, task refs). */
  projectKey?: string;
  /** Enables Yjs collaborative editing for this document (ignored when `editable` is false). */
  collab?: { documentId: string; user: { id: string; name: string } };
  /** Uploads an inline image and resolves to its attachment id. */
  uploadImage?: (file: File) => Promise<string>;
}) {
  const { t } = useTranslation('common');
  const version = useRef(document.version);
  const pending = useRef<DocumentContent | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'conflict'>('idle');
  const [savedVersion, setSavedVersion] = useState(document.version);
  const [dirty, setDirty] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const [editor, setEditor] = useState<TiptapEditor | null>(null);
  const [embedOpen, setEmbedOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const collabSession = useCollabSession(collab && editable ? collab.documentId : undefined);

  // Adopt newer versions saved elsewhere while there are no local edits.
  // Skipped in collab mode: the Yjs doc is the source of truth and remounting would drop the session.
  if (!collab && document.version > savedVersion && !dirty && state === 'idle') {
    setSavedVersion(document.version);
    setEditorKey((k) => k + 1);
  }
  useEffect(() => {
    if (!pending.current) version.current = savedVersion;
  }, [savedVersion]);

  const flush = async () => {
    const content = pending.current;
    if (!content) return;
    pending.current = null;
    setState('saving');
    try {
      const saved = await save(content, version.current);
      version.current = saved.version;
      setSavedVersion(saved.version);
      if (!pending.current) setDirty(false);
      onSaved?.(saved);
      setState('idle');
    } catch (error) {
      setState(error instanceof ApiError && error.code === 'VERSION_CONFLICT' ? 'conflict' : 'idle');
    }
  };

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      void flush();
    },
    // Flush pending edits on unmount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const withBlocks = Boolean(projectKey) && editable;
  const toolbarExtra = withBlocks ? (
    <>
      <ToolButton title={t('docblocks.embed')} onClick={() => setEmbedOpen(true)}>
        <KanbanSquare className="size-4" />
      </ToolButton>
      <ToolButton
        title={t('docblocks.task')}
        onClick={() => {
          const { from, to, empty } = editor?.state.selection ?? { from: 0, to: 0, empty: true };
          setTaskTitle(empty ? '' : editor!.state.doc.textBetween(from, to, ' ').slice(0, 200));
          setTaskOpen(true);
        }}
      >
        <ListTodo className="size-4" />
      </ToolButton>
    </>
  ) : undefined;

  return (
    <DocBlocksContext.Provider value={projectKey ?? null}>
      <div className="grid gap-2">
        {collab && editable && !collabSession ? (
          <div className="min-h-32 animate-pulse rounded-md bg-muted/40" />
        ) : (
          <Editor
            key={editorKey}
            content={document.content}
            editable={editable && state !== 'conflict'}
            placeholder={placeholder}
            mentionUsers={mentionUsers}
            onLinkClick={onLinkClick}
            extraExtensions={withBlocks ? docBlockExtensions : undefined}
            toolbarExtra={toolbarExtra}
            onReady={setEditor}
            uploadImage={uploadImage}
            collab={
              collabSession && collab
                ? {
                    document: collabSession.document,
                    provider: collabSession.provider,
                    user: { name: collab.user.name, color: caretColor(collab.user.id) },
                  }
                : undefined
            }
            onChange={
              collabSession
                ? undefined
                : (content) => {
                    pending.current = content;
                    setDirty(true);
                    if (timer.current) clearTimeout(timer.current);
                    timer.current = setTimeout(() => void flush(), SAVE_DELAY);
                  }
            }
          />
        )}
        {state === 'saving' && <span className="text-xs text-muted-foreground">{t('editor.saving')}</span>}
        {state === 'conflict' && (
          <div className="flex items-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <span className="flex-1">{t('editor.conflict')}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const fresh = await reload();
                version.current = fresh.version;
                setSavedVersion(fresh.version);
                setDirty(false);
                setState('idle');
                setEditorKey((k) => k + 1);
              }}
            >
              {t('editor.reload')}
            </Button>
          </div>
        )}
      </div>
      {embedOpen && projectKey && (
        <EmbedViewDialog projectKey={projectKey} editor={editor} onClose={() => setEmbedOpen(false)} />
      )}
      {taskOpen && projectKey && (
        <CreateTaskDialog
          projectKey={projectKey}
          editor={editor}
          initialTitle={taskTitle}
          onClose={() => setTaskOpen(false)}
        />
      )}
    </DocBlocksContext.Provider>
  );
}

function ToolButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      {children}
    </button>
  );
}

function EmbedViewDialog({
  projectKey,
  editor,
  onClose,
}: {
  projectKey: string;
  editor: TiptapEditor | null;
  onClose: () => void;
}) {
  const { t } = useTranslation('common');
  const { data } = useQuery({ ...viewsQuery(projectKey), enabled: true });
  const views = data?.views ?? [];
  return (
    <Dialog open onClose={onClose} title={t('docblocks.pickView')}>
      {views.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('docblocks.noViews')}</p>
      ) : (
        <ul className="grid max-h-80 gap-1 overflow-y-auto">
          {views.map((view) => (
            <li key={view.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => {
                  editor
                    ?.chain()
                    .focus()
                    .insertContent({ type: 'viewEmbed', attrs: { viewId: view.id } })
                    .run();
                  onClose();
                }}
              >
                <KanbanSquare className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{view.name}</span>
                <span className="text-xs text-muted-foreground">{view.layout}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function CreateTaskDialog({
  projectKey,
  editor,
  initialTitle,
  onClose,
}: {
  projectKey: string;
  editor: TiptapEditor | null;
  initialTitle: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('common');
  const { t: tc } = useTranslation('common');
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(initialTitle);
  const create = useMutation({
    mutationFn: () =>
      api<Issue>(`/projects/${projectKey}/issues`, { method: 'POST', body: { title: title.trim() } }),
    onSuccess: (issue) => {
      editor
        ?.chain()
        .focus()
        .insertContent({ type: 'taskRef', attrs: { issueKey: issue.key } })
        .run();
      void queryClient.invalidateQueries({ queryKey: ['pages', projectKey] });
      void queryClient.invalidateQueries({ queryKey: ['view-run', projectKey] });
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t('docblocks.task')}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) create.mutate();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="task-title">{t('docblocks.taskTitle')}</Label>
          <Input
            id="task-title"
            autoFocus
            required
            maxLength={500}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" disabled={create.isPending || !title.trim()}>
            {t('docblocks.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
