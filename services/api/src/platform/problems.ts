/**
 * RFC 9457 problem+json errors (AGENTS §6 "Validation and errors").
 * Guest-facing errors must never leak tenant data beyond the active branch.
 */
export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  support_url?: string;
  [extension: string]: unknown;
}

export class ProblemException extends Error {
  constructor(readonly problem: ProblemBody) {
    super(problem.detail ?? problem.title);
    this.name = 'ProblemException';
  }
}

const TYPE_BASE = 'https://rms.example/errors';

function typeUri(slug: string): string {
  return `${TYPE_BASE}/${slug}`;
}

export function badRequest(
  detail: string,
  extension: Record<string, unknown> = {},
): ProblemException {
  return new ProblemException({
    type: typeUri('bad-request'),
    title: 'Invalid request',
    status: 400,
    detail,
    ...extension,
  });
}

export function validationFailed(detail: string, errors: unknown[]): ProblemException {
  return new ProblemException({
    type: typeUri('validation-failed'),
    title: 'Request validation failed',
    status: 400,
    detail,
    errors,
  });
}

export function unauthorized(detail = 'Authentication is required'): ProblemException {
  return new ProblemException({
    type: typeUri('unauthorized'),
    title: 'Unauthorized',
    status: 401,
    detail,
  });
}

export function forbidden(
  detail = 'You do not have permission to perform this action',
): ProblemException {
  return new ProblemException({
    type: typeUri('forbidden'),
    title: 'Forbidden',
    status: 403,
    detail,
  });
}

export function notFound(detail = 'Resource not found'): ProblemException {
  return new ProblemException({
    type: typeUri('not-found'),
    title: 'Not found',
    status: 404,
    detail,
  });
}

export function conflict(
  slug: string,
  title: string,
  detail: string,
  extension: Record<string, unknown> = {},
): ProblemException {
  return new ProblemException({ type: typeUri(slug), title, status: 409, detail, ...extension });
}

/** UI-18: sold-out conflict carries replacement suggestions and the bad lines. */
export function soldOut(
  detail: string,
  suggestions: string[],
  soldOutLineIds: string[] = [],
): ProblemException {
  return conflict('sold-out', 'Item no longer available', detail, {
    suggestions,
    sold_out_line_ids: soldOutLineIds,
  });
}

export function requestInProgress(): ProblemException {
  return conflict(
    'request-in-progress',
    'Request already in progress',
    'The same Idempotency-Key is still being processed; retry shortly.',
  );
}

export function notConfigured(detail: string): ProblemException {
  return new ProblemException({
    type: typeUri('not-configured'),
    title: 'Integration not configured',
    status: 501,
    detail,
  });
}

export function rateLimited(retryAfterSeconds: number): ProblemException {
  return new ProblemException({
    type: typeUri('rate-limited'),
    title: 'Too many requests',
    status: 429,
    detail: `Retry after ${retryAfterSeconds} seconds.`,
    retry_after: retryAfterSeconds,
  });
}
