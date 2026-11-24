import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';

const SEGMENTS = ['new', 'regular', 'lapsed', 'vip'] as const;
type Segment = (typeof SEGMENTS)[number];

interface GuestProfile {
  id: string;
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
        where: { id: guestId, orgId },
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
        where: { id: input.guestId, orgId: input.orgId },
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
        where: { id: input.guestId, orgId: input.orgId },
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

  private toProfile(row: {
    id: string;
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
