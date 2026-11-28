import type { Cart, CartFilters, OrderSummary } from '@rms/shared-types';
import {
  and,
  asc,
  cartDrafts,
  cartItemModifiers,
  cartItems,
  Decimal,
  eq,
  inArray,
  money,
  sql,
} from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import type { OutboxService } from '../events/outbox.service.js';
import type { MenuService } from '../menu/menu.service.js';
import type { OrderingService } from '../ordering/ordering.service.js';
import { computeTotalsFromRows } from '../ordering/ordering.service.js';
import { badRequest, conflict, notFound } from '../platform/problems.js';
import type { TenantService } from '../platform/tenant.service.js';
import type { TenancyService } from '../tenancy/tenancy.service.js';

/** Guest-session scope; every field comes from the verified token (ADR-004). */
export interface CartScope {
  orgId: string;
  branchId: string;
  guestSessionId: string;
  tableId: string | null;
}

export interface CartAddItemInput {
  line_id?: string | undefined;
  menu_item_id: string;
  qty: number;
  modifier_ids?: string[] | undefined;
  notes?: string | null | undefined;
}

export interface CartPatchItemInput {
  qty?: number | undefined;
  notes?: string | null | undefined;
  cart_version?: number | undefined;
}

export interface CartCheckoutResult {
  order: OrderSummary;
  order_events_cursor: number;
}

type CartDraftRow = typeof cartDrafts.$inferSelect;
type CartLineRow = {
  line_id: string;
  menu_item_id: string;
  name: string;
  qty: number;
  unit_price: string;
  notes: string | null;
  modifiers: Array<{ id: string; name: string; price_delta: string }>;
};

/** A cart outlives neither the guest session nor one service period. */
const CART_TTL_SECONDS = 4 * 60 * 60;

/**
 * Durable server-side cart (ADR-013, TEC-08, UI-10/13).
 *
 * Postgres is authoritative: every mutation runs in one Drizzle transaction,
 * bumps `cart_drafts.version` and writes a `cart.updated` outbox row carrying the
 * full snapshot, so a visual tap and a voice tool converge on the same state.
 * Redis is not consulted — the former `rms:cart:{sessionId}` authority is gone.
 *
 * Pricing and availability come from `MenuService.resolveForOrder`; totals from
 * ordering's `computeTotalsFromRows`, so the cart and the order agree to the cent.
 * The guest session always comes from the token claims, never from a body.
 */
export class CartService {
  constructor(
    private readonly tenant: TenantService,
    private readonly menu: MenuService,
    private readonly ordering: OrderingService,
    private readonly tenancy: TenancyService,
    private readonly outbox: OutboxService,
  ) {}

  async getCart(scope: CartScope): Promise<Cart> {
    return this.tenant.drizzleTransactionFor(this.tenantOf(scope), async (tx) => {
      const draft = await this.loadDraft(tx, scope);
      if (!draft) return this.emptyCart(scope);
      return this.snapshot(tx, draft);
    });
  }

  async addItem(scope: CartScope, input: CartAddItemInput): Promise<Cart> {
    return this.tenant.drizzleTransactionFor(this.tenantOf(scope), async (tx) => {
      const draft = await this.ensureDraft(tx, scope);
      const resolved = await this.menu.resolveForOrder(tx, scope.orgId, scope.branchId, [
        {
          menu_item_id: input.menu_item_id,
          qty: input.qty,
          modifier_ids: input.modifier_ids ?? [],
          notes: input.notes ?? null,
          line_id: input.line_id ?? null,
        },
      ]);
      const line = resolved[0];
      if (!line) throw notFound('Menu item not found');

      const existing = await this.findMergeableLine(tx, draft.id, line);
      if (existing) {
        await tx
          .update(cartItems)
          .set({ qty: sql`${cartItems.qty} + ${line.qty}`, updatedAt: new Date() })
          .where(eq(cartItems.id, existing.id));
      } else {
        const lineNo = await this.nextLineNo(tx, draft.id);
        const [inserted] = await tx
          .insert(cartItems)
          .values({
            cartId: draft.id,
            branchId: scope.branchId,
            menuItemId: line.menuItemId,
            lineNo,
            nameSnapshot: line.nameSnapshot,
            unitPriceSnapshot: money(line.unitPrice),
            qty: line.qty,
            notes: line.notes,
            station: line.station,
            status: 'active',
            allergyCallout: this.allergyCallout(draft.allergyFlags),
          })
          .returning({ id: cartItems.id });
        if (!inserted) throw new Error('cart item insert returned no row');
        if (line.modifiers.length > 0) {
          await tx.insert(cartItemModifiers).values(
            line.modifiers.map((modifier) => ({
              cartItemId: inserted.id,
              modifierId: modifier.id,
              nameSnapshot: modifier.name,
              priceDeltaSnapshot: money(modifier.priceDelta),
            })),
          );
        }
      }

      return this.commitSnapshot(tx, draft, scope);
    });
  }

