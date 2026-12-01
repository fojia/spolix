import type { Attachment } from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Paperclip, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { api, uploadFile } from '@/lib/api.ts';
import { attachmentsQuery, issueQuery, meQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import type { ProjectContext } from '../projects/use-project.ts';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function IssueAttachments({ issueKey, project }: { issueKey: string; project: ProjectContext }) {
  const { t } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const { data } = useQuery(attachmentsQuery(issueKey));
  const { data: me } = useQuery(meQuery);
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: attachmentsQuery(issueKey).queryKey });
    void queryClient.invalidateQueries({ queryKey: issueQuery(issueKey).queryKey });
  };
  const upload = async (file: File) => {
    setUploading(true);
    setUploadError(null);
    try {
      await uploadFile<Attachment>(`/issues/${issueKey}/attachments`, file);
      refresh();
    } catch (error) {
      setUploadError(error);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };
  const remove = useMutation({
    mutationFn: (id: string) => api(`/attachments/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  const attachments = data?.attachments ?? [];
  if (!project.canWrite && attachments.length === 0) return null;

  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{t('attachments.title')}</h3>
        {project.canWrite && (
          <>
            <input
              ref={inputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
              }}
            />
            <Button variant="ghost" size="sm" disabled={uploading} onClick={() => inputRef.current?.click()}>
              <Upload className="size-4" />
              {t('attachments.upload')}
            </Button>
          </>
        )}
      </div>
      {attachments.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('attachments.empty')}</p>
      ) : (
        <ul className="grid gap-1">
          {attachments.map((a) => {
            const canDelete = a.uploaderId === me?.user.id || project.canManage;
            return (
              <li key={a.id} className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
                <Paperclip className="size-4 shrink-0 text-muted-foreground" />
                <a
                  href={a.url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate hover:underline"
                  title={a.filename}
                >
                  {a.filename}
                </a>
                <span className="shrink-0 text-xs text-muted-foreground">{formatSize(a.size)}</span>
                <a
                  href={a.url}
                  download={a.filename}
                  title={t('attachments.download')}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <Download className="size-4" />
                </a>
                {project.canWrite && canDelete && (
                  <button
                    type="button"
                    title={t('attachments.delete')}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={() => remove.mutate(a.id)}
                  >
                    <Trash2 className="size-4" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <FormError>{errorMessage(uploadError ?? remove.error)}</FormError>
    </section>
  );
}
