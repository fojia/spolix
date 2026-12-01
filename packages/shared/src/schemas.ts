import { z } from 'zod';
import { SUPPORTED_LOCALES } from './locales.ts';
import { WORKSPACE_ROLES } from './permissions.ts';

export const localeSchema = z.enum(SUPPORTED_LOCALES);
export const workspaceRoleSchema = z.enum(WORKSPACE_ROLES);
export const emailSchema = z.email().trim().toLowerCase().max(254);
export const passwordSchema = z.string().min(8).max(256);
export const personNameSchema = z.string().trim().min(1).max(100);

export const setupStatusSchema = z.object({ needsSetup: z.boolean() });

export const setupInputSchema = z.object({
  workspaceName: z.string().trim().min(1).max(100),
  name: personNameSchema,
  email: emailSchema,
  password: passwordSchema,
  locale: localeSchema,
});

export const loginInputSchema = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(256),
});

export const authProvidersSchema = z.object({ oidc: z.boolean(), ldap: z.boolean() });

export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  locale: localeSchema,
  workspaceRole: workspaceRoleSchema,
  isActive: z.boolean(),
  createdAt: z.string(),
});

export const meSchema = z.object({
  user: userSchema,
  workspace: z.object({ name: z.string(), defaultLocale: localeSchema }),
});

export const updateMeInputSchema = z.object({
  name: personNameSchema.optional(),
  locale: localeSchema.optional(),
});

export const changePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: passwordSchema,
});

export const updateUserInputSchema = z.object({
  workspaceRole: workspaceRoleSchema.optional(),
  isActive: z.boolean().optional(),
});

export const inviteInputSchema = z.object({
  email: emailSchema,
  workspaceRole: workspaceRoleSchema,
});

export const invitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  workspaceRole: workspaceRoleSchema,
  expiresAt: z.string(),
  createdAt: z.string(),
});

export const createdInvitationSchema = z.object({
  invitation: invitationSchema,
  url: z.string(),
});

export const invitationPreviewSchema = z.object({
  email: z.string(),
  workspaceName: z.string(),
});

export const acceptInvitationInputSchema = z.object({
  name: personNameSchema,
  password: passwordSchema,
  locale: localeSchema,
});

export const updateStatusSchema = z.object({
  currentVersion: z.string(),
  /** True when the admin disabled the release check via UPDATE_CHECK=false. */
  disabled: z.boolean(),
  checkedAt: z.string().nullable(),
  update: z.object({ version: z.string(), url: z.string() }).nullable(),
});

export type SetupStatus = z.infer<typeof setupStatusSchema>;
export type SetupInput = z.infer<typeof setupInputSchema>;
export type LoginInput = z.infer<typeof loginInputSchema>;
export type AuthProviders = z.infer<typeof authProvidersSchema>;
export type User = z.infer<typeof userSchema>;
export type Me = z.infer<typeof meSchema>;
export type UpdateMeInput = z.infer<typeof updateMeInputSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;
export type UpdateUserInput = z.infer<typeof updateUserInputSchema>;
export type InviteInput = z.infer<typeof inviteInputSchema>;
export type Invitation = z.infer<typeof invitationSchema>;
export type CreatedInvitation = z.infer<typeof createdInvitationSchema>;
export type InvitationPreview = z.infer<typeof invitationPreviewSchema>;
export type AcceptInvitationInput = z.infer<typeof acceptInvitationInputSchema>;
export type UpdateStatus = z.infer<typeof updateStatusSchema>;
