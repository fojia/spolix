// @vitest-environment happy-dom
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useIssueNeighbors, setIssueNavKeys } from './issues/issue-nav.ts';
import { ApiError } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { useHotkey } from '@/lib/hotkeys.ts';
import { realtime } from '@/lib/realtime.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

function keydown(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe('useHotkey', () => {
  it('fires plain keys outside typing targets and suppresses them while typing', () => {
    const handler = vi.fn();
    renderHook(() => useHotkey('c', handler));
    keydown(window, { key: 'c' });
    expect(handler).toHaveBeenCalledTimes(1);
    const input = document.createElement('input');
    document.body.append(input);
    keydown(input, { key: 'c' });
    expect(handler).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it('requires exactly the configured modifier state and can be disabled', () => {
    const handler = vi.fn();
    const { rerender, unmount } = renderHook(({ enabled }) => useHotkey('mod+k', handler, enabled), {
      initialProps: { enabled: true },
    });
    keydown(window, { key: 'k', ctrlKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
    keydown(window, { key: 'k' });
    keydown(window, { key: 'k', ctrlKey: true, altKey: true });
    keydown(window, { key: 'x', ctrlKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
    const input = document.createElement('input');
    document.body.append(input);
    keydown(input, { key: 'k', metaKey: true });
    expect(handler).toHaveBeenCalledTimes(2);
    rerender({ enabled: false });
    keydown(window, { key: 'k', ctrlKey: true });
    expect(handler).toHaveBeenCalledTimes(2);
    unmount();
  });
});

describe('formatter and issue navigation hooks', () => {
  beforeEach(() => vi.setSystemTime(new Date('2026-06-15T12:00:00Z')));
  afterEach(() => vi.useRealTimers());

  it('formats dates and relative times through Intl', () => {
    const { result } = renderHook(() => useFormatters());
    expect(result.current.date('2026-01-05')).toContain('2026');
    expect(result.current.shortDate('2026-01-05')).toBeTruthy();
    expect(result.current.dateTime('2026-01-05T10:30:00Z')).toBeTruthy();
    expect(result.current.ago('2026-06-15T11:59:30Z')).toContain('second');
    expect(result.current.ago('2026-06-15T11:30:00Z')).toContain('minute');
    expect(result.current.ago('2026-06-15T09:00:00Z')).toContain('hour');
    expect(result.current.ago('2026-06-13T12:00:00Z')).toContain('day');
  });

  it('tracks previous and next issue keys', () => {
    setIssueNavKeys(['WEB-1', 'WEB-2', 'WEB-3']);
    const first = renderHook(() => useIssueNeighbors('WEB-1'));
    expect(first.result.current).toEqual({ prev: undefined, next: 'WEB-2' });
    const middle = renderHook(() => useIssueNeighbors('WEB-2'));
    expect(middle.result.current).toEqual({ prev: 'WEB-1', next: 'WEB-3' });
    act(() => setIssueNavKeys(['WEB-2', 'WEB-4']));
    expect(middle.result.current).toEqual({ prev: undefined, next: 'WEB-4' });
    const missing = renderHook(() => useIssueNeighbors('WEB-9'));
    expect(missing.result.current).toEqual({ prev: undefined, next: undefined });
  });

  it('extracts translated API error codes', () => {
    const { result } = renderHook(() => useErrorMessage());
    expect(result.current(new ApiError('FORBIDDEN', 403))).toBe('FORBIDDEN');
    expect(result.current(new Error('x'))).toBe('INTERNAL_ERROR');
    expect(result.current(null)).toBeNull();
  });
});

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  readonly sent: string[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
}

describe('realtime client', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });
  afterEach(() => {
    realtime.disconnect();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reference-counts subscriptions and invalidates event-specific queries', () => {
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    realtime.init(qc);
    const first = realtime.subscribe('WEB');
    const second = realtime.subscribe('WEB');
    const socket = FakeWebSocket.instances[0]!;
    expect(socket.url).toBe(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/ws`);
    socket.open();
    expect(socket.sent.filter((m) => m.includes('subscribe'))).toHaveLength(1);
    first();
    socket.open();
    expect(socket.sent.filter((m) => m.includes('unsubscribe'))).toHaveLength(0);
    second();
    expect(socket.sent.filter((m) => m.includes('unsubscribe'))).toHaveLength(1);

    socket.onmessage?.({ data: JSON.stringify({ type: 'notifications.changed' }) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications'] });
    socket.onmessage?.({ data: JSON.stringify({ type: 'issue.changed', projectKey: 'WEB' }) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['view-run', 'WEB'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['issue'] });
    socket.onmessage?.({ data: JSON.stringify({ type: 'project.changed', projectKey: 'WEB' }) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project', 'WEB'] });
  });

  it('backs off after close, resubscribes and refetches everything after reconnect', () => {
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    realtime.init(qc);
    realtime.subscribe('WEB');
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.onclose?.({ code: 1006 });
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(999);
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(2);
    invalidate.mockClear();
    FakeWebSocket.instances[1]!.open();
    expect(FakeWebSocket.instances[1]!.sent.some((m) => m.includes('subscribe'))).toBe(true);
    expect(invalidate).toHaveBeenCalledWith();
  });
});
