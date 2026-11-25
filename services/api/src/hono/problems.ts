import type { Context } from 'hono';
import { ZodError } from 'zod';
import { ProblemException, type ProblemBody } from '../platform/problems.js';
import { currentRequestContext } from '../platform/request-context.js';
import type { HonoContainer } from './container.js';

/**
 * Postgres unique violation, unwrapped from Drizzle's `DrizzleQueryError`.
 * Same idiom as `floor.service.ts`; Prisma error codes no longer exist.
 */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export function problemHandler(error: unknown, c: Context): Response {
  const problem = toProblem(error, c);
  if (problem.status === 429) {
    const retryAfter = typeof problem.retry_after === 'number' ? problem.retry_after : 60;
    c.header('Retry-After', String(retryAfter));
  }
  return c.body(JSON.stringify(problem), problem.status as 400, {
    'content-type': 'application/problem+json',
  });
}

export function notFoundHandler(c: Context, container: HonoContainer): Response {
  const problem = decorate(
    {
      type: 'https://rms.example/errors/not-found',
      title: 'Not found',
      status: 404,
      detail: 'The requested route does not exist.',
    },
    c,
    container,
  );
  return c.body(JSON.stringify(problem), 404, {
    'content-type': 'application/problem+json',
  });
}

function toProblem(error: unknown, c: Context): ProblemBody {
  if (error instanceof ProblemException) return decorate(error.problem, c, undefined);
  if (error instanceof ZodError) {
    return decorate(
      {
        type: 'https://rms.example/errors/validation-failed',
        title: 'Request validation failed',
        status: 400,
        detail: 'One or more fields are invalid.',
        errors: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message,
        })),
      },
      c,
      undefined,
    );
  }
  if (isUniqueViolation(error)) {
    return decorate(
      {
        type: 'https://rms.example/errors/conflict',
        title: 'Conflict',
        status: 409,
      },
      c,
      undefined,
    );
  }
  return decorate(
    {
      type: 'https://rms.example/errors/internal',
      title: 'Internal server error',
      status: 500,
      detail: 'An unexpected error occurred.',
      support_url: 'https://rms.example/support',
    },
    c,
    undefined,
  );
}

function decorate(
  problem: ProblemBody,
  c: Context,
  container: HonoContainer | undefined,
): ProblemBody {
  const requestId = currentRequestContext()?.requestId;
  return {
    ...problem,
    instance: c.req.path,
    ...(problem.status >= 500 && container
      ? { support_url: container.config.env.SUPPORT_URL }
      : {}),
    ...(requestId ? { request_id: requestId } : {}),
  };
}
