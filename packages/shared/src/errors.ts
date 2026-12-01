export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'SETUP_REQUIRED',
  'SETUP_ALREADY_DONE',
  'INVALID_CREDENTIALS',
  'LDAP_UNAVAILABLE',
  'WRONG_PASSWORD',
  'EMAIL_TAKEN',
  'INVITATION_INVALID',
  'CANNOT_MODIFY_SELF',
  'PROJECT_KEY_TAKEN',
  'INVALID_REFERENCE',
  'INVALID_HIERARCHY',
  'FEATURE_DISABLED',
  'GUEST_ROLE_LIMIT',
  'LAST_ITEM',
  'IN_USE',
  'SPRINT_ALREADY_ACTIVE',
  'SPRINT_INVALID_STATE',
  'VERSION_CONFLICT',
  'NOT_AUTHOR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type ApiErrorBody = {
  error: {
    code: ErrorCode;
    message?: string;
    details?: unknown;
  };
};
