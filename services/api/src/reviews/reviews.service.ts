import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { conflict, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';

const CHANNELS = ['in_app', 'google', 'yelp', 'tripadvisor'] as const;
const STATUSES = ['new', 'replied', 'recovered', 'closed'] as const;
type Channel = (typeof CHANNELS)[number];
type Status = (typeof STATUSES)[number];

interface ReviewRow {
  id: string;
  branch_id: string;
  order_id: string | null;
  order_no: string | null;
  guest_id: string | null;
  guest_name: string | null;
  rating: number;
  comment: string | null;
  channel: Channel;
  status: Status;
  recovery_note: string | null;
  created_at: string;
}

/** CUS-05/MGT-13: one review per order, unified inbox with a private recovery note. */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  async createGuest(input: {
    orgId: string;
    branchId: string;
    guestSessionId: string;
    orderId: string;
    rating: number;
    comment?: string;
  }): Promise<ReviewRow> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const order = await tx.order.findFirst({
          where: { id: input.orderId, guestSessionId: input.guestSessionId },
          select: { id: true, branchId: true, guestId: true, status: true },
        });
        if (!order) throw notFound('Order not found');
        if (order.status !== 'closed' && order.status !== 'served') {
          throw conflict('order-open', 'Order is not finished', 'Reviews open after payment.');
        }
        const existing = await tx.review.findFirst({ where: { orderId: order.id } });
        if (existing) {
          throw conflict('review-exists', 'Already reviewed', 'Thanks - this order has a review.');
        }

        const created = await tx.review.create({
          data: {
            branchId: order.branchId,
            orderId: order.id,
            guestId: order.guestId,
            rating: input.rating,
            comment: input.comment ?? null,
            channel: 'in_app',
            status: 'new',
          },
          include: {
            order: { select: { orderNo: true } },
            guest: { select: { fullName: true } },
          },
        });
        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: order.branchId,
          actorRole: 'guest',
          action: 'review.created',
          entity: 'reviews',
          entityId: created.id,
          after: { rating: created.rating },
        });
        return this.toRow(created);
      },
    );
  }

  async list(orgId: string, branchId: string, status?: string): Promise<{ reviews: ReviewRow[] }> {
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx.review.findMany({
        where: {
          branchId,
          ...(status && (STATUSES as readonly string[]).includes(status) ? { status } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          order: { select: { orderNo: true } },
          guest: { select: { fullName: true } },
        },
      });
      return { reviews: rows.map((row) => this.toRow(row)) };
    });
  }

  async update(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    reviewId: string;
    status?: string;
    recovery_note?: string | null;
  }): Promise<ReviewRow> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const current = await tx.review.findFirst({
          where: { id: input.reviewId, branchId: input.branchId },
        });
        if (!current) throw notFound('Review not found');
        const updated = await tx.review.update({
          where: { id: current.id },
          data: {
            ...(input.status ? { status: input.status } : {}),
            ...(input.recovery_note !== undefined ? { recoveryNote: input.recovery_note } : {}),
          },
          include: {
            order: { select: { orderNo: true } },
            guest: { select: { fullName: true } },
          },
        });
        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: 'manager',
          action: 'review.updated',
          entity: 'reviews',
          entityId: updated.id,
          before: { status: current.status },
          after: { status: updated.status, recovery_note: updated.recoveryNote },
        });
        return this.toRow(updated);
      },
    );
  }

  private toRow(row: {
    id: string;
    branchId: string;
    orderId: string | null;
    guestId: string | null;
    rating: number;
    comment: string | null;
    channel: string;
    status: string;
    recoveryNote: string | null;
    createdAt: Date;
    order: { orderNo: string } | null;
    guest: { fullName: string | null } | null;
  }): ReviewRow {
    return {
      id: row.id,
      branch_id: row.branchId,
      order_id: row.orderId,
      order_no: row.order?.orderNo ?? null,
      guest_id: row.guestId,
      guest_name: row.guest?.fullName ?? null,
      rating: row.rating,
      comment: row.comment,
      channel: (CHANNELS as readonly string[]).includes(row.channel)
        ? (row.channel as Channel)
        : 'in_app',
      status: (STATUSES as readonly string[]).includes(row.status) ? (row.status as Status) : 'new',
      recovery_note: row.recoveryNote,
      created_at: row.createdAt.toISOString(),
    };
  }
}

export type { ReviewRow };
