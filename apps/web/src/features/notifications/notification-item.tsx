import type { Notification, NotificationType } from '@app/shared';
import { Link } from '@tanstack/react-router';
import { AlarmClock, AtSign, MessageSquare, RefreshCw, UserPlus, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { useFormatters } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';

const TYPE_ICONS: Record<NotificationType, LucideIcon> = {
  mention: AtSign,
  comment: MessageSquare,
  assigned: UserPlus,
  'issue.updated': RefreshCw,
  'due.soon': AlarmClock,
  'due.overdue': AlarmClock,
};

export function NotificationItem({
  notification: n,
  fmt,
  onOpen,
}: {
  notification: Notification;
  fmt: ReturnType<typeof useFormatters>;
  onOpen: () => void;
}) {
  const { t } = useTranslation('common');
  const Icon = TYPE_ICONS[n.type];
  const actor = n.actorDeleted ? t('deletedUser') : (n.actorName ?? '?');
  const isDue = n.type.startsWith('due.');
  const text = isDue ? t(`notifications.types.${n.type}`) : `${actor} ${t(`notifications.types.${n.type}`)}`;
  const data = n.data as { pageId?: string; pageTitle?: string } | null;
  const pageId = data?.pageId;
  const pageTitle = data?.pageTitle;
  const body = (
    <>
      <span
        className={cn(
          'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full',
          n.readAt ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary',
        )}
      >
        <Icon className="size-3.5" />
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className={cn('truncate text-sm', !n.readAt && 'font-medium')}>{text}</span>
        <span className="flex items-center gap-2 truncate text-xs text-muted-foreground">
          {n.issueKey && <span className="font-mono">{n.issueKey}</span>}
          {(n.issueTitle ?? pageTitle) && <span className="truncate">{n.issueTitle ?? pageTitle}</span>}
          <span className="ml-auto shrink-0" title={fmt.dateTime(n.createdAt)}>
            {fmt.ago(n.createdAt)}
          </span>
        </span>
      </span>
      {!n.readAt && <span className="mt-2 size-2 shrink-0 rounded-full bg-primary" />}
    </>
  );
  const className = 'flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent';
  if (pageId && n.projectKey) {
    return (
      <Link
        to="/p/$key/pages/$pageId"
        params={{ key: n.projectKey, pageId }}
        className={className}
        onClick={onOpen}
      >
        {body}
      </Link>
    );
  }
  if (n.issueKey) {
    return (
      <Link to="/issues/$issueKey" params={{ issueKey: n.issueKey }} className={className} onClick={onOpen}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" className={cn(className, 'w-full text-left')} onClick={onOpen}>
      {body}
    </button>
  );
}
