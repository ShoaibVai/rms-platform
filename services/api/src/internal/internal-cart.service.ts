import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { Prisma as PrismaNs } from '@prisma/client';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { PRISMA, REDIS } from '../config/tokens.js';
import { computeTotalsFromRows } from '../ordering/ordering.service.js';
import { MenuService } from '../menu/menu.service.js';
import { OrderingService } from '../ordering/ordering.service.js';
import { money } from '../platform/money.js';
import { TenantService } from '../platform/tenant.service.js';
import { notFound } from '../platform/problems.js';
import type {
  CartAddItemDto,
  CartCheckoutDto,
  CartFiltersDto,
  CartPatchItemDto,
} from './dto/internal.dto.js';

const CART_TTL_SECONDS = 4 * 60 * 60;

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

export interface CartLine {
  line_id: string;
  menu_item_id: string;
  name: string;
  qty: number;
  unit_price: string;
  modifiers: Array<{ id: string; name: string; price_delta: string }>;
  notes: string | null;
}

interface StoredCart {
  items: CartLine[];
  filters: Record<string, unknown>;
}

/**
 * Internal surface (/i) for voice-gateway and workers (ADR-005). The cart is a
 * pre-order draft keyed by guest session in Redis; checkout converts it to a real
 * `orders` row with `channel: voice`. No database access from the gateway.
 */
@Injectable()
export class InternalCartService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly menu: MenuService,
    private readonly ordering: OrderingService,
    private readonly tenant: TenantService,
  ) {}

  async resolveSession(sessionId: string): Promise<InternalSession> {
    const rows = await this.prisma.$queryRaw<Array<{ lookup: unknown }>>`
      SELECT rms_guest_session_lookup_by_id(${sessionId}::uuid) AS lookup
    `;
    const raw = rows[0]?.lookup;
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

  async getCart(sessionId: string): Promise<Record<string, unknown>> {
    const session = await this.resolveSession(sessionId);
    const cart = await this.readCart(sessionId);
    return this.cartResponse(session, cart);
  }

  async addItem(dto: CartAddItemDto): Promise<Record<string, unknown>> {
    const session = await this.resolveSession(dto.guest_session_id);
    const resolved = await this.tenant.transactionFor(
      { orgId: session.orgId, branchIds: [session.branchId] },
      (tx) =>
        this.menu.resolveForOrder(tx, session.orgId, session.branchId, [
          {
            menu_item_id: dto.menu_item_id,
            qty: dto.qty,
            modifier_ids: dto.modifier_ids ?? [],
            notes: dto.notes ?? null,
          },
        ]),
    );
    const line = resolved[0];
    if (!line) throw notFound('Menu item not found');

    const cart = await this.readCart(session.sessionId);
    const signature = JSON.stringify([
      line.menuItemId,
      line.notes,
      line.modifiers.map((m) => m.id).sort(),
    ]);
    const existing = cart.items.find(
      (item) =>
        JSON.stringify([item.menu_item_id, item.notes, item.modifiers.map((m) => m.id).sort()]) ===
        signature,
    );

    if (existing) {
      existing.qty += line.qty;
    } else {
      cart.items.push({
        line_id: randomUUID(),
        menu_item_id: line.menuItemId,
        name: line.nameSnapshot,
        qty: line.qty,
        unit_price: money(line.unitPrice),
        modifiers: line.modifiers.map((modifier) => ({
          id: modifier.id,
          name: modifier.name,
          price_delta: money(modifier.priceDelta),
        })),
        notes: line.notes,
      });
    }

    await this.writeCart(session.sessionId, cart);
    return this.cartResponse(session, cart);
  }

  async patchItem(lineId: string, dto: CartPatchItemDto): Promise<Record<string, unknown>> {
    const session = await this.resolveSession(dto.guest_session_id);
    const cart = await this.readCart(session.sessionId);
    const line = cart.items.find((item) => item.line_id === lineId);
    if (!line) throw notFound('Cart line not found');

    if (dto.qty !== undefined) line.qty = dto.qty;
    if (dto.notes !== undefined) line.notes = dto.notes;

    await this.writeCart(session.sessionId, cart);
    return this.cartResponse(session, cart);
  }

  async removeItem(lineId: string, sessionId: string): Promise<Record<string, unknown>> {
    const session = await this.resolveSession(sessionId);
    const cart = await this.readCart(session.sessionId);
    cart.items = cart.items.filter((item) => item.line_id !== lineId);
    await this.writeCart(session.sessionId, cart);
    return this.cartResponse(session, cart);
  }

  async setFilters(
    dto: CartFiltersDto,
  ): Promise<{ guest_session_id: string; filters: Record<string, unknown> }> {
    const session = await this.resolveSession(dto.guest_session_id);
    const cart = await this.readCart(session.sessionId);
    cart.filters = dto.filters;
    await this.writeCart(session.sessionId, cart);
    return { guest_session_id: session.sessionId, filters: cart.filters };
  }

  async search(sessionId: string, query: string): Promise<Record<string, unknown>> {
    const session = await this.resolveSession(sessionId);
    return this.menu.search(session.orgId, session.branchId, query);
  }

  async suggestions(sessionId: string): Promise<Record<string, unknown>> {
    const session = await this.resolveSession(sessionId);
    return this.menu.getSuggestions(session.orgId, session.branchId);
  }

  async itemDetail(sessionId: string, itemId: string): Promise<Record<string, unknown>> {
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

  async checkout(dto: CartCheckoutDto): Promise<Record<string, unknown>> {
    const session = await this.resolveSession(dto.guest_session_id);
    const order = await this.ordering.createGuestOrder({
      orgId: session.orgId,
      branchId: session.branchId,
      guestSessionId: session.sessionId,
      tableId: session.tableId,
      channel: 'voice',
      dto: {
        items: dto.items,
        allergy_flags: dto.allergy_flags ?? [],
      },
    });

    await this.redis.del(this.cartKey(session.sessionId));
    return order;
  }

  private cartKey(sessionId: string): string {
    return `rms:cart:${sessionId}`;
  }

  private async readCart(sessionId: string): Promise<StoredCart> {
    const raw = await this.redis.get(this.cartKey(sessionId));
    if (!raw) return { items: [], filters: {} };
    try {
      const parsed = JSON.parse(raw) as StoredCart;
      return {
        items: Array.isArray(parsed.items) ? parsed.items : [],
        filters: parsed.filters && typeof parsed.filters === 'object' ? parsed.filters : {},
      };
    } catch {
      return { items: [], filters: {} };
    }
  }

  private async writeCart(sessionId: string, cart: StoredCart): Promise<void> {
    await this.redis.set(this.cartKey(sessionId), JSON.stringify(cart), 'EX', CART_TTL_SECONDS);
  }

  private cartResponse(session: InternalSession, cart: StoredCart): Record<string, unknown> {
    const totals = computeTotalsFromRows(
      cart.items.map((item) => ({
        unitPriceSnapshot: new PrismaNs.Decimal(item.unit_price),
        qty: item.qty,
      })),
      new PrismaNs.Decimal(session.taxRate),
      new PrismaNs.Decimal(session.serviceChargeRate),
    );

    return {
      guest_session_id: session.sessionId,
      items: cart.items,
      totals: {
        subtotal: money(totals.subtotal),
        tax: money(totals.tax),
        service_charge: money(totals.service),
        discount: money(totals.discount),
        total: money(totals.total),
      },
      filters: cart.filters,
    };
  }
}
