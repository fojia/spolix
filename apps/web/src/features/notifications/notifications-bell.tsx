import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bell, CheckCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button.tsx';
import { api } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { notificationsQuery } from '@/lib/queries.ts';
import { NotificationItem } from './notification-item.tsx';

export function NotificationsBell() {
  const { t } = useTranslation('common');
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const { data } = useQuery(notificationsQuery);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const unread = data?.unread ?? 0;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const markRead = useMutation({
    mutationFn: (ids?: string[]) =>
      api<{ count: number }>('/notifications/read', { method: 'POST', body: ids ? { ids } : {} }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const notifications = data?.notifications.slice(0, 20) ?? [];

  return (
    <div ref={rootRef} className="relative">
      <Button
        variant="ghost"
        size="icon"
        className="relative"
        title={t('notifications.title')}
        aria-label={t('notifications.title')}
        onClick={() => setOpen((o) => !o)}
      >
        <Bell className="size-4" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </Button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 grid w-96 gap-1 rounded-md border bg-card p-2 shadow-lg">
          <div className="flex items-center justify-between px-1 pb-1">
            <span className="text-sm font-medium">{t('notifications.title')}</span>
            {unread > 0 && (
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => markRead.mutate()}>
                <CheckCheck className="size-3.5" />
                {t('notifications.markAllRead')}
              </Button>
            )}
          </div>
          {notifications.length === 0 && (
            <p className="px-2 py-4 text-center text-sm text-muted-foreground">{t('notifications.empty')}</p>
          )}
          {notifications.map((n) => (
            <NotificationItem
              key={n.id}
              notification={n}
              fmt={fmt}
              onOpen={() => {
                setOpen(false);
                if (!n.readAt) markRead.mutate([n.id]);
              }}
            />
          ))}
          <Link
            to="/notifications"
            className="rounded-md px-2 py-1.5 text-center text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => setOpen(false)}
          >
            {t('notifications.all')}
          </Link>
        </div>
      )}
    </div>
  );
}
