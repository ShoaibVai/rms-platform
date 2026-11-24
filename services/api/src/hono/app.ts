import { Hono } from 'hono';
import { z } from 'zod';
import { TABLE_STATUSES } from '@rms/shared-types';
import { currentRequestContext } from '../platform/request-context.js';
import { badRequest, forbidden, rateLimited } from '../platform/problems.js';
import { guestAuth, requirePermission, serviceAuth, staffAuth } from './auth.js';
import type { HonoContainer } from './container.js';
import { requestContext } from './context.js';
import { notFoundHandler, problemHandler } from './problems.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const moneyPattern = /^-?\d+\.\d{2}$/;

const guestSessionSchema = z.object({ qr_token: z.string().min(1).max(200) });
const loginSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(200),
});
const refreshSchema = z.object({ refresh_token: z.string().min(20).max(4_096) });
const recallSchema = z.object({ line_ids: z.array(z.string().uuid()).min(1) });
const tablePatchSchema = z.object({ status: z.enum(TABLE_STATUSES) });
const closeShiftSchema = z.object({ counted_cash: z.string().regex(moneyPattern) });
const cartAddSchema = z.object({
  guest_session_id: z.string().uuid(),
  menu_item_id: z.string().uuid(),
  qty: z.number().int().min(1),
  modifier_ids: z.array(z.string().uuid()).optional(),
  notes: z.string().max(500).nullable().optional(),
});
const cartPatchSchema = z.object({
  guest_session_id: z.string().uuid(),
  qty: z.number().int().min(1).optional(),
  notes: z.string().max(500).nullable().optional(),
});
const cartFiltersSchema = z.object({
  guest_session_id: z.string().uuid(),
  filters: z.record(z.unknown()),
});
const orderLineSchema = z.object({
  menu_item_id: z.string().uuid(),
  qty: z.number().int().min(1),
  modifier_ids: z.array(z.string().uuid()).optional(),
  notes: z.string().max(500).optional(),
});
const cartCheckoutSchema = z.object({
  guest_session_id: z.string().uuid(),
  items: z.array(orderLineSchema).min(1),
  allergy_flags: z.array(z.string()).optional(),
});
const humanHelpSchema = z.object({
  guest_session_id: z.string().uuid(),
  reason: z.string().max(500).optional(),
});

function guestActor() {
  const actor = currentRequestContext()?.actor;
  if (!actor || actor.kind !== 'guest') throw forbidden('Guest route');
  return actor;
}

function staffActor() {
  const actor = currentRequestContext()?.actor;
  if (!actor || actor.kind !== 'staff') throw forbidden('Staff route');
  return actor;
}

function uuidParam(
  c: { req: { param: (name: string) => string | undefined } },
  name: string,
): string {
  const value = c.req.param(name);
  if (!value || !uuidPattern.test(value)) throw badRequest(`Invalid ${name}`);
  return value;
}

function uuidQuery(
  c: { req: { query: (name: string) => string | undefined } },
  name: string,
): string {
  const value = c.req.query(name);
  if (!value || !uuidPattern.test(value)) throw badRequest(`Invalid ${name}`);
  return value;
}

function branchFor(actor: { branchIds: string[] }, requested: string | undefined): string {
  const branch = requested ?? actor.branchIds[0];
  if (!branch) throw badRequest('No branch in token scope');
  if (!actor.branchIds.includes(branch)) throw forbidden('Branch is outside your token scope');
  return branch;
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

async function rawJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw badRequest('Request body must be valid JSON');
  }
}

