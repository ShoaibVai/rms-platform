import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  loyaltyAccounts,
  loyaltyTransactions,
  money,
  orderItems,
  orders,
  reservations,
  reviews,
  voiceSessions,
  voiceTurns,
  guests,
} from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import type { GuestDataExport, GuestDeleteResponse } from '@rms/shared-types';
import { AuditService } from '../audit/audit.service.js';
import { notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';

const SEGMENTS = ['new', 'regular', 'lapsed', 'vip'] as const;
type Segment = (typeof SEGMENTS)[number];

interface GuestProfile {
  id: string;
  org_id: string;
  email: string | null;
  phone: string | null;
  full_name: string | null;
  segment: Segment;
  total_visits: number;
  total_spend: string;
  last_visit_at: string | null;
  notes: string | null;
  consent_contact: boolean;
  created_at: string;
  loyalty: { points: number; tier: 'bronze' | 'silver' | 'gold' } | null;
}

function tierFor(points: number): 'bronze' | 'silver' | 'gold' {
  if (points >= 500) return 'gold';
  if (points >= 100) return 'silver';
  return 'bronze';
}

function segmentOf(value: string): Segment {
  return (SEGMENTS as readonly string[]).includes(value) ? (value as Segment) : 'new';
}

function tierOf(value: string): 'bronze' | 'silver' | 'gold' {
  return (['bronze', 'silver', 'gold'] as const).includes(value as 'bronze')
    ? (value as 'bronze' | 'silver' | 'gold')
    : 'bronze';
}

interface GuestRow {
  id: string;
  orgId: string;
  email: string | null;
  phone: string | null;
  fullName: string | null;
  segment: string;
  totalVisits: number;
  totalSpend: string;
  lastVisitAt: Date | null;
  notes: string | null;
  consentContact: boolean;
  createdAt: Date;
  loyaltyPoints: number | null;
  loyaltyTier: string | null;
}

/** MGT-11/12: guest profiles, spend history and the loyalty ledger. */
@Injectable()
export class CrmService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  async list(
    orgId: string,
    segment: string | undefined,
    limit: number,
    cursor: string | undefined,
  ): Promise<{ data: GuestProfile[]; next_cursor: string | null }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx
        .select(this.guestShape)
        .from(guests)
        .leftJoin(
          loyaltyAccounts,
          and(eq(loyaltyAccounts.guestId, guests.id), eq(loyaltyAccounts.orgId, orgId)),
        )
        .where(
          and(
            eq(guests.orgId, orgId),
            isNull(guests.deletedAt),
            segment && (SEGMENTS as readonly string[]).includes(segment)
              ? eq(guests.segment, segment)
              : undefined,
            cursor ? gt(guests.id, cursor) : undefined,
          ),
        )
        .orderBy(asc(guests.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        data: page.map((row) => this.toProfile(row)),
        next_cursor: rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
      };
    });
  }

  async detail(
    orgId: string,
    guestId: string,
  ): Promise<{
    guest: GuestProfile;
    orders: Array<{
      id: string;
      order_no: string;
      status: string;
      total: string;
      placed_at: string | null;
    }>;
    transactions: Array<{ id: string; delta: number; reason: string; created_at: string }>;
  }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const guest = await this.selectGuest(tx, orgId, guestId);
      if (!guest) throw notFound('Guest not found');
      const guestOrders = await tx
        .select({
          id: orders.id,
          orderNo: orders.orderNo,
          status: orders.status,
          total: orders.total,
          placedAt: orders.placedAt,
        })
        .from(orders)
        .where(eq(orders.guestId, guestId))
        .orderBy(desc(orders.createdAt))
        .limit(10);
      const transactions = await tx
        .select({
          id: loyaltyTransactions.id,
          delta: loyaltyTransactions.delta,
          reason: loyaltyTransactions.reason,
          createdAt: loyaltyTransactions.createdAt,
        })
        .from(loyaltyTransactions)
        .where(
          and(eq(loyaltyTransactions.orgId, orgId), eq(loyaltyTransactions.accountId, guestId)),
        )
        .orderBy(desc(loyaltyTransactions.createdAt))
        .limit(20);
      return {
        guest: this.toProfile(guest),
        orders: guestOrders.map((order) => ({
          id: order.id,
          order_no: order.orderNo,
          status: order.status,
          total: money(order.total),
          placed_at: order.placedAt?.toISOString() ?? null,
        })),
        transactions: transactions.map((row) => ({
          id: row.id.toString(),
          delta: row.delta,
          reason: row.reason,
          created_at: row.createdAt.toISOString(),
        })),
      };
    });
  }

  async update(input: {
    orgId: string;
    staffId: string;
    guestId: string;
    notes?: string | null;
    segment?: string;
    consent_contact?: boolean;
  }): Promise<GuestProfile> {
    return this.tenant.drizzleTransactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const guest = await this.selectGuest(tx, input.orgId, input.guestId);
      if (!guest) throw notFound('Guest not found');
      const [updated] = await tx
        .update(guests)
        .set({
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.segment ? { segment: input.segment } : {}),
          ...(input.consent_contact !== undefined ? { consentContact: input.consent_contact } : {}),
        })
        .where(eq(guests.id, guest.id))
        .returning();
      if (!updated) throw notFound('Guest not found');
      const account = await this.selectAccount(tx, input.orgId, guest.id);
      const profile = this.toProfile({
        ...updated,
        loyaltyPoints: account?.points ?? null,
        loyaltyTier: account?.tier ?? null,
      });
      await this.audit.recordDrizzle(tx, {
        orgId: input.orgId,
        actorId: input.staffId,
        actorRole: 'manager',
        action: 'guest.updated',
        entity: 'guests',
        entityId: guest.id,
        before: { segment: guest.segment, notes: guest.notes },
        after: { segment: profile.segment, notes: profile.notes },
      });
      return profile;
    });
  }

  async adjustPoints(input: {
    orgId: string;
    staffId: string;
    guestId: string;
    delta: number;
    reason: string;
  }): Promise<{ points: number; tier: 'bronze' | 'silver' | 'gold' }> {
    return this.tenant.drizzleTransactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const [guest] = await tx
        .select({ id: guests.id })
        .from(guests)
        .where(
          and(
            eq(guests.id, input.guestId),
            eq(guests.orgId, input.orgId),
            isNull(guests.deletedAt),
          ),
        )
        .limit(1);
      if (!guest) throw notFound('Guest not found');

      const current = await this.selectAccount(tx, input.orgId, input.guestId);
      const points = Math.max(0, (current?.points ?? 0) + input.delta);
      const tier = tierFor(points);
      await tx
        .insert(loyaltyAccounts)
        .values({ orgId: input.orgId, guestId: input.guestId, points, tier })
        .onConflictDoUpdate({
          target: [loyaltyAccounts.orgId, loyaltyAccounts.guestId],
          set: { points, tier },
        });
      await tx.insert(loyaltyTransactions).values({
        orgId: input.orgId,
        accountId: input.guestId,
        delta: input.delta,
        reason: input.reason,
      });
      await this.audit.recordDrizzle(tx, {
        orgId: input.orgId,
        actorId: input.staffId,
        actorRole: 'manager',
        action: 'loyalty.points_adjusted',
        entity: 'loyalty_accounts',
        entityId: input.guestId,
        after: { points, tier, delta: input.delta, reason: input.reason },
      });
      return { points, tier };
    });
  }

  /**
   * GDPR access request (docs/security §5): one machine-readable dump of every
   * record RMS holds about the guest. Voice transcripts are reachable through
   * the guest's orders' sessions; sessions with no linked order cannot be tied
   * to a known guest and are excluded.
   */
  async exportData(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    actorRole?: string;
    guestId: string;
  }): Promise<GuestDataExport> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const guest = await this.selectGuest(tx, input.orgId, input.guestId);
        if (!guest) throw notFound('Guest not found');

        const guestOrders = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.guestId, guest.id), inArray(orders.branchId, input.branchIds)))
          .orderBy(asc(orders.createdAt));
        const orderIds = guestOrders.map((order) => order.id);
        const lines = orderIds.length
          ? await tx
              .select()
              .from(orderItems)
              .where(inArray(orderItems.orderId, orderIds))
              .orderBy(asc(orderItems.lineNo))
          : [];
        const sessionIds = [
          ...new Set(
            guestOrders
              .map((order) => order.guestSessionId)
              .filter((id): id is string => typeof id === 'string'),
          ),
        ];

        const guestReservations = await tx
          .select()
          .from(reservations)
          .where(
            and(
              eq(reservations.guestId, guest.id),
              inArray(reservations.branchId, input.branchIds),
            ),
          )
          .orderBy(asc(reservations.slot));
        const transactions = await tx
          .select()
          .from(loyaltyTransactions)
          .where(
            and(
              eq(loyaltyTransactions.orgId, input.orgId),
              eq(loyaltyTransactions.accountId, guest.id),
            ),
          )
          .orderBy(asc(loyaltyTransactions.createdAt));
        const account = await this.selectAccount(tx, input.orgId, guest.id);
        const sessions = sessionIds.length
          ? await tx
              .select()
              .from(voiceSessions)
              .where(inArray(voiceSessions.guestSessionId, sessionIds))
              .orderBy(asc(voiceSessions.startedAt))
          : [];
        const sessionIdsFound = sessions.map((session) => session.id);
        const turns = sessionIdsFound.length
          ? await tx
              .select()
              .from(voiceTurns)
              .where(inArray(voiceTurns.sessionId, sessionIdsFound))
              .orderBy(asc(voiceTurns.sessionId), asc(voiceTurns.turnIdx))
          : [];

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          actorId: input.staffId,
          actorRole: input.actorRole ?? 'manager',
          action: 'guest.exported',
          entity: 'guests',
          entityId: guest.id,
          after: {
            orders: guestOrders.length,
            reservations: guestReservations.length,
            voice_sessions: sessions.length,
            loyalty_transactions: transactions.length,
          },
        });

        return {
          format: 'rms.guest.export.v1',
          generated_at: new Date().toISOString(),
          guest: this.toProfile(guest),
          orders: guestOrders.map((order) => ({
            id: order.id,
            order_no: order.orderNo,
            branch_id: order.branchId,
            channel: order.channel as 'qr' | 'waiter' | 'voice',
            status: order.status,
            currency: order.currency as GuestDataExport['orders'][number]['currency'],
            subtotal: money(order.subtotal),
            tax: money(order.taxAmount),
            service_charge: money(order.serviceCharge),
            discount: money(order.discountAmount),
            total: money(order.total),
            allergy_flags: order.allergyFlags,
            placed_at: order.placedAt?.toISOString() ?? null,
            closed_at: order.closedAt?.toISOString() ?? null,
            items: lines
              .filter((item) => item.orderId === order.id)
              .map((item) => ({
                line_id: item.id,
                menu_item_id: item.menuItemId,
                name: item.nameSnapshot,
                qty: item.qty,
                unit_price: money(item.unitPriceSnapshot),
                status: item.status,
                station: item.station,
                notes: item.notes,
              })),
          })),
          reservations: guestReservations.map((reservation) => ({
            id: reservation.id,
            branch_id: reservation.branchId,
            slot: reservation.slot.toISOString(),
            party_size: reservation.partySize,
            status: reservation.status,
            source: reservation.source,
          })),
          loyalty: {
            account: account ? { points: account.points, tier: tierOf(account.tier) } : null,
            transactions: transactions.map((row) => ({
              id: row.id.toString(),
              delta: row.delta,
              reason: row.reason,
              created_at: row.createdAt.toISOString(),
            })),
          },
          voice_sessions: sessions.map((session) => ({
            session_id: session.id,
            branch_id: session.branchId,
            locale: session.locale as 'en' | 'bn',
            started_at: session.startedAt.toISOString(),
            ended_at: session.endedAt?.toISOString() ?? null,
            outcome: session.outcome,
            turns: turns
              .filter((turn) => turn.sessionId === session.id)
              .map((turn) => ({
                turn_idx: turn.turnIdx,
                role: turn.role as 'guest' | 'agent',
                text: turn.text,
                occurred_at: turn.occurredAt.toISOString(),
              })),
          })),
        };
      },
    );
  }

  /**
   * GDPR erasure (docs/security §5): soft-delete the guest, purge PII and
   * transcripts, keep order/payment rows for accounting under a pseudonymous
   * guest id. Ledgers (`loyalty_transactions`, `order_events`) are append-only,
   * so the loyalty balance is zeroed instead of deleting the account.
   */
  async deleteGuest(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    actorRole?: string;
    guestId: string;
  }): Promise<GuestDeleteResponse> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const [guest] = await tx
          .select({
            id: guests.id,
            email: guests.email,
            phone: guests.phone,
            fullName: guests.fullName,
            notes: guests.notes,
          })
          .from(guests)
          .where(
            and(
              eq(guests.id, input.guestId),
              eq(guests.orgId, input.orgId),
              isNull(guests.deletedAt),
            ),
          )
          .limit(1);
        if (!guest) throw notFound('Guest not found');

        const guestOrders = await tx
          .select({ id: orders.id, guestSessionId: orders.guestSessionId })
          .from(orders)
          .where(and(eq(orders.guestId, guest.id), inArray(orders.branchId, input.branchIds)));
        const orderIds = guestOrders.map((order) => order.id);
        const sessionIds = [
          ...new Set(
            guestOrders
              .map((order) => order.guestSessionId)
              .filter((id): id is string => typeof id === 'string'),
          ),
        ];

        const linkedSessions = sessionIds.length
          ? await tx
              .select({ id: voiceSessions.id })
              .from(voiceSessions)
              .where(inArray(voiceSessions.guestSessionId, sessionIds))
          : [];
        const voiceIds = linkedSessions.map((session) => session.id);
        const purgedTurns = voiceIds.length
          ? await tx
              .delete(voiceTurns)
              .where(inArray(voiceTurns.sessionId, voiceIds))
              .returning({ id: voiceTurns.id })
          : [];
        if (voiceIds.length) {
          await tx
            .update(voiceSessions)
            .set({ guestSessionId: null })
            .where(inArray(voiceSessions.id, voiceIds));
        }

        // Order rows survive for accounting; strip the free-text and health data.
        if (orderIds.length) {
          await tx
            .update(orderItems)
            .set({ notes: null, allergyCallout: null, allergenSnapshot: [] })
            .where(inArray(orderItems.orderId, orderIds));
        }
        const anonymizedOrders = orderIds.length
          ? await tx
              .update(orders)
              .set({ allergyFlags: [] })
              .where(inArray(orders.id, orderIds))
              .returning({ id: orders.id })
          : [];
        await tx
          .update(reviews)
          .set({ comment: null })
          .where(and(eq(reviews.guestId, guest.id), inArray(reviews.branchId, input.branchIds)));
        await tx
          .update(loyaltyAccounts)
          .set({ points: 0, tier: 'bronze' })
          .where(
            and(eq(loyaltyAccounts.orgId, input.orgId), eq(loyaltyAccounts.guestId, guest.id)),
          );

        const deletedAt = new Date();
        await tx
          .update(guests)
          .set({
            email: null,
            phone: null,
            fullName: null,
            notes: null,
            consentContact: false,
            segment: 'new',
            deletedAt,
          })
          .where(eq(guests.id, guest.id));

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          actorId: input.staffId,
          actorRole: input.actorRole ?? 'manager',
          action: 'guest.deleted',
          entity: 'guests',
          entityId: guest.id,
          // Never write the erased values into the append-only audit log.
          before: {
            had_email: guest.email !== null,
            had_phone: guest.phone !== null,
            had_name: guest.fullName !== null,
            had_notes: guest.notes !== null,
          },
          after: {
            deleted_at: deletedAt.toISOString(),
            anonymized_orders: anonymizedOrders.length,
            purged_transcripts: purgedTurns.length,
          },
        });

        return {
          guest_id: guest.id,
          deleted_at: deletedAt.toISOString(),
          anonymized_orders: anonymizedOrders.length,
          purged_transcripts: purgedTurns.length,
        };
      },
    );
  }

  private readonly guestShape = {
    id: guests.id,
    orgId: guests.orgId,
    email: guests.email,
    phone: guests.phone,
    fullName: guests.fullName,
    segment: guests.segment,
    totalVisits: guests.totalVisits,
    totalSpend: guests.totalSpend,
    lastVisitAt: guests.lastVisitAt,
    notes: guests.notes,
    consentContact: guests.consentContact,
    createdAt: guests.createdAt,
    loyaltyPoints: loyaltyAccounts.points,
    loyaltyTier: loyaltyAccounts.tier,
  };

  private async selectGuest(
    tx: Transaction,
    orgId: string,
    guestId: string,
  ): Promise<GuestRow | undefined> {
    const [row] = await tx
      .select(this.guestShape)
      .from(guests)
      .leftJoin(
        loyaltyAccounts,
        and(eq(loyaltyAccounts.guestId, guests.id), eq(loyaltyAccounts.orgId, orgId)),
      )
      .where(and(eq(guests.id, guestId), eq(guests.orgId, orgId), isNull(guests.deletedAt)))
      .limit(1);
    return row;
  }

  private async selectAccount(
    tx: Transaction,
    orgId: string,
    guestId: string,
  ): Promise<{ points: number; tier: string } | undefined> {
    const [row] = await tx
      .select({ points: loyaltyAccounts.points, tier: loyaltyAccounts.tier })
      .from(loyaltyAccounts)
      .where(and(eq(loyaltyAccounts.orgId, orgId), eq(loyaltyAccounts.guestId, guestId)))
      .limit(1);
    return row;
  }

  private toProfile(row: GuestRow): GuestProfile {
    return {
      id: row.id,
      org_id: row.orgId,
      email: row.email,
      phone: row.phone,
      full_name: row.fullName,
      segment: segmentOf(row.segment),
      total_visits: row.totalVisits,
      total_spend: money(row.totalSpend),
      last_visit_at: row.lastVisitAt?.toISOString() ?? null,
      notes: row.notes,
      consent_contact: row.consentContact,
      created_at: row.createdAt.toISOString(),
      loyalty:
        row.loyaltyPoints !== null && row.loyaltyTier !== null
          ? { points: row.loyaltyPoints, tier: tierOf(row.loyaltyTier) }
          : null,
    };
  }
}
