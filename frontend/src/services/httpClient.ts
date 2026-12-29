import {
  CLIENT_HEADER_NAME,
  CLIENT_HEADER_VALUE,
  type ApiDataEnvelope,
  type ApiErrorBody,
  type ApiErrorEnvelope,
} from '@kairo/shared';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly error: ApiErrorBody;

  constructor(status: number, error: ApiErrorBody) {
    super(error.message);
    this.name = 'ApiClientError';
    this.status = status;
    this.error = error;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
    suppressAuthRedirect?: boolean;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (method !== 'GET') {
    headers[CLIENT_HEADER_NAME] = CLIENT_HEADER_VALUE;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  if (response.status === 204) {
    return undefined as T;
  }

  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const errEnvelope = parsed as Partial<ApiErrorEnvelope> | null;
    const retryHeader = response.headers.get('retry-after');
    const retryAfterSeconds =
      errEnvelope?.error?.retryAfterSeconds ??
      (retryHeader && /^\d+$/.test(retryHeader) ? Number.parseInt(retryHeader, 10) : undefined);

    const apiError: ApiErrorBody = errEnvelope?.error ?? {
      code: response.status === 401 ? 'UNAUTHENTICATED' : 'INTERNAL_ERROR',
      message: 'The request could not be completed. Please try again.',
      traceId: response.headers.get('x-request-id') ?? 'unknown',
    };
    if (retryAfterSeconds !== undefined) {
      apiError.retryAfterSeconds = retryAfterSeconds;
    }

    if (response.status === 401 && !options.suppressAuthRedirect) {
      unauthorizedHandler?.();
    }

    throw new ApiClientError(response.status, apiError);
  }

  const dataEnvelope = parsed as ApiDataEnvelope<T>;
  return dataEnvelope.data;
}
