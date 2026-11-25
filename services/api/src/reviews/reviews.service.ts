import { Injectable } from '@nestjs/common';
import { and, desc, eq, guests, orders, reviews } from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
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

interface ReviewSelectRow {
  id: string;
  branchId: string;
  orderId: string | null;
  orderNo: string | null;
  guestId: string | null;
  guestName: string | null;
  rating: number;
  comment: string | null;
  channel: string;
  status: string;
  recoveryNote: string | null;
  createdAt: Date;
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [order] = await tx
          .select({
            id: orders.id,
            branchId: orders.branchId,
            guestId: orders.guestId,
            status: orders.status,
          })
          .from(orders)
          .where(and(eq(orders.id, input.orderId), eq(orders.guestSessionId, input.guestSessionId)))
          .limit(1);
        if (!order) throw notFound('Order not found');
        if (order.status !== 'closed' && order.status !== 'served') {
          throw conflict('order-open', 'Order is not finished', 'Reviews open after payment.');
        }
        const [existing] = await tx
          .select({ id: reviews.id })
          .from(reviews)
          .where(eq(reviews.orderId, order.id))
          .limit(1);
        if (existing) {
          throw conflict('review-exists', 'Already reviewed', 'Thanks - this order has a review.');
        }

        const [created] = await tx
          .insert(reviews)
          .values({
            branchId: order.branchId,
            orderId: order.id,
            guestId: order.guestId,
            rating: input.rating,
            comment: input.comment ?? null,
            channel: 'in_app',
            status: 'new',
          })
          .returning({ id: reviews.id });

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: order.branchId,
          actorRole: 'guest',
          action: 'review.created',
          entity: 'reviews',
          entityId: created?.id ?? order.id,
          after: { rating: input.rating },
        });

        const row = await this.selectOne(tx, created?.id ?? order.id);
        return this.toRow(row);
      },
    );
  }

  async list(orgId: string, branchId: string, status?: string): Promise<{ reviews: ReviewRow[] }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const filter = STATUSES.includes(status as Status)
        ? eq(reviews.status, status as Status)
        : undefined;
      const rows = await tx
        .select(this.rowShape)
        .from(reviews)
        .leftJoin(orders, eq(reviews.orderId, orders.id))
        .leftJoin(guests, eq(reviews.guestId, guests.id))
        .where(
          filter ? and(eq(reviews.branchId, branchId), filter) : eq(reviews.branchId, branchId),
        )
        .orderBy(desc(reviews.createdAt))
        .limit(100);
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
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [current] = await tx
          .select({ id: reviews.id, status: reviews.status })
          .from(reviews)
          .where(and(eq(reviews.id, input.reviewId), eq(reviews.branchId, input.branchId)))
          .limit(1);
        if (!current) throw notFound('Review not found');

        const [updated] = await tx
          .update(reviews)
          .set({
            ...(input.status ? { status: input.status } : {}),
            ...(input.recovery_note !== undefined ? { recoveryNote: input.recovery_note } : {}),
            updatedAt: new Date(),
          })
          .where(eq(reviews.id, current.id))
          .returning({
            id: reviews.id,
            status: reviews.status,
            recoveryNote: reviews.recoveryNote,
          });

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: 'manager',
          action: 'review.updated',
          entity: 'reviews',
          entityId: current.id,
          before: { status: current.status },
          after: {
            status: updated?.status ?? current.status,
            recovery_note: updated?.recoveryNote ?? null,
          },
        });

        const row = await this.selectOne(tx, current.id);
        return this.toRow(row);
      },
    );
  }

  private readonly rowShape = {
    id: reviews.id,
    branchId: reviews.branchId,
    orderId: reviews.orderId,
    orderNo: orders.orderNo,
    guestId: reviews.guestId,
    guestName: guests.fullName,
    rating: reviews.rating,
    comment: reviews.comment,
    channel: reviews.channel,
    status: reviews.status,
    recoveryNote: reviews.recoveryNote,
    createdAt: reviews.createdAt,
  };

  private async selectOne(tx: Transaction, id: string): Promise<ReviewSelectRow> {
    const [row] = await tx
      .select(this.rowShape)
      .from(reviews)
      .leftJoin(orders, eq(reviews.orderId, orders.id))
      .leftJoin(guests, eq(reviews.guestId, guests.id))
      .where(eq(reviews.id, id))
      .limit(1);
    if (!row) throw notFound('Review not found');
    return row;
  }

  private toRow(row: ReviewSelectRow): ReviewRow {
    return {
      id: row.id,
      branch_id: row.branchId,
      order_id: row.orderId,
      order_no: row.orderNo,
      guest_id: row.guestId,
      guest_name: row.guestName,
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
