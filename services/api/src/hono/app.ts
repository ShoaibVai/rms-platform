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
const createOrderSchema = z.object({
  items: z.array(orderLineSchema).min(1),
  allergy_flags: z.array(z.string()).optional(),
});
const staffCreateOrderSchema = createOrderSchema.extend({
  table_id: z.string().uuid(),
  channel: z.literal('waiter'),
});
const voidLineSchema = z.object({ reason: z.string().min(1).max(500) });
const approvalDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().max(500).optional(),
});
const guestHumanHelpSchema = z.object({ reason: z.string().max(500).optional() });
const paymentInitSchema = z.object({
  method: z.enum(['card', 'upi_qr', 'wallet']),
  split: z.boolean().optional(),
  tip_amount: z.string().regex(moneyPattern).optional(),
});
const paymentSplitSchema = z.object({
  parts: z
    .array(
      z.object({
        label: z.string().max(80),
        amount: z.string().regex(moneyPattern),
        item_line_ids: z.array(z.string().uuid()).optional(),
      }),
    )
    .min(2),
});
const cashClaimSchema = z.object({ note: z.string().max(500).optional() });
const qrClaimSchema = z.object({
  method_id: z.string().uuid(),
  amount: z.string().regex(moneyPattern).optional(),
  tip_amount: z.string().regex(moneyPattern).optional(),
  customer_reference: z.string().max(120).optional(),
});
const tipSchema = z.object({
  payment_id: z.string().uuid(),
  amount: z.string().regex(moneyPattern),
});
const cashCollectedSchema = z.object({ amount: z.string().regex(moneyPattern) });
const qrDecisionSchema = z.object({
  decision: z.enum(['confirm', 'reject']),
  amount: z.string().regex(moneyPattern).optional(),
  note: z.string().max(500).optional(),
});
const paymentMethodSchema = z.object({
  id: z.string().uuid().optional(),
  label: z.string().max(80),
  account_name: z.string().max(120).nullable().optional(),
  account_number: z.string().max(64).nullable().optional(),
  note: z.string().max(300).nullable().optional(),
  qr_image: z
    .string()
    .max(96_000)
    .regex(/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/),
  is_active: z.boolean().optional(),
  sort: z.number().int().min(0).max(99).optional(),
});
const putPaymentMethodsSchema = z.object({
  methods: z.array(paymentMethodSchema).max(10),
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
    .post('/g/orders', async (c) => {
      const actor = guestActor();
      const body = await jsonBody(c, createOrderSchema);
      return c.json(
        await container.ordering.createGuestOrder({
          orgId: actor.orgId,
          branchId: actor.branchId,
          guestSessionId: actor.guestSessionId,
          tableId: actor.tableId,
          dto: { items: body.items, allergy_flags: body.allergy_flags },
        }),
        201,
      );
    })
    .get('/g/orders/:id', async (c) => {
      const actor = guestActor();
      return c.json(
        await container.ordering.getGuestOrder(
          uuidParam(c, 'id'),
          actor.guestSessionId,
          actor.orgId,
          actor.branchId,
        ),
        200,
      );
    })
    .post('/g/orders/:id/items', async (c) => {
      const actor = guestActor();
      const body = await jsonBody(c, createOrderSchema);
      return c.json(
        await container.ordering.addGuestItems({
          orgId: actor.orgId,
          branchId: actor.branchId,
          guestSessionId: actor.guestSessionId,
          orderId: uuidParam(c, 'id'),
          dto: { items: body.items, allergy_flags: body.allergy_flags },
        }),
        201,
      );
    })
    .delete('/g/orders/:id/items/:lineId', async (c) => {
      const actor = guestActor();
      return c.json(
        await container.ordering.removeGuestLine({
          orgId: actor.orgId,
          branchId: actor.branchId,
          guestSessionId: actor.guestSessionId,
          orderId: uuidParam(c, 'id'),
          lineId: uuidParam(c, 'lineId'),
        }),
        200,
      );
    })
    .post('/g/human-help', async (c) => {
      const actor = guestActor();
      if (!actor.tableId) throw forbidden('Human help requires a table session');
      const body = await jsonBody(c, guestHumanHelpSchema);
      return c.json(
        await container.ordering.requestHumanHelp({
          orgId: actor.orgId,
          branchId: actor.branchId,
          tableId: actor.tableId,
          guestSessionId: actor.guestSessionId,
          reason: body.reason ?? null,
        }),
        201,
      );
    })
    .post('/g/orders/:id/pay/init', async (c) => {
      const actor = guestActor();
      const body = await jsonBody(c, paymentInitSchema);
      return c.json(
        await container.payments.initPayment(
          { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
          uuidParam(c, 'id'),
          body,
        ),
        201,
      );
    })
    .post('/g/orders/:id/pay/split', async (c) => {
      const actor = guestActor();
      const body = await jsonBody(c, paymentSplitSchema);
      return c.json(
        await container.payments.split(
          { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
          uuidParam(c, 'id'),
          body,
        ),
        201,
      );
    })
    .post('/g/orders/:id/pay/cash-claim', async (c) => {
      const actor = guestActor();
      const body = await jsonBody(c, cashClaimSchema);
      return c.json(
        await container.payments.claimCash(
          { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
          uuidParam(c, 'id'),
          body,
        ),
        201,
      );
    })
    .get('/g/orders/:id/pay/options', async (c) => {
      const actor = guestActor();
      return c.json(
        await container.payments.qrOptions(
          { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
          uuidParam(c, 'id'),
        ),
        200,
      );
    })
    .post('/g/orders/:id/pay/qr-claim', async (c) => {
      const actor = guestActor();
      const body = await jsonBody(c, qrClaimSchema);
      return c.json(
        await container.payments.claimQr(
          { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
          uuidParam(c, 'id'),
          body,
        ),
        201,
      );
    })
    .post('/g/orders/:id/tip', async (c) => {
      const actor = guestActor();
      const body = await jsonBody(c, tipSchema);
      return c.json(
        await container.payments.addTip(
          { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
          uuidParam(c, 'id'),
          body,
        ),
        200,
      );
    })
    .get('/g/orders/:id/receipt', async (c) => {
      const actor = guestActor();
      return c.json(
        await container.payments.receipt(
          { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
          uuidParam(c, 'id'),
        ),
        200,
      );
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
    .post('/s/orders', requirePermission(container, 'orders.create'), async (c) => {
      const actor = staffActor();
      const body = await jsonBody(c, staffCreateOrderSchema);
      return c.json(
        await container.ordering.createStaffOrder({
          orgId: actor.orgId,
          branchIds: actor.branchIds,
          staffId: actor.staffId,
          roleKeys: actor.roleKeys,
          dto: {
            table_id: body.table_id,
            channel: body.channel,
            items: body.items,
            allergy_flags: body.allergy_flags,
          },
        }),
        201,
      );
    })
    .post('/s/orders/:id/fire', requirePermission(container, 'orders.fire'), async (c) => {
      const actor = staffActor();
      return c.json(
        await container.ordering.fireOrder({
          orgId: actor.orgId,
          branchIds: actor.branchIds,
          staffId: actor.staffId,
          orderId: uuidParam(c, 'id'),
        }),
        200,
      );
    })
    .post(
      '/s/orders/:id/lines/:lineId/void',
      requirePermission(container, 'orders.create'),
      async (c) => {
        const actor = staffActor();
        const body = await jsonBody(c, voidLineSchema);
        const permissions = currentRequestContext()?.permissions ?? new Set<string>();
        return c.json(
          await container.ordering.voidLine({
            orgId: actor.orgId,
            branchIds: actor.branchIds,
            staffId: actor.staffId,
            roleKeys: actor.roleKeys,
            permissions: permissions as Set<string>,
            orderId: uuidParam(c, 'id'),
            lineId: uuidParam(c, 'lineId'),
            reason: body.reason,
            action: 'void',
          }),
          200,
        );
      },
    )
    .post(
      '/s/orders/:id/lines/:lineId/comp',
      requirePermission(container, 'orders.create'),
      async (c) => {
        const actor = staffActor();
        const body = await jsonBody(c, voidLineSchema);
        const permissions = currentRequestContext()?.permissions ?? new Set<string>();
        return c.json(
          await container.ordering.voidLine({
            orgId: actor.orgId,
            branchIds: actor.branchIds,
            staffId: actor.staffId,
            roleKeys: actor.roleKeys,
            permissions: permissions as Set<string>,
            orderId: uuidParam(c, 'id'),
            lineId: uuidParam(c, 'lineId'),
            reason: body.reason,
            action: 'comp',
          }),
          200,
        );
      },
    )
    .get('/s/approvals', requirePermission(container, 'approvals.decide'), async (c) => {
      const actor = staffActor();
      return c.json(
        await container.ordering.listApprovals({
          orgId: actor.orgId,
          branchIds: actor.branchIds,
        }),
        200,
      );
    })
    .post(
      '/s/approvals/:id/decide',
      requirePermission(container, 'approvals.decide'),
      async (c) => {
        const actor = staffActor();
        const body = await jsonBody(c, approvalDecisionSchema);
        return c.json(
          await container.ordering.decideApproval({
            orgId: actor.orgId,
            branchIds: actor.branchIds,
            staffId: actor.staffId,
            roleKeys: actor.roleKeys,
            approvalId: uuidParam(c, 'id'),
            decision: body.decision,
            note: body.note,
          }),
          200,
        );
      },
    )
    .post(
      '/s/orders/:id/cash-collected',
      requirePermission(container, 'orders.fire'),
      async (c) => {
        const actor = staffActor();
        const body = await jsonBody(c, cashCollectedSchema);
        return c.json(
          await container.payments.cashCollected({
            orgId: actor.orgId,
            branchIds: actor.branchIds,
            staffId: actor.staffId,
            roleKey: actor.roleKeys[0] ?? null,
            orderId: uuidParam(c, 'id'),
            amount: body.amount,
          }),
          200,
        );
      },
    )
    .get('/s/payments/pending', requirePermission(container, 'orders.fire'), async (c) => {
      const actor = staffActor();
      return c.json(
        await container.payments.listPendingQr({
          orgId: actor.orgId,
          branchIds: actor.branchIds,
        }),
        200,
      );
    })
    .post(
      '/s/payments/:paymentId/decide',
      requirePermission(container, 'orders.fire'),
      async (c) => {
        const actor = staffActor();
        const body = await jsonBody(c, qrDecisionSchema);
        return c.json(
          await container.payments.decideQr({
            orgId: actor.orgId,
            branchIds: actor.branchIds,
            staffId: actor.staffId,
            roleKey: actor.roleKeys[0] ?? null,
            paymentId: uuidParam(c, 'paymentId'),
            decision: body.decision,
            ...(body.amount ? { amount: body.amount } : {}),
            ...(body.note ? { note: body.note } : {}),
          }),
          200,
        );
      },
    )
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
    .use('/a/*', staffAuth(container))
    .get(
      '/a/branches/:id/payment-methods',
      requirePermission(container, 'menu.overrides'),
      async (c) => {
        const actor = staffActor();
        const branchId = uuidParam(c, 'id');
        if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
        return c.json(await container.payments.listPaymentMethods(actor.orgId, branchId), 200);
      },
    )
    .put(
      '/a/branches/:id/payment-methods',
      requirePermission(container, 'menu.overrides'),
      async (c) => {
        const actor = staffActor();
        const branchId = uuidParam(c, 'id');
        if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
        const body = await jsonBody(c, putPaymentMethodsSchema);
        return c.json(
          await container.payments.putPaymentMethods({
            orgId: actor.orgId,
            branchId,
            staffId: actor.staffId,
            methods: body.methods,
          }),
          200,
        );
      },
    )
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
