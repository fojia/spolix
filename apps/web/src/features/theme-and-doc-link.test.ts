// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useOpenDocLink } from './editor/use-open-doc-link.ts';

const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));

describe('theme preference', () => {
  it('migrates legacy storage and applies explicit/system themes', async () => {
    localStorage.clear();
    document.documentElement.classList.remove('dark');
    localStorage.setItem('theme', 'light');
    const theme = await import('@/lib/theme.ts');
    const hook = renderHook(() => theme.useTheme());
    expect(hook.result.current).toBe('light');
    expect(localStorage.getItem('theme')).toBeNull();
    theme.setTheme('light');
    expect(localStorage.getItem('spolix-theme')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    theme.setTheme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    theme.setTheme('system');
    expect(document.documentElement.classList.contains('dark')).toBe(
      matchMedia('(prefers-color-scheme: dark)').matches,
    );
  });
});

describe('useOpenDocLink', () => {
  it('navigates internal wiki links and issue links', () => {
    navigate.mockClear();
    const pageId = '123e4567-e89b-42d3-a456-426614174000';
    const { result } = renderHook(() => useOpenDocLink());
    result.current(`/wiki/${pageId}`);
    expect(navigate).toHaveBeenCalledWith({ to: '/wiki/$pageId', params: { pageId } });
    result.current('/issues/WEB-7');
    expect(navigate).toHaveBeenCalledWith({ to: '/issues/$issueKey', params: { issueKey: 'WEB-7' } });
  });

  it('prefers drawer callback for issues and opens external links safely', () => {
    navigate.mockClear();
    const openIssue = vi.fn();
    const windowOpen = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { result } = renderHook(() => useOpenDocLink(openIssue));
    result.current('/issues/WEB-8');
    expect(openIssue).toHaveBeenCalledWith('WEB-8');
    expect(navigate).not.toHaveBeenCalled();
    result.current('https://example.com/docs');
    expect(windowOpen).toHaveBeenCalledWith('https://example.com/docs', '_blank', 'noopener,noreferrer');
    windowOpen.mockRestore();
  });

  it('ignores unsafe or unparseable links', () => {
    const openIssue = vi.fn();
    const { result } = renderHook(() => useOpenDocLink(openIssue));
    expect(() => result.current('javascript:alert(1)')).not.toThrow();
    expect(openIssue).not.toHaveBeenCalled();
  });
});