/**
 * Hono Stage 4 surface. Guest reads, staff auth/KDS/floor and the internal
 * voice/cart bridge are ported; admin/webhooks still run on the Nest server until
 * their routers and Socket.IO are ported.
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
      return c.json(
        await container.menu.getItem(uuidParam(c, 'id'), actor.orgId, actor.branchId),
        200,
      );
    })
    .get('/g/menu/suggestions', async (c) => {
      const actor = guestActor();
      return c.json(await container.menu.getSuggestions(actor.orgId, actor.branchId), 200);
    })
    .post('/s/auth/login', async (c) => {
      const body = await jsonBody(c, loginSchema);
      const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
      const limit = await container.rateLimits.consume(
        `login:${ip}:${body.email.toLowerCase()}`,
        5,
        60,
      );
      if (!limit.allowed) throw rateLimited(limit.retryAfterSeconds);
      return c.json(await container.auth.login(body.email, body.password), 200);
    })
    .post('/s/auth/refresh', async (c) => {
      const body = await jsonBody(c, refreshSchema);
      return c.json(await container.auth.refresh(body.refresh_token), 200);
    })
    .use('/s/*', staffAuth(container))
    .post('/s/auth/logout', async (c) => {
      const body = await jsonBody(c, refreshSchema);
      await container.auth.logout(body.refresh_token);
      return c.body(null, 204);
    })
    .get('/s/me', async (c) => {
      const actor = staffActor();
      return c.json(
        {
          id: actor.staffId,
          org_id: actor.orgId,
          branch_ids: actor.branchIds,
          role_keys: actor.roleKeys,
          permissions: await container.auth.permissionsFor(actor.orgId, actor.roleKeys),
        },
        200,
      );
    })
    .get('/s/kds/tickets', requirePermission(container, 'kds.bump'), async (c) => {
      const actor = staffActor();
      return c.json(
        await container.kds.getTickets({
          orgId: actor.orgId,
          branchIds: actor.branchIds,
          station: c.req.query('station') || undefined,
        }),
        200,
      );
    })
    .post('/s/kds/lines/:lineId/bump', requirePermission(container, 'kds.bump'), async (c) => {
      const actor = staffActor();
      return c.json(
        await container.kds.bump({
          orgId: actor.orgId,
          branchIds: actor.branchIds,
          staffId: actor.staffId,
          roleKey: actor.roleKeys[0] ?? null,
          lineId: uuidParam(c, 'lineId'),
        }),
        200,
      );
    })
    .post('/s/kds/tickets/:orderId/recall', requirePermission(container, 'kds.bump'), async (c) => {
      const actor = staffActor();
      const body = await jsonBody(c, recallSchema);
      return c.json(
        await container.kds.recall({
          orgId: actor.orgId,
          branchIds: actor.branchIds,
          staffId: actor.staffId,
          roleKey: actor.roleKeys[0] ?? null,
          orderId: uuidParam(c, 'orderId'),
          lineIds: body.line_ids,
        }),
        200,
      );
    })
    .post(
      '/s/kds/tickets/:orderId/reprint',
      requirePermission(container, 'kds.bump'),
      async (c) => {
        const actor = staffActor();
        return c.json(
          await container.kds.reprint({
            orgId: actor.orgId,
            branchIds: actor.branchIds,
            staffId: actor.staffId,
            roleKey: actor.roleKeys[0] ?? null,
            orderId: uuidParam(c, 'orderId'),
          }),
          202,
        );
      },
    )
    .get('/s/floor', async (c) => {
      const actor = staffActor();
      return c.json(
        await container.floor.getFloor(actor.orgId, branchFor(actor, c.req.query('branch_id'))),
        200,
      );
    })
    .patch('/s/tables/:id', requirePermission(container, 'floor.edit'), async (c) => {
      const actor = staffActor();
      const body = await jsonBody(c, tablePatchSchema);
      const branchId = branchFor(actor, c.req.query('branch_id'));
      return c.json(
        await container.floor.setTableStatus({
          orgId: actor.orgId,
          branchId,
          tableId: uuidParam(c, 'id'),
          status: body.status as never,
          actorId: actor.staffId,
          actorRole: actor.roleKeys[0] ?? null,
        }),
        200,
      );
    })
    .get('/s/shifts/current', async (c) => {
      const actor = staffActor();
      return c.json(
        await container.floor.currentShift(
          actor.orgId,
          branchFor(actor, c.req.query('branch_id')),
          actor.staffId,
        ),
        200,
      );
    })
    .post('/s/shifts/:id/close', async (c) => {
      const actor = staffActor();
      const body = await jsonBody(c, closeShiftSchema);
      const branchId = branchFor(actor, c.req.query('branch_id'));
      return c.json(
        await container.floor.closeShift({
          orgId: actor.orgId,
          branchId,
          staffId: actor.staffId,
          shiftId: uuidParam(c, 'id'),
          countedCash: body.counted_cash,
          actorRole: actor.roleKeys[0] ?? null,
        }),
        200,
      );
    })
    .use('/i/*', serviceAuth(container))
    .get('/i/cart', async (c) => {
      return c.json(await container.internalCart.getCart(uuidQuery(c, 'guest_session_id')), 200);
    })
    .post('/i/cart/items', async (c) => {
      const body = await jsonBody(c, cartAddSchema);
      return c.json(
        await container.internalCart.addItem({
          guest_session_id: body.guest_session_id,
          menu_item_id: body.menu_item_id,
          qty: body.qty,
          modifier_ids: body.modifier_ids,
          notes: body.notes,
        }),
        201,
      );
    })
    .patch('/i/cart/items/:lineId', async (c) => {
      const body = await jsonBody(c, cartPatchSchema);
      return c.json(
        await container.internalCart.patchItem(uuidParam(c, 'lineId'), {
          guest_session_id: body.guest_session_id,
          qty: body.qty,
          notes: body.notes,
        }),
        200,
      );
    })
    .delete('/i/cart/items/:lineId', async (c) => {
      return c.json(
        await container.internalCart.removeItem(
          uuidParam(c, 'lineId'),
          uuidQuery(c, 'guest_session_id'),
        ),
        200,
      );
    })
    .post('/i/cart/filters', async (c) => {
      const body = await jsonBody(c, cartFiltersSchema);
      return c.json(
        await container.internalCart.setFilters({
          guest_session_id: body.guest_session_id,
          filters: body.filters,
        }),
        201,
      );
    })
    .get('/i/menu/search', async (c) => {
      const q = c.req.query('q');
      if (!q) throw badRequest('q is required');
      return c.json(await container.internalCart.search(uuidQuery(c, 'guest_session_id'), q), 200);
    })
    .get('/i/menu/suggestions', async (c) => {
      return c.json(
        await container.internalCart.suggestions(uuidQuery(c, 'guest_session_id')),
        200,
      );
    })
    .get('/i/menu/items/:id', async (c) => {
      return c.json(
        await container.internalCart.itemDetail(
          uuidQuery(c, 'guest_session_id'),
          uuidParam(c, 'id'),
        ),
        200,
      );
    })
    .post('/i/human-help', async (c) => {
      const body = await jsonBody(c, humanHelpSchema);
      return c.json(
        await container.internalCart.humanHelp({
          guest_session_id: body.guest_session_id,
          reason: body.reason,
        }),
        201,
      );
    })
    .post('/i/cart/checkout', async (c) => {
      const body = await jsonBody(c, cartCheckoutSchema);
      return c.json(
        await container.internalCart.checkout({
          guest_session_id: body.guest_session_id,
          items: body.items,
          allergy_flags: body.allergy_flags,
        }),
        201,
      );
    })
    .post('/i/voice/sessions', async (c) => {
      return c.json(await container.voice.bootstrap(await rawJson(c)), 201);
    })
    .get('/i/voice/sessions/:id/menu-context', async (c) => {
      return c.json(await container.voice.menuContext(uuidParam(c, 'id')), 200);
    })
    .post('/i/voice/sessions/:id/turns', async (c) => {
      return c.json(await container.voice.appendTurn(uuidParam(c, 'id'), await rawJson(c)), 201);
    })
    .post('/i/voice/sessions/:id/events', async (c) => {
      return c.json(await container.voice.reportEvent(uuidParam(c, 'id'), await rawJson(c)), 201);
    })
    .post('/i/voice/sessions/:id/end', async (c) => {
      return c.json(await container.voice.end(uuidParam(c, 'id'), await rawJson(c)), 200);
    })
    .onError(problemHandler)
    .notFound((c) => notFoundHandler(c, container));
}

export type AppType = ReturnType<typeof createHonoApp>;
