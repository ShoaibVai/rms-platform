import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { LOCALES, PERMISSION_KEYS, PREP_STATIONS, TABLE_STATUSES } from '@rms/shared-types';
import {
  guestAgentTurnRequestSchema,
  localeSchema,
  staffInviteRequestSchema,
} from '@rms/shared-types';
import { sql } from '@rms/db/drizzle';
import { currentRequestContext } from '../platform/request-context.js';
import { apiMetrics } from '../platform/metrics.js';
import { badRequest, forbidden, rateLimited } from '../platform/problems.js';
import { guestAuth, requireManager, requirePermission, serviceAuth, staffAuth } from './auth.js';
import type { HonoContainer } from './container.js';
import { requestContext } from './context.js';
import { idempotency } from './idempotency.js';
import { notFoundHandler, problemHandler } from './problems.js';
import { guestAppBaseUrl, resolvePublicBaseUrl } from './public-url.js';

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
// Guest cart (ADR-013). The guest session always comes from the token, so none
// of these bodies carry `guest_session_id` (AGENTS §5B).
const guestCartAddSchema = z.object({
  line_id: z.string().uuid().optional(),
  menu_item_id: z.string().uuid(),
  qty: z.number().int().min(1),
  modifier_ids: z.array(z.string().uuid()).optional(),
  notes: z.string().max(500).nullable().optional(),
});
const guestCartPatchSchema = z.object({
  qty: z.number().int().min(1).optional(),
  notes: z.string().max(500).nullable().optional(),
  cart_version: z.number().int().min(0).optional(),
});
const guestCartFiltersSchema = z.object({
  allergens: z.array(z.string().min(1).max(80)).max(20),
});
const guestCartCheckoutSchema = z.object({ cart_version: z.number().int().min(0) });
const orderLineSchema = z.object({
  /** Client line reference echoed in `sold_out_line_ids` (UI-18). */
  line_id: z.string().uuid().optional(),
  menu_item_id: z.string().uuid(),
  qty: z.number().int().min(1),
  modifier_ids: z.array(z.string().uuid()).optional(),
  notes: z.string().max(500).optional(),
});
const cartCheckoutSchema = z.object({
  guest_session_id: z.string().uuid(),
  // ADR-013 §5: items and allergy flags are read from the durable draft.
  cart_version: z.number().int().min(0),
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
const branchCreateSchema = z.object({
  code: z.string().min(1).max(40),
  name: z.string().min(1).max(160),
  locale: z.enum(LOCALES).optional(),
  timezone: z.string().max(80).optional(),
  tax_rate: z.string().regex(moneyPattern).optional(),
  service_charge_rate: z.string().regex(moneyPattern).optional(),
  voice_persona_name: z.string().max(80).nullable().optional(),
  voice_persona_avatar_url: z.string().url().nullable().optional(),
  voice_config: z.record(z.unknown()).optional(),
  address: z.record(z.unknown()).optional(),
});
const branchUpdateSchema = branchCreateSchema.partial().extend({
  is_active: z.boolean().optional(),
});
const qrSheetQuerySchema = z.object({
  format: z.enum(['pdf', 'png', 'svg']).default('pdf'),
});
const putSettingSchema = z.object({ value: z.unknown() });
const putRolePermissionsSchema = z.object({
  permissions: z.array(z.enum(PERMISSION_KEYS)).min(1),
});
const menuItemCreateSchema = z.object({
  category_id: z.string().uuid(),
  slug: z.string().max(120),
  name_i18n: z.record(z.string()),
  description_i18n: z.record(z.string()).optional(),
  image_url: z.string().url().nullable().optional(),
  base_price: z.string().regex(moneyPattern),
  dietary_tags: z.array(z.string()).optional(),
  allergens: z.array(z.string()).optional(),
  prep_station: z.enum(PREP_STATIONS),
  prep_minutes: z.number().int().min(0),
  is_active: z.boolean().optional(),
});
const menuItemUpdateSchema = menuItemCreateSchema.partial();
const branchOverrideSchema = z.object({
  price_override: z.string().regex(moneyPattern).nullable().optional(),
  is_available: z.boolean(),
  is_hidden: z.boolean(),
  available_count: z.number().int().min(0).nullable().optional(),
});
const publishMenuSchema = z.object({ branch_id: z.string().uuid() });
const inventoryAdjustSchema = z.object({
  ingredient_id: z.string().uuid(),
  delta: z.string().regex(/^-?\d+(\.\d{1,3})?$/),
  reason: z.string().min(1).max(500),
});
const inventoryWasteSchema = z.object({
  ingredient_id: z.string().uuid(),
  qty: z.string().regex(/^\d+(\.\d{1,3})?$/),
  reason: z.string().min(1).max(500),
});
const recipeItemSchema = z.object({
  ingredient_id: z.string().uuid(),
  qty_per_portion: z.string().regex(/^\d+(\.\d{1,4})?$/),
});
const putRecipeSchema = z.object({
  yield_portions: z.number().int().min(1).optional(),
  items: z.array(recipeItemSchema),
});
const purchaseOrderItemSchema = z.object({
  ingredient_id: z.string().uuid(),
  qty_ordered: z.string().regex(/^\d+(\.\d{1,3})?$/),
  unit_cost: z.string().regex(/^\d+(\.\d{1,4})?$/),
});
const createPurchaseOrderSchema = z.object({
  supplier_id: z.string().uuid(),
  items: z.array(purchaseOrderItemSchema).min(1),
});
const receivePurchaseOrderSchema = z.object({
  items: z
    .array(
      z.object({
        ingredient_id: z.string().uuid(),
        qty_received: z.string().regex(/^\d+(\.\d{1,3})?$/),
      }),
    )
    .min(1),
});
const createSupplierSchema = z.object({
  name: z.string().min(1).max(120),
  contact_name: z.string().max(120).optional(),
  phone: z.string().max(40).optional(),
});
const guestSegmentSchema = z.enum(['new', 'regular', 'lapsed', 'vip']);
const guestUpdateSchema = z.object({
  notes: z.string().max(2_000).nullable().optional(),
  segment: guestSegmentSchema.optional(),
  consent_contact: z.boolean().optional(),
});
const loyaltyAdjustSchema = z.object({
  delta: z.number().int(),
  reason: z.string().min(1).max(300),
});
const reservationSourceSchema = z.enum(['qr', 'phone', 'whatsapp', 'walk_in']);
const reservationStatusSchema = z.enum(['pending', 'confirmed', 'seated', 'no_show', 'cancelled']);
const createReservationSchema = z.object({
  guest_id: z.string().uuid().optional(),
  table_id: z.string().uuid().optional(),
  party_size: z.number().int().min(1),
  slot: z.string().min(1),
  source: reservationSourceSchema.optional(),
});
const updateReservationSchema = z.object({
  table_id: z.string().uuid().optional(),
  party_size: z.number().int().min(1).optional(),
  slot: z.string().min(1).optional(),
  status: reservationStatusSchema.optional(),
});
const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(2_000).optional(),
});
const reviewStatusSchema = z.enum(['new', 'replied', 'recovered', 'closed']);
const updateReviewSchema = z.object({
  status: reviewStatusSchema.optional(),
  recovery_note: z.string().max(2_000).nullable().optional(),
});
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timePattern = /^\d{2}:\d{2}$/;
const scheduleEntrySchema = z.object({
  staff_id: z.string().uuid(),
  work_date: z.string().regex(datePattern),
  start_at: z.string().regex(timePattern),
  end_at: z.string().regex(timePattern),
  role_id: z.string().uuid().optional(),
});
const putScheduleSchema = z.object({
  from: z.string().regex(datePattern),
  to: z.string().regex(datePattern),
  entries: z.array(scheduleEntrySchema),
});
const clockSchema = z.object({ action: z.enum(['in', 'out']) });
const floorPlanTableShapeSchema = z.enum(['square', 'round', 'rect']);
const floorPlanSchema = z.object({
  zones: z.array(
    z.object({
      id: z.string().uuid().optional(),
      name: z.string().max(80),
      sort: z.number().int(),
      tables: z.array(
        z.object({
          id: z.string().uuid().optional(),
          zone_id: z.string().uuid().optional(),
          label: z.string().max(40),
          seats: z.number().int().min(1),
          shape: floorPlanTableShapeSchema,
          x: z.number().int().min(0),
          y: z.number().int().min(0),
        }),
      ),
    }),
  ),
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

/** Cart scope is derived from the verified guest token, never from the body. */
function cartScope(actor: {
  orgId: string;
  branchId: string;
  guestSessionId: string;
  tableId: string | null;
}) {
  return {
    orgId: actor.orgId,
    branchId: actor.branchId,
    guestSessionId: actor.guestSessionId,
    tableId: actor.tableId,
  };
}

async function rawJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw badRequest('Request body must be valid JSON');
  }
}

