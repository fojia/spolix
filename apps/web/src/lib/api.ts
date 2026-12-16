import type { ApiErrorBody } from '@app/shared';

export type ClientErrorCode = ApiErrorBody['error']['code'] | 'NETWORK_ERROR';

export class ApiError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    readonly status: number,
  ) {
    super(code);
  }
}

export async function api<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    /** Return the body as plain text instead of JSON. */ text?: boolean;
  } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers: options.body === undefined ? {} : { 'content-type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError('NETWORK_ERROR', 0);
  }
  if (response.status === 204) return undefined as T;
  const raw = await response.text();
  const parseErrorBody = () => {
    try {
      return JSON.parse(raw) as ApiErrorBody | null;
    } catch {
      return null;
    }
  };
  if (options.text) {
    if (!response.ok) {
      throw new ApiError(parseErrorBody()?.error?.code ?? 'INTERNAL_ERROR', response.status);
    }
    return raw as T;
  }
  const data = parseErrorBody();
  if (!response.ok) {
    throw new ApiError((data as ApiErrorBody | null)?.error?.code ?? 'INTERNAL_ERROR', response.status);
  }
  return data as T;
}

export async function uploadFile<T>(path: string, file: File): Promise<T> {
  const body = new FormData();
  body.append('file', file);
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      body,
    });
  } catch {
    throw new ApiError('NETWORK_ERROR', 0);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError((data as ApiErrorBody | null)?.error?.code ?? 'INTERNAL_ERROR', response.status);
  }
  return data as T;
}
