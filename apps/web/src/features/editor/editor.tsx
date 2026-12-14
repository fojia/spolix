import type { DocumentContent } from '@app/shared';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { Collaboration } from '@tiptap/extension-collaboration';
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import type { Doc as YDoc } from 'yjs';
import {
  type JSONContent,
  type Editor as TiptapEditor,
  EditorContent,
  useEditor,
  useEditorState,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import type { Extensions } from '@tiptap/core';
import type { ReactNode } from 'react';
import {
  Bold,
  Code,
  Heading2,
  Heading3,
  Italic,
  ImagePlus,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  type LucideIcon,
  Quote,
  SquareCode,
  Strikethrough,
  Table,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { cn } from '@/lib/utils.ts';
import { mentionExtension, mentionNode, type MentionUser } from './mention.tsx';
import { IMAGE_TYPES, imageNode, uploadAndInsertImage } from './image.tsx';
import { pageRefEditing, pageRefNode } from './page-ref.tsx';

const baseExtensions = (
  placeholder: string | undefined,
  mentionUsers: MentionUser[] | undefined,
  collab = false,
) => [
  StarterKit.configure({
    link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] },
    undoRedo: collab ? false : undefined,
  }),
  mentionUsers?.length ? mentionExtension(mentionUsers) : mentionNode,
  pageRefNode,
  imageNode,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  Placeholder.configure({ placeholder: placeholder ?? '' }),
];

export function Editor({
  content,
  onChange,
  editable = true,
  placeholder,
  autofocus,
  toolbar = true,
  className,
  onSubmit,
  mentionUsers,
  onLinkClick,
  extraExtensions,
  toolbarExtra,
  onReady,
  collab,
  uploadImage,
}: {
  content: DocumentContent;
  onChange?: (content: DocumentContent, isEmpty: boolean) => void;
  editable?: boolean;
  placeholder?: string;
  autofocus?: boolean;
  toolbar?: boolean;
  className?: string;
  /** Called on Ctrl/Cmd+Enter. */
  onSubmit?: () => void;
  /** Users offered by the @-mention picker. */
  mentionUsers?: MentionUser[];
  /** Called on plain clicks on links; return nothing — default is prevented. */
  onLinkClick?: (href: string) => void;
  /** Additional Tiptap extensions (e.g. document block nodes). */
  extraExtensions?: Extensions;
  /** Extra controls appended to the formatting toolbar. */
  toolbarExtra?: ReactNode;
  /** Called with the editor instance once created (and null on unmount). */
  onReady?: (editor: TiptapEditor | null) => void;
  /** Yjs collaboration session; `content` and `onChange` are ignored in this mode. */
  collab?: { document: YDoc; provider: HocuspocusProvider; user: { name: string; color: string } };
  /** Uploads an image and resolves to its attachment id; enables paste, drop and toolbar insertion. */
  uploadImage?: (file: File) => Promise<string>;
}) {
  const onChangeRef = useRef(onChange);
  const onSubmitRef = useRef(onSubmit);
  const onLinkClickRef = useRef(onLinkClick);
  const onReadyRef = useRef(onReady);
  const uploadImageRef = useRef(uploadImage);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const errorMessage = useErrorMessage();
  useEffect(() => {
    onChangeRef.current = onChange;
    onSubmitRef.current = onSubmit;
    onLinkClickRef.current = onLinkClick;
    onReadyRef.current = onReady;
    uploadImageRef.current = uploadImage;
  });

  const editor = useEditor({
    extensions: [
      ...baseExtensions(placeholder, mentionUsers, Boolean(collab)),
      ...(editable ? [pageRefEditing()] : []),
      ...(collab
        ? [
            Collaboration.configure({ document: collab.document }),
            CollaborationCaret.configure({ provider: collab.provider, user: collab.user }),
          ]
        : []),
      ...(extraExtensions ?? []),
    ],
    content: collab ? undefined : (content as JSONContent),
    editable,
    autofocus: autofocus ? 'end' : false,
    immediatelyRender: true,
    editorProps: {
      attributes: { class: 'prose-editor focus:outline-none' },
      handleKeyDown: (_view, event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && onSubmitRef.current) {
          onSubmitRef.current();
          return true;
        }
        return false;
      },
      handlePaste: (view, event) => {
        const upload = uploadImageRef.current;
        if (!upload) return false;
        const images = [...(event.clipboardData?.files ?? [])].filter((file) => IMAGE_TYPES.has(file.type));
        if (!images.length) return false;
        event.preventDefault();
        setUploadError(null);
        for (const file of images) {
          void uploadAndInsertImage(view, file, upload).catch((error: unknown) => setUploadError(error));
        }
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const upload = uploadImageRef.current;
        if (!upload || moved) return false;
        const images = [...(event.dataTransfer?.files ?? [])].filter((file) => IMAGE_TYPES.has(file.type));
        if (!images.length) return false;
        event.preventDefault();
        setUploadError(null);
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        for (const file of images) {
          void uploadAndInsertImage(view, file, upload, pos).catch((error: unknown) => setUploadError(error));
        }
        return true;
      },
      handleClick: (_view, _pos, event) => {
        if (event.metaKey || event.ctrlKey || event.button !== 0) return false;
        const anchor = (event.target as HTMLElement | null)?.closest?.('a');
        const href = anchor?.getAttribute('href');
        if (!href || !onLinkClickRef.current) return false;
        onLinkClickRef.current(href);
        return true;
      },
    },
    onUpdate: ({ editor }) => onChangeRef.current?.(editor.getJSON() as DocumentContent, editor.isEmpty),
  });

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  useEffect(() => {
    onReadyRef.current?.(editor);
    return () => onReadyRef.current?.(null);
  }, [editor]);

  return (
    <div className={cn('grid min-w-0 gap-2', className)}>
      {editable && toolbar && editor && (
        <Toolbar
          editor={editor}
          extra={toolbarExtra}
          uploadImage={uploadImage}
          onUploadStart={() => setUploadError(null)}
          onUploadError={setUploadError}
        />
      )}
      <EditorContent editor={editor} />
      {uploadError !== null && (
        <p className="text-xs text-destructive">{String(errorMessage(uploadError))}</p>
      )}
    </div>
  );
}

