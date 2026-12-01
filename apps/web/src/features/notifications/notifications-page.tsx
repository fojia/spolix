import type { NotificationList, NotificationType } from '@app/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, Check, CheckCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { EmptyState } from '@/components/empty-state.tsx';
import { Button } from '@/components/ui/button.tsx';
import { api } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { NotificationItem } from './notification-item.tsx';

type Tab = 'all' | 'mentions' | 'comments' | 'assigned' | 'updates';
const TABS: { key: Tab; type?: NotificationType }[] = [
  { key: 'all' },
  { key: 'mentions', type: 'mention' },
  { key: 'comments', type: 'comment' },
  { key: 'assigned', type: 'assigned' },
  { key: 'updates', type: 'issue.updated' },
];

export function NotificationsPage() {
  const { t } = useTranslation('common');
  useDocumentTitle(t('notifications.title'));
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const type = TABS.find((x) => x.key === tab)?.type;

  const query = useInfiniteQuery({
    queryKey: ['notifications', 'page', { type, unreadOnly }],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (type) params.set('type', type);
      if (unreadOnly) params.set('unread', 'true');
      if (pageParam) params.set('before', pageParam);
      const qs = params.toString();
      return api<NotificationList>(`/notifications${qs ? `?${qs}` : ''}`);
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
  const notifications = query.data?.pages.flatMap((p) => p.notifications) ?? [];
  const unread = query.data?.pages[0]?.unread ?? 0;

  const markRead = useMutation({
    mutationFn: (ids?: string[]) =>
      api<{ count: number }>('/notifications/read', { method: 'POST', body: ids ? { ids } : {} }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const tabClass = (active: boolean) =>
    cn(
      'rounded-md px-3 py-1.5 text-sm',
      active ? 'bg-secondary font-medium' : 'text-muted-foreground hover:text-foreground',
    );

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">{t('notifications.title')}</h1>
        <div className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
            {t('notifications.unreadOnly')}
          </label>
          {unread > 0 && (
            <Button variant="ghost" size="sm" onClick={() => markRead.mutate()}>
              <CheckCheck className="size-4" />
              {t('notifications.markAllRead')}
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1 border-b pb-2">
        {TABS.map((x) => (
          <button key={x.key} type="button" className={tabClass(tab === x.key)} onClick={() => setTab(x.key)}>
            {t(`notifications.tabs.${x.key}`)}
          </button>
        ))}
      </div>
      {query.isSuccess && notifications.length === 0 && (
        <EmptyState icon={Bell} title={t('notifications.empty')} />
      )}
      <div className="grid gap-1">
        {notifications.map((n) => (
          <div key={n.id} className="group flex items-start gap-1">
            <div className="min-w-0 flex-1">
              <NotificationItem
                notification={n}
                fmt={fmt}
                onOpen={() => !n.readAt && markRead.mutate([n.id])}
              />
            </div>
            {!n.readAt && (
              <Button
                variant="ghost"
                size="icon"
                className="mt-1 size-7 opacity-0 group-hover:opacity-100"
                title={t('notifications.markRead')}
                aria-label={t('notifications.markRead')}
                onClick={() => markRead.mutate([n.id])}
              >
                <Check className="size-4" />
              </Button>
            )}
          </div>
        ))}
      </div>
      {query.hasNextPage && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t('notifications.loadMore')}
          </Button>
        </div>
      )}
    </div>
  );
}
