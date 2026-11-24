import { Injectable } from '@nestjs/common';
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
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.guest.findMany({
        where: {
          orgId,
          deletedAt: null,
          ...(segment && (SEGMENTS as readonly string[]).includes(segment) ? { segment } : {}),
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        orderBy: { id: 'asc' },
        take: limit + 1,
        include: { loyaltyAccounts: { where: { orgId }, take: 1 } },
      });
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
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const guest = await tx.guest.findFirst({
        where: { id: guestId, orgId, deletedAt: null },
        include: { loyaltyAccounts: { where: { orgId }, take: 1 } },
      });
      if (!guest) throw notFound('Guest not found');
      const [orders, transactions] = await Promise.all([
        tx.order.findMany({
          where: { guestId },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: { id: true, orderNo: true, status: true, total: true, placedAt: true },
        }),
        tx.loyaltyTransaction.findMany({
          where: { orgId, accountId: guestId },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
      ]);
      return {
        guest: this.toProfile(guest),
        orders: orders.map((order) => ({
          id: order.id,
          order_no: order.orderNo,
          status: order.status,
          total: order.total.toFixed(2),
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
    return this.tenant.transactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const guest = await tx.guest.findFirst({
        where: { id: input.guestId, orgId: input.orgId, deletedAt: null },
        include: { loyaltyAccounts: { where: { orgId: input.orgId }, take: 1 } },
      });
      if (!guest) throw notFound('Guest not found');
      const updated = await tx.guest.update({
        where: { id: guest.id },
        data: {
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.segment ? { segment: input.segment } : {}),
          ...(input.consent_contact !== undefined ? { consentContact: input.consent_contact } : {}),
        },
        include: { loyaltyAccounts: { where: { orgId: input.orgId }, take: 1 } },
      });
      await this.audit.record(tx, {
        orgId: input.orgId,
        actorId: input.staffId,
        actorRole: 'manager',
        action: 'guest.updated',
        entity: 'guests',
        entityId: guest.id,
        before: { segment: guest.segment, notes: guest.notes },
        after: { segment: updated.segment, notes: updated.notes },
      });
      return this.toProfile(updated);
    });
  }

  async adjustPoints(input: {
    orgId: string;
    staffId: string;
    guestId: string;
    delta: number;
    reason: string;
  }): Promise<{ points: number; tier: 'bronze' | 'silver' | 'gold' }> {
    return this.tenant.transactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const guest = await tx.guest.findFirst({
        where: { id: input.guestId, orgId: input.orgId, deletedAt: null },
        select: { id: true },
      });
      if (!guest) throw notFound('Guest not found');

      const current = await tx.loyaltyAccount.findUnique({
        where: { orgId_guestId: { orgId: input.orgId, guestId: input.guestId } },
      });
      const points = Math.max(0, (current?.points ?? 0) + input.delta);
      const tier = tierFor(points);
      await tx.loyaltyAccount.upsert({
        where: { orgId_guestId: { orgId: input.orgId, guestId: input.guestId } },
        create: { orgId: input.orgId, guestId: input.guestId, points, tier },
        update: { points, tier },
      });
      await tx.loyaltyTransaction.create({
        data: {
          orgId: input.orgId,
          accountId: input.guestId,
          delta: input.delta,
          reason: input.reason,
        },
      });
      await this.audit.record(tx, {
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
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const guest = await tx.guest.findFirst({
          where: { id: input.guestId, orgId: input.orgId, deletedAt: null },
          include: { loyaltyAccounts: { where: { orgId: input.orgId }, take: 1 } },
        });
        if (!guest) throw notFound('Guest not found');

        const orders = await tx.order.findMany({
          where: { guestId: guest.id, branchId: { in: input.branchIds } },
          orderBy: { createdAt: 'asc' },
          include: { items: { orderBy: { lineNo: 'asc' } } },
        });
        const sessionIds = [
          ...new Set(
            orders
              .map((order) => order.guestSessionId)
              .filter((id): id is string => typeof id === 'string'),
          ),
        ];

        const [reservations, transactions, account, voiceSessions] = await Promise.all([
          tx.reservation.findMany({
            where: { guestId: guest.id, branchId: { in: input.branchIds } },
            orderBy: { slot: 'asc' },
          }),
          tx.loyaltyTransaction.findMany({
            where: { orgId: input.orgId, accountId: guest.id },
            orderBy: { createdAt: 'asc' },
          }),
          tx.loyaltyAccount.findUnique({
            where: { orgId_guestId: { orgId: input.orgId, guestId: guest.id } },
          }),
          tx.voiceSession.findMany({
            where: {
              branchId: { in: input.branchIds },
              guestSessionId: { in: sessionIds },
            },
            orderBy: { startedAt: 'asc' },
            include: { turns: { orderBy: { turnIdx: 'asc' } } },
          }),
        ]);

        await this.audit.record(tx, {
          orgId: input.orgId,
          actorId: input.staffId,
          actorRole: input.actorRole ?? 'manager',
          action: 'guest.exported',
          entity: 'guests',
          entityId: guest.id,
          after: {
            orders: orders.length,
            reservations: reservations.length,
            voice_sessions: voiceSessions.length,
            loyalty_transactions: transactions.length,
          },
        });

        return {
          format: 'rms.guest.export.v1',
          generated_at: new Date().toISOString(),
          guest: this.toProfile(guest),
          orders: orders.map((order) => ({
            id: order.id,
            order_no: order.orderNo,
            branch_id: order.branchId,
            channel: order.channel as 'qr' | 'waiter' | 'voice',
            status: order.status,
            currency: order.currency as GuestDataExport['orders'][number]['currency'],
            subtotal: order.subtotal.toFixed(2),
            tax: order.taxAmount.toFixed(2),
            service_charge: order.serviceCharge.toFixed(2),
            discount: order.discountAmount.toFixed(2),
            total: order.total.toFixed(2),
            allergy_flags: order.allergyFlags,
            placed_at: order.placedAt?.toISOString() ?? null,
            closed_at: order.closedAt?.toISOString() ?? null,
            items: order.items.map((item) => ({
              line_id: item.id,
              menu_item_id: item.menuItemId,
              name: item.nameSnapshot,
              qty: item.qty,
              unit_price: item.unitPriceSnapshot.toFixed(2),
              status: item.status,
              station: item.station,
              notes: item.notes,
            })),
          })),
          reservations: reservations.map((reservation) => ({
            id: reservation.id,
            branch_id: reservation.branchId,
            slot: reservation.slot.toISOString(),
            party_size: reservation.partySize,
            status: reservation.status,
            source: reservation.source,
          })),
          loyalty: {
            account: account
              ? { points: account.points, tier: account.tier as 'bronze' | 'silver' | 'gold' }
              : null,
            transactions: transactions.map((row) => ({
              id: row.id.toString(),
              delta: row.delta,
              reason: row.reason,
              created_at: row.createdAt.toISOString(),
            })),
          },
          voice_sessions: voiceSessions.map((session) => ({
            session_id: session.id,
            branch_id: session.branchId,
            locale: session.locale as 'en' | 'bn',
            started_at: session.startedAt.toISOString(),
            ended_at: session.endedAt?.toISOString() ?? null,
            outcome: session.outcome,
            turns: session.turns.map((turn) => ({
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
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const guest = await tx.guest.findFirst({
          where: { id: input.guestId, orgId: input.orgId, deletedAt: null },
          select: {
            id: true,
            email: true,
            phone: true,
            fullName: true,
            notes: true,
          },
        });
        if (!guest) throw notFound('Guest not found');

        const orders = await tx.order.findMany({
          where: { guestId: guest.id, branchId: { in: input.branchIds } },
          select: { id: true, guestSessionId: true },
        });
        const orderIds = orders.map((order) => order.id);
        const sessionIds = [
          ...new Set(
            orders
              .map((order) => order.guestSessionId)
              .filter((id): id is string => typeof id === 'string'),
          ),
        ];

        const purgedTurns = await tx.voiceTurn.deleteMany({
          where: {
            session: {
              guestSessionId: { in: sessionIds },
              branchId: { in: input.branchIds },
            },
          },
        });
        await tx.voiceSession.updateMany({
          where: { guestSessionId: { in: sessionIds }, branchId: { in: input.branchIds } },
          data: { guestSessionId: null },
        });

        // Order rows survive for accounting; strip the free-text and health data.
        await tx.orderItem.updateMany({
          where: { orderId: { in: orderIds } },
          data: { notes: null, allergyCallout: null, allergenSnapshot: [] },
        });
        const anonymizedOrders = await tx.order.updateMany({
          where: { id: { in: orderIds } },
          data: { allergyFlags: [] },
        });
        await tx.review.updateMany({
          where: { guestId: guest.id, branchId: { in: input.branchIds } },
          data: { comment: null },
        });
        await tx.loyaltyAccount.updateMany({
          where: { orgId: input.orgId, guestId: guest.id },
          data: { points: 0, tier: 'bronze' },
        });

        const deletedAt = new Date();
        await tx.guest.update({
          where: { id: guest.id },
          data: {
            email: null,
            phone: null,
            fullName: null,
            notes: null,
            consentContact: false,
            segment: 'new',
            deletedAt,
          },
        });

        await this.audit.record(tx, {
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
            anonymized_orders: anonymizedOrders.count,
            purged_transcripts: purgedTurns.count,
          },
        });

        return {
          guest_id: guest.id,
          deleted_at: deletedAt.toISOString(),
          anonymized_orders: anonymizedOrders.count,
          purged_transcripts: purgedTurns.count,
        };
      },
    );
  }

  private toProfile(row: {
    id: string;
    orgId: string;
    email: string | null;
    phone: string | null;
    fullName: string | null;
    segment: string;
    totalVisits: number;
    totalSpend: { toFixed: (places: number) => string };
    lastVisitAt: Date | null;
    notes: string | null;
    consentContact: boolean;
    createdAt: Date;
    loyaltyAccounts: Array<{ points: number; tier: string }>;
  }): GuestProfile {
    const loyalty = row.loyaltyAccounts[0];
    return {
      id: row.id,
      org_id: row.orgId,
      email: row.email,
      phone: row.phone,
      full_name: row.fullName,
      segment: segmentOf(row.segment),
      total_visits: row.totalVisits,
      total_spend: row.totalSpend.toFixed(2),
      last_visit_at: row.lastVisitAt?.toISOString() ?? null,
      notes: row.notes,
      consent_contact: row.consentContact,
      created_at: row.createdAt.toISOString(),
      loyalty: loyalty
        ? {
            points: loyalty.points,
            tier: (['bronze', 'silver', 'gold'] as const).includes(
              loyalty.tier as 'bronze' | 'silver' | 'gold',
            )
              ? (loyalty.tier as 'bronze' | 'silver' | 'gold')
              : 'bronze',
          }
        : null,
    };
  }
}
