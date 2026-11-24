import { Hono } from 'hono';
import { z } from 'zod';
import { currentRequestContext } from '../platform/request-context.js';
import { badRequest, forbidden } from '../platform/problems.js';
import { guestAuth } from './auth.js';
import type { HonoContainer } from './container.js';
import { requestContext } from './context.js';
import { notFoundHandler, problemHandler } from './problems.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const guestSessionSchema = z.object({ qr_token: z.string().min(1).max(200) });

function guestActor() {
  const actor = currentRequestContext()?.actor;
  if (!actor || actor.kind !== 'guest') throw forbidden('Guest route');
  return actor;
}

function param(c: { req: { param: (name: string) => string | undefined } }, name: string): string {
  const value = c.req.param(name);
  if (!value || !uuidPattern.test(value)) throw badRequest(`Invalid ${name}`);
  return value;
}

async function jsonBody<T>(
  c: { req: { json: () => Promise<unknown> } },
  schema: z.ZodType<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest('Request body must be valid JSON');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw parsed.error;
  return parsed.data;
}

/**
 * Hono entry slice for Stage 4. It owns health, QR bootstrap and the guest menu
 * read path; the remaining Nest routes stay on the existing server until their
 * routers are ported. `AppType` is the type surface for `hc`.
 */
export function createHonoApp(container: HonoContainer) {
  return new Hono()
    .use('*', requestContext())
    .get('/health', async (c) => {
      await container.prisma.$queryRaw`SELECT 1`;
      const redis = await container.redis.ping();
      return c.json({ status: 'ok', database: 'ok', redis: redis === 'PONG' ? 'ok' : 'down' }, 200);
    })
    .post('/g/session', async (c) => {
      const body = await jsonBody(c, guestSessionSchema);
      return c.json(await container.qr.mintSession(body.qr_token), 201);
    })
    .use('/g/*', guestAuth(container))
    .get('/g/menu', async (c) => {
      const actor = guestActor();
      const menu = await container.menu.getMenu(actor.orgId, actor.branchId);
      c.header('ETag', menu.etag);
      c.header('Cache-Control', 'private, max-age=0, must-revalidate');
      if (c.req.header('if-none-match') === menu.etag) return c.body(null, 304);
      return c.json(menu, 200);
    })
    .get('/g/menu/items/:id', async (c) => {
      const actor = guestActor();
      return c.json(await container.menu.getItem(param(c, 'id'), actor.orgId, actor.branchId), 200);
    })
    .get('/g/menu/suggestions', async (c) => {
      const actor = guestActor();
      return c.json(await container.menu.getSuggestions(actor.orgId, actor.branchId), 200);
    })
    .onError(problemHandler)
    .notFound((c) => notFoundHandler(c, container));
}

export type AppType = ReturnType<typeof createHonoApp>;