/**
 * JSON body validator on the route chain (ADR-015 point 1).
 *
 * `zValidator` carries the body type into the route so `hc<AppType>` types
 * `json` on the client. The hook rethrows the `ZodError` so `problemHandler`
 * keeps emitting RFC 9457 `validation-failed` problems.
 */
function json<S extends z.ZodTypeAny>(schema: S) {
  return zValidator('json', schema, (result) => {
    if (!result.success) throw result.error;
  });
}

/**
 * The API surface (ADR-010). This is the only router; `hono/container.ts`
 * resolves the services and `hono/realtime.ts` attaches Socket.IO.
 */
export function createHonoApp(container: HonoContainer) {
  return (
    new Hono()
      .use('*', requestContext())
      .get('/health', async (c) => {
        await container.db.execute(sql`select 1`);
        const redis = await container.redis.ping();
        return c.json(
          { status: 'ok', database: 'ok', redis: redis === 'PONG' ? 'ok' : 'down' },
          200,
        );
      })
      .get('/metrics', (c) => {
        c.header('content-type', 'text/plain; version=0.0.4; charset=utf-8');
        c.header('cache-control', 'no-store');
        return c.body(apiMetrics.render(), 200);
      })
      .post('/g/session', json(guestSessionSchema), async (c) => {
        const body = c.req.valid('json');
        return c.json(await container.qr.mintSession(body.qr_token), 201);
      })
      .use('/g/*', guestAuth(container), idempotency(container))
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
      .get('/g/branch-info', async (c) => {
        const actor = guestActor();
        return c.json(await container.settings.guestInfo(actor.orgId, actor.branchId), 200);
      })
      .post('/g/orders', json(createOrderSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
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
      .post('/g/orders/:id/items', json(createOrderSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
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
      .post('/g/human-help', json(guestHumanHelpSchema), async (c) => {
        const actor = guestActor();
        if (!actor.tableId) throw forbidden('Human help requires a table session');
        const body = c.req.valid('json');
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
      // ---- durable cart (ADR-013) -------------------------------------------
      .get('/g/cart', async (c) => {
        const actor = guestActor();
        return c.json(await container.cart.getCart(cartScope(actor)), 200);
      })
      .post('/g/cart/items', json(guestCartAddSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(await container.cart.addItem(cartScope(actor), body), 201);
      })
      .patch('/g/cart/items/:lineId', json(guestCartPatchSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(
          await container.cart.patchItem(cartScope(actor), uuidParam(c, 'lineId'), body),
          200,
        );
      })
      .delete('/g/cart/items/:lineId', async (c) => {
        const actor = guestActor();
        return c.json(
          await container.cart.removeItem(cartScope(actor), uuidParam(c, 'lineId')),
          200,
        );
      })
      .post('/g/cart/filters', json(guestCartFiltersSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(await container.cart.setFilters(cartScope(actor), body), 200);
      })
      .post('/g/cart/checkout', json(guestCartCheckoutSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(await container.cart.checkout(cartScope(actor), body), 201);
      })
      .post('/g/orders/:id/pay/init', json(paymentInitSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(
          await container.payments.initPayment(
            { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
            uuidParam(c, 'id'),
            body,
          ),
          201,
        );
      })
      .post('/g/orders/:id/pay/split', json(paymentSplitSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(
          await container.payments.split(
            { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
            uuidParam(c, 'id'),
            body,
          ),
          201,
        );
      })
      .post('/g/orders/:id/pay/cash-claim', json(cashClaimSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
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
      .post('/g/orders/:id/pay/qr-claim', json(qrClaimSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(
          await container.payments.claimQr(
            { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
            uuidParam(c, 'id'),
            body,
          ),
          201,
        );
      })
      .post('/g/orders/:id/tip', json(tipSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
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
      .post('/g/orders/:id/review', json(createReviewSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(
          await container.reviews.createGuest({
            orgId: actor.orgId,
            branchId: actor.branchId,
            guestSessionId: actor.guestSessionId,
            orderId: uuidParam(c, 'id'),
            rating: body.rating,
            ...(body.comment ? { comment: body.comment } : {}),
          }),
          201,
        );
      })
      // ---- guest agent text fallback + quick replies (CUS-11…14, UI-11/16) --
      .get('/g/agent/quick-replies', async (c) => {
        const actor = guestActor();
        const locale = localeSchema.parse(c.req.query('locale') ?? 'en');
        return c.json(
          await container.voice.guestQuickReplies(actor.orgId, actor.branchId, locale),
          200,
        );
      })
      .post('/g/agent/turns', json(guestAgentTurnRequestSchema), async (c) => {
        const actor = guestActor();
        const body = c.req.valid('json');
        return c.json(
          await container.voice.appendGuestTurn({
            orgId: actor.orgId,
            branchId: actor.branchId,
            guestSessionId: actor.guestSessionId,
            body,
          }),
          201,
        );
      })
      .post('/s/auth/login', json(loginSchema), async (c) => {
        const body = c.req.valid('json');
        const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
        const limit = await container.rateLimits.consume(
          `login:${ip}:${body.email.toLowerCase()}`,
          container.config.env.LOGIN_RATE_LIMIT_PER_MIN,
          60,
        );
        if (!limit.allowed) throw rateLimited(limit.retryAfterSeconds);
        return c.json(await container.auth.login(body.email, body.password), 200);
      })
      .post('/s/auth/refresh', json(refreshSchema), async (c) => {
        const body = c.req.valid('json');
        return c.json(await container.auth.refresh(body.refresh_token), 200);
      })
      .use('/s/*', staffAuth(container), idempotency(container))
      .post('/s/auth/logout', json(refreshSchema), async (c) => {
        const body = c.req.valid('json');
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
      .post(
        '/s/timeclock',
        requirePermission(container, 'orders.create'),
        json(clockSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          const branchId = branchFor(actor, c.req.query('branch_id'));
          return c.json(
            await container.staffing.clock({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              action: body.action,
            }),
            200,
          );
        },
      )
      .get('/s/timeclock', requirePermission(container, 'orders.create'), async (c) => {
        const actor = staffActor();
        const branchId = branchFor(actor, c.req.query('branch_id'));
        return c.json(await container.staffing.current(actor.orgId, branchId, actor.staffId), 200);
      })
      .post(
        '/s/orders',
        requirePermission(container, 'orders.create'),
        json(staffCreateOrderSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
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
        },
      )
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
        json(voidLineSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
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
        json(voidLineSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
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
        json(approvalDecisionSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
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
        json(cashCollectedSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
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
        json(qrDecisionSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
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
      .post(
        '/s/kds/tickets/:orderId/recall',
        requirePermission(container, 'kds.bump'),
        json(recallSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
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
        },
      )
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
      .patch(
        '/s/tables/:id',
        requirePermission(container, 'floor.edit'),
        json(tablePatchSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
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
        },
      )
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
      .post('/s/shifts/:id/close', json(closeShiftSchema), async (c) => {
        const actor = staffActor();
        const body = c.req.valid('json');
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
      .use('/a/*', staffAuth(container), idempotency(container))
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
        json(putPaymentMethodsSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
          const body = c.req.valid('json');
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
      .put(
        '/a/branches/:id/floor',
        requirePermission(container, 'floor.edit'),
        json(floorPlanSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
          const body = c.req.valid('json');
          return c.json(
            await container.floor.replaceFloorPlan({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              zones: body.zones,
            }),
            200,
          );
        },
      )
      // OPS-09 / UI-25: durable print ledger read (ADR-014). The worker owns the
      // status transitions; this is read-only.
      .get('/a/branches/:id/print-jobs', requirePermission(container, 'kds.bump'), async (c) => {
        const actor = staffActor();
        const branchId = uuidParam(c, 'id');
        if (!actor.branchIds.includes(branchId))
          throw forbidden('Branch is outside your token scope');
        const rawLimit = Number(c.req.query('limit') ?? 50);
        const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
        return c.json(
          await container.kds.listPrintJobs({
            orgId: actor.orgId,
            branchIds: actor.branchIds,
            branchId,
            limit,
          }),
          200,
        );
      })
      .get('/a/branches', requireManager(container), async (c) => {
        const actor = staffActor();
        return c.json(await container.tenancy.listBranches(actor.orgId), 200);
      })
      .post(
        '/a/branches',
        requirePermission(container, 'branches.manage'),
        json(branchCreateSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(
            await container.tenancy.createBranch(actor.orgId, body, actor.staffId),
            201,
          );
        },
      )
      .patch(
        '/a/branches/:id',
        requirePermission(container, 'branches.manage'),
        json(branchUpdateSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.tenancy.updateBranch(actor.orgId, branchId, body, actor.staffId),
            200,
          );
        },
      )
      .get('/a/branches/:id/qr-sheet', requirePermission(container, 'menu.publish'), async (c) => {
        const actor = staffActor();
        const branchId = uuidParam(c, 'id');
        if (!actor.branchIds.includes(branchId))
          throw forbidden('Branch is outside your token scope');
        const format = qrSheetQuerySchema.parse({ format: c.req.query('format') ?? 'pdf' }).format;
        // MGT-16 / UI-31: encode the hosted domain, not a build-time constant.
        const guestBaseUrl = guestAppBaseUrl(
          resolvePublicBaseUrl(c, container.config.env.PUBLIC_BASE_URL),
        );
        return c.json(
          await container.tenancy.qrSheet({
            orgId: actor.orgId,
            branchId,
            format,
            guestBaseUrl,
          }),
          200,
        );
      })
      .get('/a/branches/:id/switch', requireManager(container), async (c) => {
        const actor = staffActor();
        const branchId = uuidParam(c, 'id');
        if (!actor.branchIds.includes(branchId))
          throw forbidden('Branch is outside your token scope');
        return c.json(
          await container.auth.switchBranch(
            actor.staffId,
            actor.orgId,
            actor.branchIds,
            actor.roleKeys,
            branchId,
          ),
          200,
        );
      })
      .get('/a/menu/items', requirePermission(container, 'menu.publish'), async (c) => {
        const actor = staffActor();
        return c.json(await container.menu.listItems(actor.orgId), 200);
      })
      .post(
        '/a/menu/items',
        requirePermission(container, 'menu.publish'),
        json(menuItemCreateSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(await container.menu.createItem(actor.orgId, body, actor.staffId), 201);
        },
      )
      .patch(
        '/a/menu/items/:id',
        requirePermission(container, 'menu.publish'),
        json(menuItemUpdateSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(
            await container.menu.updateItem(uuidParam(c, 'id'), actor.orgId, body, actor.staffId),
            200,
          );
        },
      )
      .post(
        '/a/menu/publish',
        requirePermission(container, 'menu.publish'),
        json(publishMenuSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          container.menu.assertBranchScope(body.branch_id, actor.branchIds);
          return c.json(
            await container.menu.publish(body.branch_id, actor.orgId, actor.staffId),
            200,
          );
        },
      )
      .put(
        '/a/branches/:id/overrides/:itemId',
        requirePermission(container, 'menu.overrides'),
        json(branchOverrideSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          container.menu.assertBranchScope(branchId, actor.branchIds);
          const body = c.req.valid('json');
          return c.json(
            await container.menu.putOverride(
              branchId,
              uuidParam(c, 'itemId'),
              actor.orgId,
              body,
              actor.staffId,
            ),
            200,
          );
        },
      )
      .get('/a/branches/:id/menu', requirePermission(container, 'orders.create'), async (c) => {
        const actor = staffActor();
        const branchId = uuidParam(c, 'id');
        container.menu.assertBranchScope(branchId, actor.branchIds);
        return c.json(await container.menu.getMenu(actor.orgId, branchId), 200);
      })
      .get(
        '/a/branches/:id/menu/items/:itemId',
        requirePermission(container, 'orders.create'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          container.menu.assertBranchScope(branchId, actor.branchIds);
          return c.json(
            await container.menu.getItem(uuidParam(c, 'itemId'), actor.orgId, branchId),
            200,
          );
        },
      )
      .get('/a/settings', requirePermission(container, 'reports.view.branch'), async (c) => {
        const actor = staffActor();
        return c.json(await container.settings.listSettings(actor.orgId), 200);
      })
      .put(
        '/a/settings/:key',
        requirePermission(container, 'rbac.manage'),
        json(putSettingSchema),
        async (c) => {
          const actor = staffActor();
          const key = c.req.param('key') ?? '';
          if (!/^[a-z0-9_.-]{1,80}$/.test(key)) throw badRequest('Invalid setting key');
          const body = c.req.valid('json');
          return c.json(
            await container.settings.putSetting({
              orgId: actor.orgId,
              staffId: actor.staffId,
              key,
              value: body.value,
            }),
            200,
          );
        },
      )
      .get('/a/rbac/roles', requirePermission(container, 'reports.view.branch'), async (c) => {
        const actor = staffActor();
        return c.json(await container.settings.rbacMatrix(actor.orgId), 200);
      })
      .put(
        '/a/rbac/roles/:roleId/permissions',
        requirePermission(container, 'rbac.manage'),
        json(putRolePermissionsSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(
            await container.settings.putRolePermissions({
              orgId: actor.orgId,
              staffId: actor.staffId,
              roleId: uuidParam(c, 'roleId'),
              permissions: body.permissions,
            }),
            200,
          );
        },
      )
      .get('/a/integrations', requirePermission(container, 'reports.view.branch'), async (c) => {
        const actor = staffActor();
        return c.json(
          await container.settings.integrations(
            actor.orgId,
            branchFor(actor, c.req.query('branch_id')),
          ),
          200,
        );
      })
      .get(
        '/a/branches/:id/inventory',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          return c.json(
            await container.inventory.list(actor.orgId, branchId, c.req.query('low') === 'true'),
            200,
          );
        },
      )
      .get(
        '/a/branches/:id/inventory/movements',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const rawLimit = c.req.query('limit');
          const limit = rawLimit ? Number(rawLimit) || 50 : 50;
          return c.json(await container.inventory.movements(actor.orgId, branchId, limit), 200);
        },
      )
      .post(
        '/a/branches/:id/inventory/adjust',
        requirePermission(container, 'inventory.adjust'),
        json(inventoryAdjustSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.inventory.adjust({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              dto: body,
            }),
            200,
          );
        },
      )
      .post(
        '/a/branches/:id/inventory/waste',
        requirePermission(container, 'inventory.waste'),
        json(inventoryWasteSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.inventory.waste({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              dto: body,
            }),
            200,
          );
        },
      )
      .get('/a/recipes', requirePermission(container, 'menu.publish'), async (c) => {
        const actor = staffActor();
        return c.json(await container.recipes.list(actor.orgId), 200);
      })
      .get('/a/recipes/ingredients', requirePermission(container, 'menu.publish'), async (c) => {
        const actor = staffActor();
        return c.json(await container.recipes.ingredients(actor.orgId), 200);
      })
      .put(
        '/a/recipes/:itemId',
        requirePermission(container, 'menu.publish'),
        json(putRecipeSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(
            await container.recipes.put({
              orgId: actor.orgId,
              staffId: actor.staffId,
              menuItemId: uuidParam(c, 'itemId'),
              dto: body,
            }),
            200,
          );
        },
      )
      .get('/a/suppliers', requirePermission(container, 'reports.view.branch'), async (c) => {
        const actor = staffActor();
        return c.json(await container.procurement.suppliers(actor.orgId), 200);
      })
      .post(
        '/a/suppliers',
        requirePermission(container, 'inventory.adjust'),
        json(createSupplierSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(
            await container.procurement.createSupplier({
              orgId: actor.orgId,
              staffId: actor.staffId,
              dto: body,
            }),
            201,
          );
        },
      )
      .get(
        '/a/branches/:id/purchase-orders',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          return c.json(await container.procurement.listPurchaseOrders(actor.orgId, branchId), 200);
        },
      )
      .post(
        '/a/branches/:id/purchase-orders',
        requirePermission(container, 'inventory.adjust'),
        json(createPurchaseOrderSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.procurement.createPurchaseOrder({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              dto: body,
            }),
            201,
          );
        },
      )
      .post(
        '/a/branches/:id/purchase-orders/:poId/receive',
        requirePermission(container, 'inventory.adjust'),
        json(receivePurchaseOrderSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.procurement.receivePurchaseOrder({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              poId: uuidParam(c, 'poId'),
              dto: body,
            }),
            200,
          );
        },
      )
      .get('/a/guests', requirePermission(container, 'reports.view.branch'), async (c) => {
        const actor = staffActor();
        const rawLimit = c.req.query('limit');
        return c.json(
          await container.crm.list(
            actor.orgId,
            c.req.query('segment') || undefined,
            rawLimit ? Number(rawLimit) || 50 : 50,
            c.req.query('cursor') || undefined,
          ),
          200,
        );
      })
      .get('/a/guests/:id', requirePermission(container, 'reports.view.branch'), async (c) => {
        const actor = staffActor();
        return c.json(await container.crm.detail(actor.orgId, uuidParam(c, 'id')), 200);
      })
      .patch(
        '/a/guests/:id',
        requirePermission(container, 'approvals.decide'),
        json(guestUpdateSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(
            await container.crm.update({
              orgId: actor.orgId,
              staffId: actor.staffId,
              guestId: uuidParam(c, 'id'),
              ...(body.notes !== undefined ? { notes: body.notes } : {}),
              ...(body.segment ? { segment: body.segment } : {}),
              ...(body.consent_contact !== undefined
                ? { consent_contact: body.consent_contact }
                : {}),
            }),
            200,
          );
        },
      )
      .post(
        '/a/guests/:id/loyalty',
        requirePermission(container, 'approvals.decide'),
        json(loyaltyAdjustSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(
            await container.crm.adjustPoints({
              orgId: actor.orgId,
              staffId: actor.staffId,
              guestId: uuidParam(c, 'id'),
              delta: body.delta,
              reason: body.reason,
            }),
            200,
          );
        },
      )
      .post(
        '/a/guests/:id/export',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          return c.json(
            await container.crm.exportData({
              orgId: actor.orgId,
              branchIds: actor.branchIds,
              staffId: actor.staffId,
              actorRole: actor.roleKeys[0],
              guestId: uuidParam(c, 'id'),
            }),
            200,
          );
        },
      )
      .post('/a/guests/:id/delete', requirePermission(container, 'approvals.decide'), async (c) => {
        const actor = staffActor();
        return c.json(
          await container.crm.deleteGuest({
            orgId: actor.orgId,
            branchIds: actor.branchIds,
            staffId: actor.staffId,
            actorRole: actor.roleKeys[0],
            guestId: uuidParam(c, 'id'),
          }),
          200,
        );
      })
      .get(
        '/a/branches/:id/reservations',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          return c.json(
            await container.reservations.list(actor.orgId, branchId, c.req.query('date')),
            200,
          );
        },
      )
      .post(
        '/a/branches/:id/reservations',
        requirePermission(container, 'reservations.edit'),
        json(createReservationSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.reservations.create({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              dto: body,
            }),
            201,
          );
        },
      )
      .patch(
        '/a/branches/:id/reservations/:reservationId',
        requirePermission(container, 'reservations.edit'),
        json(updateReservationSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.reservations.update({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              reservationId: uuidParam(c, 'reservationId'),
              dto: body,
            }),
            200,
          );
        },
      )
      .get(
        '/a/branches/:id/reports/sales',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const by = c.req.query('by');
          const group = by === 'hour' || by === 'station' ? by : 'item';
          return c.json(
            await container.reports.sales(actor.orgId, branchId, group, c.req.query('date')),
            200,
          );
        },
      )
      .get(
        '/a/branches/:id/reports/voice-funnel',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          return c.json(
            await container.reports.voiceFunnel(actor.orgId, branchId, c.req.query('date')),
            200,
          );
        },
      )
      .get(
        '/a/branches/:id/reports/insights',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          return c.json(
            await container.reports.insights(actor.orgId, branchId, c.req.query('date')),
            200,
          );
        },
      )
      .get(
        '/a/branches/:id/reviews',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          return c.json(
            await container.reviews.list(actor.orgId, branchId, c.req.query('status')),
            200,
          );
        },
      )
      .patch(
        '/a/branches/:id/reviews/:reviewId',
        requirePermission(container, 'approvals.decide'),
        json(updateReviewSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.reviews.update({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              reviewId: uuidParam(c, 'reviewId'),
              ...(body.status ? { status: body.status } : {}),
              ...(body.recovery_note !== undefined ? { recovery_note: body.recovery_note } : {}),
            }),
            200,
          );
        },
      )
      .get('/a/staff', requirePermission(container, 'reports.view.branch'), async (c) => {
        const actor = staffActor();
        return c.json(await container.staffing.staff(actor.orgId), 200);
      })
      .post(
        '/a/staff',
        requirePermission(container, 'rbac.manage'),
        json(staffInviteRequestSchema),
        async (c) => {
          const actor = staffActor();
          const body = c.req.valid('json');
          return c.json(
            await container.staffing.invite({
              orgId: actor.orgId,
              branchIds: actor.branchIds,
              actorId: actor.staffId,
              dto: body,
            }),
            201,
          );
        },
      )
      .get(
        '/a/branches/:id/schedule',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          return c.json(
            await container.staffing.schedule(
              actor.orgId,
              branchId,
              c.req.query('from'),
              c.req.query('to'),
            ),
            200,
          );
        },
      )
      .put(
        '/a/branches/:id/schedule',
        requirePermission(container, 'floor.edit'),
        json(putScheduleSchema),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const body = c.req.valid('json');
          return c.json(
            await container.staffing.putSchedule({
              orgId: actor.orgId,
              branchId,
              staffId: actor.staffId,
              dto: body,
            }),
            200,
          );
        },
      )
      .get(
        '/a/branches/:id/timeclock',
        requirePermission(container, 'reports.view.branch'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          return c.json(
            await container.staffing.timeclock(actor.orgId, branchId, c.req.query('date')),
            200,
          );
        },
      )
      .get(
        '/a/branches/:id/payroll/preview',
        requirePermission(container, 'payroll.run'),
        async (c) => {
          const actor = staffActor();
          const branchId = uuidParam(c, 'id');
          if (!actor.branchIds.includes(branchId))
            throw forbidden('Branch is outside your token scope');
          const from = c.req.query('from');
          const to = c.req.query('to');
          if (!from || !to) throw badRequest('from and to are required');
          return c.json(
            await container.staffing.payrollPreview(actor.orgId, branchId, from, to),
            200,
          );
        },
      )
      .post('/webhooks/payments/stripe', async (c) => {
        // Signature covers the exact bytes the provider sent (ADR-007). Read the
        // body as an ArrayBuffer; text() would decode+re-encode and could change
        // the HMAC input. nginx streams the body unchanged (proxy_pass only).
        const raw = Buffer.from(await c.req.arrayBuffer());
        return c.json(
          await container.payments.handleStripe(raw, c.req.header('stripe-signature')),
          200,
        );
      })
      .post('/webhooks/payments/razorpay', async (c) => {
        const raw = Buffer.from(await c.req.arrayBuffer());
        return c.json(
          await container.payments.handleRazorpay(raw, c.req.header('x-razorpay-signature')),
          200,
        );
      })
      .use('/i/*', serviceAuth(container), idempotency(container))
      .get('/i/cart', async (c) => {
        return c.json(await container.internalCart.getCart(uuidQuery(c, 'guest_session_id')), 200);
      })
      .get('/i/cart/session', async (c) => {
        return c.json(
          await container.internalCart.resolveSession(uuidQuery(c, 'guest_session_id')),
          200,
        );
      })
      .post('/i/cart/items', json(cartAddSchema), async (c) => {
        const body = c.req.valid('json');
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
      .patch('/i/cart/items/:lineId', json(cartPatchSchema), async (c) => {
        const body = c.req.valid('json');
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
      .post('/i/cart/filters', json(cartFiltersSchema), async (c) => {
        const body = c.req.valid('json');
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
        return c.json(
          await container.internalCart.search(uuidQuery(c, 'guest_session_id'), q),
          200,
        );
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
      .post('/i/human-help', json(humanHelpSchema), async (c) => {
        const body = c.req.valid('json');
        return c.json(
          await container.internalCart.humanHelp({
            guest_session_id: body.guest_session_id,
            reason: body.reason,
          }),
          201,
        );
      })
      .post('/i/cart/checkout', json(cartCheckoutSchema), async (c) => {
        const body = c.req.valid('json');
        return c.json(
          await container.internalCart.checkout({
            guest_session_id: body.guest_session_id,
            cart_version: body.cart_version,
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
      .notFound((c) => notFoundHandler(c, container))
  );
}

export type AppType = ReturnType<typeof createHonoApp>;
