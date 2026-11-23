import type { ProblemDetails } from '@rms/shared-types';

/**
 * REST client for all four surfaces. Wire rules live here once (AGENTS §6):
 * JSON only, RFC 9457 problems, `Idempotency-Key` on every mutation.
 */

export interface RequestOptions {
  idempotencyKey?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: ProblemDetails | null,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(problem?.title ?? `Request failed with status ${status}`);
    this.name = 'ApiError';
  }

  get detail(): string | null {
    return this.problem?.detail ?? null;
  }

  get suggestions(): string[] {
    const value = (this.problem as { suggestions?: unknown } | null)?.suggestions;
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];
  }

  get isConflict(): boolean {
    return this.status === 409;
  }
}

export interface ApiClientOptions {
  /** Empty string keeps requests same-origin (nginx / Vite proxy). */
  baseUrl?: string;
  token?: () => string | null;
  onUnauthorized?: () => void;
}

export interface ApiClient {
  request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<T>;
  get<T = unknown>(path: string, options?: RequestOptions): Promise<T>;
  post<T = unknown>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  patch<T = unknown>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  put<T = unknown>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  delete<T = unknown>(path: string, options?: RequestOptions): Promise<T>;
}

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    requestOptions: RequestOptions = {},
  ): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';

    const token = options.token?.() ?? null;
    if (token) headers.authorization = `Bearer ${token}`;

    if (MUTATING.has(method)) {
      headers['idempotency-key'] = requestOptions.idempotencyKey ?? crypto.randomUUID();
    }
    Object.assign(headers, requestOptions.headers ?? {});

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: requestOptions.signal,
        credentials: 'same-origin',
      });
    } catch (error) {
      if ((error as Error).name === 'AbortError') throw error;
      throw new ApiError(0, {
        type: 'about:blank',
        title: 'Network unavailable',
        status: 0,
        detail: 'Could not reach the server. The change is kept for retry.',
      } as ProblemDetails);
    }

    if (response.status === 401) options.onUnauthorized?.();

    if (response.status === 204) return undefined as T;

    const text = await response.text();
    const contentType = response.headers.get('content-type') ?? '';
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const problem =
        contentType.includes('problem+json') && parsed && typeof parsed === 'object'
          ? (parsed as ProblemDetails)
          : null;
      const retryAfter = Number(response.headers.get('retry-after') ?? '') || null;
      throw new ApiError(response.status, problem, retryAfter);
    }

    return parsed as T;
  }

  return {
    request,
    get: (path, requestOptions) => request('GET', path, undefined, requestOptions),
    post: (path, body, requestOptions) => request('POST', path, body, requestOptions),
    patch: (path, body, requestOptions) => request('PATCH', path, body, requestOptions),
    put: (path, body, requestOptions) => request('PUT', path, body, requestOptions),
    delete: (path, requestOptions) => request('DELETE', path, undefined, requestOptions),
  };
}

export function problemText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.detail) return error.detail;
    if (error.status === 0) return 'Offline — the change is queued and will retry automatically.';
    return error.message;
  }
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}
