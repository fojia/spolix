import { describe, expect, it } from 'vitest';
import { canProject, canWorkspace } from './permissions.ts';

describe('permissions', () => {
  it('admin can do everything in workspace', () => {
    expect(canWorkspace('admin', 'users.manage')).toBe(true);
    expect(canWorkspace('admin', 'workspace.manage')).toBe(true);
  });

  it('member can view users and create projects but not manage', () => {
    expect(canWorkspace('member', 'users.view')).toBe(true);
    expect(canWorkspace('member', 'projects.create')).toBe(true);
    expect(canWorkspace('member', 'users.manage')).toBe(false);
  });

  it('guest has no workspace-level permissions', () => {
    expect(canWorkspace('guest', 'users.view')).toBe(false);
    expect(canWorkspace('guest', 'projects.create')).toBe(false);
  });

  it('project viewer can only view', () => {
    expect(canProject('viewer', 'project.view')).toBe(true);
    expect(canProject('viewer', 'issues.write')).toBe(false);
    expect(canProject('member', 'project.manage')).toBe(false);
    expect(canProject('admin', 'project.manage')).toBe(true);
  });
});