export const EMPTY_DOC: DocumentContent = { type: 'doc', content: [] };

function Toolbar({
  editor,
  extra,
  uploadImage,
  onUploadStart,
  onUploadError,
}: {
  editor: TiptapEditor;
  extra?: ReactNode;
  uploadImage?: (file: File) => Promise<string>;
  onUploadStart: () => void;
  onUploadError: (error: unknown) => void;
}) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      codeBlock: e.isActive('codeBlock'),
      link: e.isActive('link'),
    }),
  });
  const chain = () => editor.chain().focus();
  const buttons: [LucideIcon, boolean, () => void, string][] = [
    [Bold, state.bold, () => chain().toggleBold().run(), 'Bold'],
    [Italic, state.italic, () => chain().toggleItalic().run(), 'Italic'],
    [Strikethrough, state.strike, () => chain().toggleStrike().run(), 'Strikethrough'],
    [Code, state.code, () => chain().toggleCode().run(), 'Code'],
    [Heading2, state.h2, () => chain().toggleHeading({ level: 2 }).run(), 'Heading 2'],
    [Heading3, state.h3, () => chain().toggleHeading({ level: 3 }).run(), 'Heading 3'],
    [List, state.bullet, () => chain().toggleBulletList().run(), 'Bullet list'],
    [ListOrdered, state.ordered, () => chain().toggleOrderedList().run(), 'Numbered list'],
    [ListChecks, state.task, () => chain().toggleTaskList().run(), 'Checklist'],
    [Quote, state.quote, () => chain().toggleBlockquote().run(), 'Quote'],
    [SquareCode, state.codeBlock, () => chain().toggleCodeBlock().run(), 'Code block'],
    [Table, false, () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), 'Table'],
  ];
  return (
    <div className="relative flex min-w-0 flex-wrap gap-0.5 rounded-md border bg-muted/30 p-0.5">
      {buttons.map(([Icon, active, run, label]) => (
        <button
          key={label}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={active}
          onMouseDown={(e) => e.preventDefault()}
          onClick={run}
          className={cn(
            'rounded p-1.5 max-sm:p-2.5 text-muted-foreground hover:bg-accent hover:text-foreground',
            active && 'bg-accent text-foreground',
          )}
        >
          <Icon className="size-4" />
        </button>
      ))}
      {uploadImage && (
        <ImageControl
          editor={editor}
          uploadImage={uploadImage}
          onUploadStart={onUploadStart}
          onUploadError={onUploadError}
        />
      )}
      <LinkControl editor={editor} active={state.link} />
      {extra}
    </div>
  );
}

