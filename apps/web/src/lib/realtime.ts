import type { RealtimeEvent } from '@app/shared';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

/**
 * One WebSocket per tab. Components subscribe to projects; incoming change events invalidate
 * the affected queries so they refetch. After a reconnect everything is refetched.
 */
class RealtimeClient {
  private socket: WebSocket | null = null;
  private readonly counts = new Map<string, number>();
  private queryClient: QueryClient | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  init(queryClient: QueryClient) {
    this.queryClient = queryClient;
  }

  /** Opens the socket even without project subscriptions (user-targeted events). */
  connect() {
    this.ensureConnected();
  }

  subscribe(projectKey: string) {
    const count = this.counts.get(projectKey) ?? 0;
    this.counts.set(projectKey, count + 1);
    if (count === 0) this.send({ type: 'subscribe', projectKey });
    this.ensureConnected();
    return () => {
      const next = (this.counts.get(projectKey) ?? 1) - 1;
      if (next > 0) return void this.counts.set(projectKey, next);
      this.counts.delete(projectKey);
      this.send({ type: 'unsubscribe', projectKey });
    };
  }

  disconnect() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private send(message: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private ensureConnected() {
    if (this.socket || this.timer) return;
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/ws`;
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      const reconnected = this.retry > 0;
      this.retry = 0;
      for (const projectKey of this.counts.keys()) this.send({ type: 'subscribe', projectKey });
      if (reconnected) void this.queryClient?.invalidateQueries();
    };
    socket.onmessage = (message) => this.handle(JSON.parse(String(message.data)) as RealtimeEvent);
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (event.code === 4401 || this.counts.size === 0) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.ensureConnected();
      }, delay);
    };
  }

  private handle(event: RealtimeEvent) {
    const qc = this.queryClient;
    if (!qc) return;
    if (event.type === 'notifications.changed') {
      void qc.invalidateQueries({ queryKey: ['notifications'] });
      return;
    }
    if (!('projectKey' in event)) return;
    const key = event.projectKey;
    switch (event.type) {
      case 'issue.changed':
      case 'issue.deleted':
        void qc.invalidateQueries({ queryKey: ['view-run', key] });
        void qc.invalidateQueries({ queryKey: ['issue'] });
        void qc.invalidateQueries({ queryKey: ['activity'] });
        void qc.invalidateQueries({ queryKey: ['me-issues'] });
        void qc.invalidateQueries({ queryKey: ['burndown', key] });
        void qc.invalidateQueries({ queryKey: ['attachments'] });
        break;
      case 'comments.changed':
        void qc.invalidateQueries({ queryKey: ['comments'] });
        void qc.invalidateQueries({ queryKey: ['activity'] });
        break;
      case 'project.changed':
        void qc.invalidateQueries({ queryKey: ['project', key] });
        void qc.invalidateQueries({ queryKey: ['views', key] });
        void qc.invalidateQueries({ queryKey: ['view-run', key] });
        void qc.invalidateQueries({ queryKey: ['sprints', key] });
        void qc.invalidateQueries({ queryKey: ['projects'] });
        void qc.invalidateQueries({ queryKey: ['pages', key] });
        void qc.invalidateQueries({ queryKey: ['page-summary'] });
        break;
    }
  }
}

export const realtime = new RealtimeClient();

export function useProjectRealtime(projectKey: string) {
  useEffect(() => realtime.subscribe(projectKey), [projectKey]);
}
