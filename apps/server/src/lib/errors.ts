import type { ErrorCode } from '@app/shared';

const STATUS: Partial<Record<ErrorCode, number>> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  INVALID_CREDENTIALS: 401,
  LDAP_UNAVAILABLE: 503,
  FORBIDDEN: 403,
  CANNOT_MODIFY_SELF: 403,
  NOT_FOUND: 404,
  INVITATION_INVALID: 404,
  SETUP_ALREADY_DONE: 409,
  EMAIL_TAKEN: 409,
  SETUP_REQUIRED: 409,
  WRONG_PASSWORD: 400,
  RATE_LIMITED: 429,
  PAYLOAD_TOO_LARGE: 413,
  PROJECT_ARCHIVED: 409,
  PROJECT_KEY_TAKEN: 409,
  INVALID_REFERENCE: 400,
  INVALID_HIERARCHY: 400,
  FEATURE_DISABLED: 400,
  GUEST_ROLE_LIMIT: 400,
  LAST_ITEM: 409,
  IN_USE: 409,
  SPRINT_ALREADY_ACTIVE: 409,
  SPRINT_INVALID_STATE: 409,
  VERSION_CONFLICT: 409,
  NOT_AUTHOR: 403,
};

export class AppError extends Error {
  readonly statusCode: number;

  constructor(
    readonly code: ErrorCode,
    readonly details?: unknown,
  ) {
    super(code);
    this.statusCode = STATUS[code] ?? 500;
  }
}
