// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProvenanceBadge } from './provenance-badge.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params?.client ? `${key}:${params.client}` : key),
  }),
}));

describe('ProvenanceBadge', () => {
  it('renders agent and MCP client provenance', () => {
    render(
      <>
        <ProvenanceBadge via="agent" />
        <ProvenanceBadge via="mcp:devin" />
        <ProvenanceBadge via={null} />
      </>,
    );
    expect(screen.getByText('provenance.agent')).toBeTruthy();
    expect(screen.getByText('provenance.mcpClient:devin')).toBeTruthy();
  });
});