function ImageControl({
  editor,
  uploadImage,
  onUploadStart,
  onUploadError,
}: {
  editor: TiptapEditor;
  uploadImage: (file: File) => Promise<string>;
  onUploadStart: () => void;
  onUploadError: (error: unknown) => void;
}) {
  const { t } = useTranslation('common');
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) {
            onUploadStart();
            void uploadAndInsertImage(editor.view, file, uploadImage).catch(onUploadError);
          }
        }}
      />
      <button
        type="button"
        title={t('editor.image')}
        aria-label={t('editor.image')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => inputRef.current?.click()}
        className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <ImagePlus className="size-4" />
      </button>
    </>
  );
}

const LINK_HREF = /^(https?:\/\/|mailto:|\/)/i;

/** Toolbar link button with a small popover to add, edit or remove a link on the selection. */
function LinkControl({ editor, active }: { editor: TiptapEditor; active: boolean }) {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState('');
  const valid = LINK_HREF.test(href.trim());

  const apply = () => {
    const value = href.trim();
    if (!LINK_HREF.test(value)) return;
    if (editor.state.selection.empty) {
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'text',
          text: value,
          marks: [{ type: 'link', attrs: { href: value } }],
        })
        .run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: value }).run();
    }
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        title={t('editor.link')}
        aria-label={t('editor.link')}
        aria-pressed={active}
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) setOpen(false);
          else {
            setHref((editor.getAttributes('link').href as string | undefined) ?? '');
            setOpen(true);
          }
        }}
        className={cn(
          'rounded p-1.5 max-sm:p-2.5 text-muted-foreground hover:bg-accent hover:text-foreground',
          active && 'bg-accent text-foreground',
        )}
      >
        <Link2 className="size-4" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-20 mt-1 flex w-72 items-center gap-1 rounded-md border bg-popover p-1.5 shadow-md">
          <input
            autoFocus
            value={href}
            onChange={(e) => setHref(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                apply();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
                editor.commands.focus();
              }
            }}
            placeholder={t('editor.linkUrl')}
            aria-label={t('editor.linkUrl')}
            className="min-w-0 flex-1 rounded bg-transparent px-1.5 py-1 text-sm focus:outline-none"
          />
          <button
            type="button"
            disabled={!valid}
            onClick={apply}
            className="rounded px-2 py-1 text-sm hover:bg-accent disabled:opacity-40"
          >
            {t('editor.linkApply')}
          </button>
          {active && (
            <button
              type="button"
              onClick={() => {
                editor.chain().focus().extendMarkRange('link').unsetLink().run();
                setOpen(false);
              }}
              className="rounded px-2 py-1 text-sm text-destructive hover:bg-accent"
            >
              {t('editor.linkRemove')}
            </button>
          )}
        </div>
      )}
    </>
  );
}