  async patchItem(scope: CartScope, lineId: string, input: CartPatchItemInput): Promise<Cart> {
    return this.tenant.drizzleTransactionFor(this.tenantOf(scope), async (tx) => {
      const draft = await this.loadDraft(tx, scope, { forUpdate: true });
      if (!draft) throw notFound('Cart line not found');
      this.assertVersion(draft, input.cart_version);

      const [line] = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.id, lineId), eq(cartItems.cartId, draft.id)))
        .limit(1);
      if (!line) throw notFound('Cart line not found');
      if (input.qty === undefined && input.notes === undefined) {
        throw badRequest('Provide qty or notes to update the cart line');
      }

      await tx
        .update(cartItems)
        .set({
          ...(input.qty === undefined ? {} : { qty: input.qty }),
          ...(input.notes === undefined ? {} : { notes: input.notes }),
          updatedAt: new Date(),
        })
        .where(eq(cartItems.id, lineId));

      return this.commitSnapshot(tx, draft, scope);
    });
  }

  async removeItem(scope: CartScope, lineId: string): Promise<Cart> {
    return this.tenant.drizzleTransactionFor(this.tenantOf(scope), async (tx) => {
      const draft = await this.loadDraft(tx, scope, { forUpdate: true });
      if (!draft) throw notFound('Cart line not found');

      const removed = await tx
        .delete(cartItems)
        .where(and(eq(cartItems.id, lineId), eq(cartItems.cartId, draft.id)))
        .returning({ id: cartItems.id });
      if (removed.length === 0) throw notFound('Cart line not found');

      return this.commitSnapshot(tx, draft, scope);
    });
  }

  /** UI-13 / `POST /i/cart/filters`: replaces the whole chip set on the draft. */
  async setFilters(scope: CartScope, filters: CartFilters): Promise<Cart> {
    return this.tenant.drizzleTransactionFor(this.tenantOf(scope), async (tx) => {
      const draft = await this.ensureDraft(tx, scope);
      const allergens = [...new Set(filters.allergens)];
      const [updated] = await tx
        .update(cartDrafts)
        .set({
          allergyFlags: allergens,
          updatedAt: new Date(),
          expiresAt: this.expiresAt(),
        })
        .where(eq(cartDrafts.id, draft.id))
        .returning();
      if (!updated) throw notFound('Cart not found');

      // Keep the line snapshots' kitchen callout in step with the chips.
      const lines = await this.loadLines(tx, updated.id);
      if (lines.length > 0) {
        await tx
          .update(cartItems)
          .set({ allergyCallout: this.allergyCallout(updated.allergyFlags) })
          .where(eq(cartItems.cartId, updated.id));
      }
      return this.commitSnapshot(tx, updated, scope);
    });
  }

  /**
   * ADR-013 §5: checkout requires the version the client last applied. A stale
   * submit gets `409 stale-cart` with the current snapshot instead of silently
   * dropping a tapped line; ordering's facade writes the order on this same
   * transaction, so the conversion is atomic.
   */
  async checkout(
    scope: CartScope,
    input: { cart_version: number; channel?: 'qr' | 'voice' },
  ): Promise<CartCheckoutResult> {
    return this.tenant.drizzleTransactionFor(this.tenantOf(scope), async (tx) => {
      const draft = await this.loadDraft(tx, scope, { forUpdate: true });
      if (!draft) throw notFound('Cart is empty');
      if (draft.status !== 'open') {
        throw conflict(
          'cart-not-open',
          'Cart already submitted',
          'This cart was already converted into an order.',
        );
      }
      if (draft.version !== input.cart_version) {
        const current = await this.snapshot(tx, draft);
        throw conflict(
          'stale-cart',
          'Cart changed on another device',
          'The cart was updated before this checkout; retry with the returned snapshot.',
          { current_cart: current, current_version: draft.version },
        );
      }

      const lines = await this.loadLines(tx, draft.id);
      if (lines.length === 0) throw badRequest('Cart is empty');

      const result = await this.ordering.createGuestOrderInTx(tx, {
        orgId: scope.orgId,
        branchId: scope.branchId,
        guestSessionId: scope.guestSessionId,
        tableId: draft.tableId ?? scope.tableId,
        channel: input.channel ?? 'qr',
        dto: {
          items: lines.map((line) => ({
            line_id: line.line_id,
            menu_item_id: line.menu_item_id,
            qty: line.qty,
            modifier_ids: line.modifiers.map((modifier) => modifier.id),
            notes: line.notes,
          })),
          allergy_flags: draft.allergyFlags,
        },
      });

      const version = await this.bumpVersion(tx, draft, 'converted');
      // The order owns the immutable line snapshots now, so the draft is drained:
      // the next tap on this table starts from an empty cart, not the old lines.
      await tx.delete(cartItems).where(eq(cartItems.cartId, draft.id));
      await this.emitUpdated(tx, scope, { ...draft, version }, []);
      return result;
    });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private tenantOf(scope: CartScope): { orgId: string; branchIds: string[] } {
    return { orgId: scope.orgId, branchIds: [scope.branchId] };
  }

  private expiresAt(): Date {
    return new Date(Date.now() + CART_TTL_SECONDS * 1_000);
  }

  private async loadDraft(
    tx: Transaction,
    scope: CartScope,
    options: { forUpdate?: boolean } = {},
  ): Promise<CartDraftRow | null> {
    const base = tx
      .select()
      .from(cartDrafts)
      .where(
        and(
          eq(cartDrafts.guestSessionId, scope.guestSessionId),
          eq(cartDrafts.branchId, scope.branchId),
        ),
      )
      .limit(1);
    const [draft] = options.forUpdate ? await base.for('update') : await base;
    return draft ?? null;
  }

  /**
   * One draft per guest session (`idx_cart_drafts_session`). A converted or
   * abandoned draft is reopened by the next mutation rather than duplicated.
   */
  private async ensureDraft(tx: Transaction, scope: CartScope): Promise<CartDraftRow> {
    const existing = await this.loadDraft(tx, scope);
    if (existing) {
      if (existing.status === 'open') return existing;
      const [reopened] = await tx
        .update(cartDrafts)
        .set({
          status: 'open',
          tableId: existing.tableId ?? scope.tableId,
          updatedAt: new Date(),
          expiresAt: this.expiresAt(),
        })
        .where(eq(cartDrafts.id, existing.id))
        .returning();
      if (!reopened) throw notFound('Cart not found');
      return reopened;
    }

    const branch = await this.tenancy.orderContext(tx, scope.orgId, scope.branchId);
    const [created] = await tx
      .insert(cartDrafts)
      .values({
        branchId: scope.branchId,
        guestSessionId: scope.guestSessionId,
        tableId: scope.tableId,
        status: 'open',
        version: 0,
        allergyFlags: [],
        currency: branch.currency,
        taxRate: money(branch.taxRate),
        serviceChargeRate: money(branch.serviceChargeRate),
        expiresAt: this.expiresAt(),
      })
      .returning();
    if (!created) throw new Error('cart draft insert returned no row');
    return created;
  }

  private async nextLineNo(tx: Transaction, cartId: string): Promise<number> {
    const [last] = await tx
      .select({ lineNo: cartItems.lineNo })
      .from(cartItems)
      .where(eq(cartItems.cartId, cartId))
      .orderBy(sql`${cartItems.lineNo} desc`)
      .limit(1);
    return (last?.lineNo ?? 0) + 1;
  }

  /** Merge identical taps (same item, notes and modifier set) into one line. */
  private async findMergeableLine(
    tx: Transaction,
    cartId: string,
    line: { menuItemId: string; notes: string | null; modifiers: Array<{ id: string }> },
  ): Promise<{ id: string } | null> {
    const rows = await tx
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cartId), eq(cartItems.menuItemId, line.menuItemId)))
      .orderBy(asc(cartItems.lineNo));
    if (rows.length === 0) return null;

    const modifierRows = await tx
      .select()
      .from(cartItemModifiers)
      .where(
        inArray(
          cartItemModifiers.cartItemId,
          rows.map((row) => row.id),
        ),
      );
    const signature = [...line.modifiers.map((modifier) => modifier.id)].sort().join(',');
    for (const row of rows) {
      if (row.notes !== line.notes || row.status !== 'active') continue;
      const ids = modifierRows
        .filter((modifier) => modifier.cartItemId === row.id)
        .map((modifier) => modifier.modifierId)
        .sort()
        .join(',');
      if (ids === signature) return { id: row.id };
    }
    return null;
  }

  private async loadLines(tx: Transaction, cartId: string): Promise<CartLineRow[]> {
    const rows = await tx
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cartId), eq(cartItems.status, 'active')))
      .orderBy(asc(cartItems.lineNo));
    if (rows.length === 0) return [];

    const modifierRows = await tx
      .select()
      .from(cartItemModifiers)
      .where(
        inArray(
          cartItemModifiers.cartItemId,
          rows.map((row) => row.id),
        ),
      );

    return rows.map((row) => ({
      line_id: row.id,
      menu_item_id: row.menuItemId,
      name: row.nameSnapshot,
      qty: row.qty,
      unit_price: money(row.unitPriceSnapshot),
      notes: row.notes,
      modifiers: modifierRows
        .filter((modifier) => modifier.cartItemId === row.id)
        .map((modifier) => ({
          id: modifier.modifierId,
          name: modifier.nameSnapshot,
          price_delta: money(modifier.priceDeltaSnapshot),
        })),
    }));
  }

  private totalsFor(draft: CartDraftRow, lines: CartLineRow[]): Cart['totals'] {
    const totals = computeTotalsFromRows(
      lines.map((line) => ({ unitPriceSnapshot: line.unit_price, qty: line.qty })),
      new Decimal(draft.taxRate),
      new Decimal(draft.serviceChargeRate),
    );
    return {
      subtotal: money(totals.subtotal),
      tax: money(totals.tax),
      service_charge: money(totals.service),
      discount: money(totals.discount),
      total: money(totals.total),
    };
  }

  private async snapshot(tx: Transaction, draft: CartDraftRow): Promise<Cart> {
    const lines = await this.loadLines(tx, draft.id);
    return this.toCart(draft, draft.version, lines);
  }

  private toCart(draft: CartDraftRow, version: number, lines: CartLineRow[]): Cart {
    return {
      guest_session_id: draft.guestSessionId,
      cart_id: draft.id,
      table_id: draft.tableId,
      version,
      status: draft.status as Cart['status'],
      items: lines,
      totals: this.totalsFor(draft, lines),
      filters: { allergens: draft.allergyFlags },
    };
  }

  private emptyCart(scope: CartScope): Cart {
    return {
      guest_session_id: scope.guestSessionId,
      cart_id: null,
      table_id: scope.tableId,
      version: 0,
      status: 'open',
      items: [],
      totals: {
        subtotal: '0.00',
        tax: '0.00',
        service_charge: '0.00',
        discount: '0.00',
        total: '0.00',
      },
      filters: { allergens: [] },
    };
  }

  private assertVersion(draft: CartDraftRow, expected?: number): void {
    if (expected === undefined || expected === draft.version) return;
    throw conflict(
      'stale-cart',
      'Cart changed on another device',
      'Retry with the returned snapshot.',
      { current_version: draft.version, cart_id: draft.id },
    );
  }

  private async bumpVersion(
    tx: Transaction,
    draft: CartDraftRow,
    status?: CartDraftRow['status'],
  ): Promise<number> {
    const [updated] = await tx
      .update(cartDrafts)
      .set({
        version: sql`${cartDrafts.version} + 1`,
        updatedAt: new Date(),
        expiresAt: this.expiresAt(),
        ...(status ? { status } : {}),
      })
      .where(eq(cartDrafts.id, draft.id))
      .returning({ version: cartDrafts.version, status: cartDrafts.status });
    if (!updated) throw notFound('Cart not found');
    draft.status = updated.status;
    return updated.version;
  }

  /** Bump, snapshot and publish `cart.updated` in the caller's transaction. */
  private async commitSnapshot(
    tx: Transaction,
    draft: CartDraftRow,
    scope: CartScope,
  ): Promise<Cart> {
    const version = await this.bumpVersion(tx, draft);
    const lines = await this.loadLines(tx, draft.id);
    const cart = this.toCart(draft, version, lines);
    await this.emitUpdated(tx, scope, draft, lines, cart);
    return cart;
  }

  private async emitUpdated(
    tx: Transaction,
    scope: CartScope,
    draft: CartDraftRow,
    lines: CartLineRow[],
    precomputed?: Cart,
  ): Promise<void> {
    const cart = precomputed ?? this.toCart(draft, draft.version, lines);
    await this.outbox.appendDrizzle(tx, {
      aggregateType: 'cart',
      aggregateId: draft.id,
      eventType: 'cart.updated',
      branchId: scope.branchId,
      payload: {
        cart_id: cart.cart_id,
        guest_session_id: cart.guest_session_id,
        table_id: cart.table_id,
        version: cart.version,
        status: cart.status,
        items: cart.items,
        totals: cart.totals,
        filters: cart.filters,
        allergy_flags: draft.allergyFlags,
        updated_at: new Date().toISOString(),
      },
    });
  }

  private allergyCallout(flags: string[]): string | null {
    if (flags.length === 0) return null;
    return `ALLERGY: ${flags.join(', ').toUpperCase()}`;
  }
}
