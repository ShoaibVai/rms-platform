import type { Context, MiddlewareHandler } from 'hono';
import { newRequestContext, runWithRequestContext } from '../platform/request-context.js';

/**
 * Hono request context middleware. The existing ALS context is reused so the
 * Drizzle-backed services and the audit/outbox layer see the same verified
 * tenant/actor for both the Hono and the legacy Nest routes.
 */
export function requestContext(): MiddlewareHandler {
  return async (c, next) => {
    const requestId = c.req.header('x-request-id') ?? undefined;
    const traceId = c.req.header('traceparent')?.split('-')[1] ?? undefined;
    const context = newRequestContext(requestId, traceId);
    return runWithRequestContext(context, async () => {
      c.header('x-request-id', context.requestId);
      await next();
    });
  };
}

export function requestPath(c: Context): string {
  return new URL(c.req.url).pathname;
}
