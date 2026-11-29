import type { Redis } from 'ioredis';
import { sql } from '@rms/db/drizzle';
import { z } from 'zod';
import type { CartService } from '../cart/cart.service.js';
import type { CartCheckoutResult, CartScope } from '../cart/cart.service.js';
import type { OrderingService } from '../ordering/ordering.service.js';
import type { MenuService } from '../menu/menu.service.js';
import type { TenantService } from '../platform/tenant.service.js';
import { notFound } from '../platform/problems.js';
import type {
  CartAddItemDto,
  CartCheckoutDto,
  CartFiltersDto,
  CartPatchItemDto,
} from './dto/internal.dto.js';

const sessionLookupSchema = z.object({
  session_id: z.string().uuid(),
  org_id: z.string().uuid(),
  branch_id: z.string().uuid(),
  branch_code: z.string(),
  table_id: z.string().uuid().nullable(),
  table_label: z.string().nullable(),
  locale: z.string(),
  currency: z.string(),
  tax_rate: z.coerce.string(),
  service_charge_rate: z.coerce.string(),
});

const filtersSchema = z.object({
  allergens: z.array(z.string()).optional(),
});

export interface InternalSession {
  sessionId: string;
  orgId: string;
  branchId: string;
  tableId: string | null;
  tableLabel: string | null;
  currency: string;
  taxRate: string;
  serviceChargeRate: string;
}

/**
 * Internal surface (/i) for voice-gateway and workers (ADR-005).
 *
 * Since ADR-013 the cart is **the same durable draft** the guest taps write to:
 * every `/i/cart*` mutation delegates to `CartService`, so a voice tool and a
 * visual tap converge on one Postgres row and one `cart.updated` event. The key
 * `rms:cart:{sessionId}` is only deleted on checkout to drain pre-cutover state;
 * it is never read as an authority.
 */
export class InternalCartService {
  constructor(
    private readonly redis: Redis,
    private readonly cart: CartService,
    private readonly menu: MenuService,
    private readonly ordering: OrderingService,
    private readonly tenant: TenantService,
  ) {}

  async resolveSession(sessionId: string): Promise<InternalSession> {
    const result = await this.tenant.drizzle.execute<{ lookup: unknown }>(
      sql`SELECT rms_guest_session_lookup_by_id(${sessionId}::uuid) AS lookup`,
    );
    const raw = result.rows[0]?.lookup;
    if (raw === null || raw === undefined) throw notFound('Guest session not found');
    const parsed = sessionLookupSchema.parse(raw);
    return {
      sessionId: parsed.session_id,
      orgId: parsed.org_id,
      branchId: parsed.branch_id,
      tableId: parsed.table_id,
      tableLabel: parsed.table_label,
      currency: parsed.currency,
      taxRate: parsed.tax_rate,
      serviceChargeRate: parsed.service_charge_rate,
    };
  }

  async getCart(sessionId: string): Promise<unknown> {
    return this.cart.getCart(await this.scopeFor(sessionId));
  }

  async addItem(dto: CartAddItemDto): Promise<unknown> {
    const scope = await this.scopeFor(dto.guest_session_id);
    return this.cart.addItem(scope, {
      menu_item_id: dto.menu_item_id,
      qty: dto.qty,
      modifier_ids: dto.modifier_ids,
      notes: dto.notes,
    });
  }

  async patchItem(lineId: string, dto: CartPatchItemDto): Promise<unknown> {
    const scope = await this.scopeFor(dto.guest_session_id);
    return this.cart.patchItem(scope, lineId, { qty: dto.qty, notes: dto.notes });
  }

  async removeItem(lineId: string, sessionId: string): Promise<unknown> {
    return this.cart.removeItem(await this.scopeFor(sessionId), lineId);
  }

  /**
   * The gateway sends `{ allergens }` (UI-13). Anything else in the legacy
   * free-form `filters` object is ignored: the schema has one filter dimension.
   */
  async setFilters(
    dto: CartFiltersDto,
  ): Promise<{ guest_session_id: string; filters: { allergens: string[] } }> {
    const scope = await this.scopeFor(dto.guest_session_id);
    const parsed = filtersSchema.safeParse(dto.filters);
    const allergens = parsed.success ? (parsed.data.allergens ?? []) : [];
    const cart = await this.cart.setFilters(scope, { allergens });
    return { guest_session_id: scope.guestSessionId, filters: cart.filters };
  }

  async search(sessionId: string, query: string): Promise<unknown> {
    const session = await this.resolveSession(sessionId);
    return this.menu.search(session.orgId, session.branchId, query);
  }

  async suggestions(sessionId: string): Promise<unknown> {
    const session = await this.resolveSession(sessionId);
    return this.menu.getSuggestions(session.orgId, session.branchId);
  }

  async itemDetail(sessionId: string, itemId: string): Promise<unknown> {
    const session = await this.resolveSession(sessionId);
    return this.menu.getItem(itemId, session.orgId, session.branchId);
  }

  async humanHelp(dto: {
    guest_session_id: string;
    reason?: string;
  }): Promise<Record<string, unknown>> {
    const session = await this.resolveSession(dto.guest_session_id);
    if (!session.tableId) throw notFound('Guest session has no table');
    return this.ordering.requestHumanHelp({
      orgId: session.orgId,
      branchId: session.branchId,
      tableId: session.tableId,
      guestSessionId: session.sessionId,
      reason: dto.reason ?? null,
    });
  }

  /**
   * ADR-013 §5: voice checkout goes through `CartService.checkout` exactly like
   * the guest tap. The draft version is the guard, the items come from Postgres,
   * and the draft is marked `converted` in the same transaction as the order.
   * Previously this called `ordering.createGuestOrder` directly, which skipped
   * both the version check and the conversion.
   */
  async checkout(dto: CartCheckoutDto): Promise<CartCheckoutResult> {
    const scope = await this.scopeFor(dto.guest_session_id);
    const result = await this.cart.checkout(scope, {
      cart_version: dto.cart_version,
      channel: 'voice',
    });

    // Drain any pre-ADR-013 Redis draft for this session; Postgres is the truth.
    await this.redis.del(this.cartKey(scope.guestSessionId));
    return result;
  }

  private async scopeFor(sessionId: string): Promise<CartScope> {
    const session = await this.resolveSession(sessionId);
    return {
      orgId: session.orgId,
      branchId: session.branchId,
      guestSessionId: session.sessionId,
      tableId: session.tableId,
    };
  }

  private cartKey(sessionId: string): string {
    return `rms:cart:${sessionId}`;
  }
}
