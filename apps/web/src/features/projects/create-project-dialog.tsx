import {
  type CreateProjectInput,
  type Project,
  PROJECT_TEMPLATES,
  PROJECT_VISIBILITIES,
  type ProjectTemplate,
  type ProjectVisibility,
} from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Dialog } from '@/components/ui/dialog.tsx';
import { Select } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { api } from '@/lib/api.ts';
import { projectsQuery } from '@/lib/queries.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { cn } from '@/lib/utils.ts';

const suggestKey = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9\s]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w, _, all) => (all.length > 1 ? w[0] : w.slice(0, 4)))
    .join('')
    .toUpperCase()
    .replace(/^[0-9]+/, '')
    .slice(0, 10);

export function CreateProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation('projects');
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState<ProjectTemplate>('kanban');
  const [visibility, setVisibility] = useState<ProjectVisibility>('workspace');

  const create = useMutation({
    mutationFn: (input: CreateProjectInput) => api<Project>('/projects', { method: 'POST', body: input }),
    onSuccess: (project) => {
      void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
      onClose();
      void navigate({ to: '/p/$key', params: { key: project.key } });
    },
  });

  const effectiveKey = keyTouched ? key : suggestKey(name);

  return (
    <Dialog open={open} onClose={onClose} title={t('new')}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({
            name,
            key: effectiveKey,
            description: description || undefined,
            template,
            visibility,
          });
        }}
      >
        <Field
          label={t('fields.name')}
          name="name"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label={t('fields.key')}
          name="key"
          required
          pattern="[A-Za-z][A-Za-z0-9]{1,9}"
          value={effectiveKey}
          hint={t('fields.keyHint', { key: effectiveKey || 'KEY' })}
          onChange={(e) => {
            setKeyTouched(true);
            setKey(e.target.value.toUpperCase());
          }}
        />
        <div className="grid gap-2">
          <Label htmlFor="description">{t('fields.description')}</Label>
          <Textarea
            id="description"
            value={description}
            maxLength={2000}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label>{t('fields.template')}</Label>
          <div className="grid grid-cols-2 gap-2">
            {PROJECT_TEMPLATES.map((tpl) => (
              <button
                key={tpl}
                type="button"
                onClick={() => setTemplate(tpl)}
                className={cn(
                  'rounded-md border p-3 text-left text-sm transition-colors',
                  template === tpl ? 'border-primary bg-primary/5' : 'hover:bg-accent',
                )}
                aria-pressed={template === tpl}
              >
                <div className="font-medium">{t(`templates.${tpl}`)}</div>
                <div className="text-xs text-muted-foreground">{t(`templates.${tpl}Hint`)}</div>
              </button>
            ))}
          </div>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="visibility">{t('fields.visibility')}</Label>
          <Select
            id="visibility"
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as ProjectVisibility)}
          >
            {PROJECT_VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {t(`visibility.${v}`)}
              </option>
            ))}
          </Select>
        </div>
        <FormError>{errorMessage(create.error)}</FormError>
        <Button type="submit" disabled={create.isPending}>
          {t('create')}
        </Button>
      </form>
    </Dialog>
  );
}
