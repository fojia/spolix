export const WORKSPACE_ROLES = ['admin', 'member', 'guest'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const WORKSPACE_ACTIONS = [
  'workspace.manage',
  'users.view',
  'users.manage',
  'projects.create',
] as const;
export type WorkspaceAction = (typeof WORKSPACE_ACTIONS)[number];

const WORKSPACE_MATRIX: Record<WorkspaceRole, readonly WorkspaceAction[]> = {
  admin: WORKSPACE_ACTIONS,
  member: ['users.view', 'projects.create'],
  guest: [],
};

export function canWorkspace(role: WorkspaceRole, action: WorkspaceAction): boolean {
  return WORKSPACE_MATRIX[role].includes(action);
}

export const PROJECT_ROLES = ['admin', 'member', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export const PROJECT_ACTIONS = ['project.view', 'project.manage', 'issues.write', 'sprints.manage'] as const;
export type ProjectAction = (typeof PROJECT_ACTIONS)[number];

const PROJECT_MATRIX: Record<ProjectRole, readonly ProjectAction[]> = {
  admin: PROJECT_ACTIONS,
  member: ['project.view', 'issues.write', 'sprints.manage'],
  viewer: ['project.view'],
};

export function canProject(role: ProjectRole, action: ProjectAction): boolean {
  return PROJECT_MATRIX[role].includes(action);
}
