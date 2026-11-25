import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import {
  and,
  asc,
  branchPaymentMethods,
  Decimal,
  eq,
  gte,
  money,
  orders,
  payments as paymentsTable,
  restaurantTables,
  sql,
} from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import {
  razorpayWebhookEventSchema,
  stripeWebhookEventSchema,
  type PaymentMethod,
} from '@rms/shared-types';
import { AppConfig } from '../config/app-config.service.js';
import { PRISMA } from '../config/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { OrderingService } from '../ordering/ordering.service.js';
import { AppLogger } from '../platform/logger.service.js';
import { badRequest, conflict, forbidden, notConfigured, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import { createAdapters } from './payment-provider.js';
import type { PaymentAdapters } from './payment-provider.js';
import { claimWebhookEvent, markWebhookEvent, webhookErrorMessage } from './webhook-inbox.js';
import type {
  CashClaimDto,
  PaymentInitDto,
  PaymentMethodInputDto,
  PaymentSplitDto,
  QrClaimDto,
  TipDto,
} from './dto/payment.dto.js';

interface GuestActorInput {
  orgId: string;
  branchId: string;
  guestSessionId: string;
}

type PaymentRow = typeof paymentsTable.$inferSelect;
type PaymentMethodRow = typeof branchPaymentMethods.$inferSelect;

const PROVIDER_FOR_METHOD: Record<'card' | 'upi_qr' | 'wallet', 'stripe' | 'razorpay'> = {
  card: 'stripe',
  upi_qr: 'razorpay',
  wallet: 'razorpay',
};

/**
 * Payments (ADR-007, CUS-04/05). Cardholder data never enters RMS; the ledger only
 * stores provider references, amounts, method and status. Webhooks are the settlement
 * source of truth.
 *
 * The ledger transaction is Drizzle (ADR-011) so `PaymentService` can call the
 * ordering facades (order close + outbox) inside the same commit. Webhook inbox
 * idempotency stays on the Prisma client: it has no tenant scope and is outside
 * the ordering cluster.
 */
@Injectable()
export class PaymentsService {
  private readonly adapters: PaymentAdapters;

  constructor(
    private readonly config: AppConfig,
    private readonly tenant: TenantService,
    private readonly ordering: OrderingService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly logger: AppLogger,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
  ) {
    this.adapters = createAdapters(config);
  }

  async initPayment(
    actor: GuestActorInput,
    orderId: string,
    dto: PaymentInitDto,
  ): Promise<{
    payment_id: string;
    gateway_session_url: string | null;
    qr_payload: string | null;
  }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: actor.orgId, branchIds: [actor.branchId] },
      async (tx) => {
        const order = await this.ordering.getGuestOrderForPayment(
          tx,
          orderId,
          actor.guestSessionId,
        );
        if (!order) throw notFound('Order not found');
        if (order.status === 'closed' || order.status === 'voided') {
          throw conflict('order-closed', 'Order is closed', 'This order can no longer be paid.');
        }

        const providerName = PROVIDER_FOR_METHOD[dto.method];
        const adapter = this.adapters[providerName];
        if (!adapter.isConfigured()) {
          throw notConfigured(`${providerName} is not configured for this deployment`);
        }

        const remaining = await this.remaining(tx, order.id, order.total);
        if (remaining.lte(0)) {
          throw conflict('already-paid', 'Order is already paid', 'Nothing is outstanding.');
        }

        const session = await adapter.createSession({
          orderId: order.id,
          branchId: actor.branchId,
          amount: money(remaining),
          currency: order.currency,
        });

        const tip = dto.tip_amount ? new Decimal(dto.tip_amount) : new Decimal(0);
        const [payment] = await tx
          .insert(paymentsTable)
          .values({
            orderId: order.id,
            branchId: actor.branchId,
            provider: providerName,
            providerRef: session.providerRef,
            method: dto.method,
            amount: money(remaining),
            tipAmount: money(tip),
            status: 'pending',
          })
          .returning();
        if (!payment) throw new Error('payment insert returned no row');

        await this.audit.recordDrizzle(tx, {
          orgId: actor.orgId,
          branchId: actor.branchId,
          actorRole: 'guest',
          action: 'payment.initiated',
          entity: 'payments',
          entityId: payment.id,
          after: { provider: providerName, amount: money(remaining), method: dto.method },
        });

        return {
          payment_id: payment.id,
          gateway_session_url: session.gatewaySessionUrl,
          qr_payload: session.qrPayload,
        };
      },
    );
  }

  /** Offline fallback: parks the bill for staff cash collection and pings the floor. */
  async claimCash(
    actor: GuestActorInput,
    orderId: string,
    dto: CashClaimDto,
  ): Promise<{ payment_id: string; status: 'pending'; request_id: string | null }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: actor.orgId, branchIds: [actor.branchId] },
      async (tx) => {
        const order = await this.ordering.getGuestOrderForPayment(
          tx,
          orderId,
          actor.guestSessionId,
        );
        if (!order) throw notFound('Order not found');
        if (order.status === 'closed' || order.status === 'voided') {
          throw conflict('order-closed', 'Order is closed', 'This order can no longer be paid.');
        }

        const remaining = await this.remaining(tx, order.id, order.total);
        if (remaining.lte(0))
          throw conflict('already-paid', 'Order is already paid', 'Nothing is outstanding.');

        const [payment] = await tx
          .insert(paymentsTable)
          .values({
            orderId: order.id,
            branchId: actor.branchId,
            provider: 'cash',
            providerRef: `cash-${randomUUID()}`,
            method: 'cash',
            amount: money(remaining),
            status: 'pending',
          })
          .returning();
        if (!payment) throw new Error('payment insert returned no row');

        let requestId: string | null = null;
        if (order.tableId) {
          const request = await this.ordering.createHumanHelpInTx(tx, {
            branchId: actor.branchId,
            tableId: order.tableId,
            orderId: order.id,
            reason: dto.note ? `Cash collection: ${dto.note}` : 'Cash collection requested',
          });
          requestId = request.id;
        }

        await this.audit.recordDrizzle(tx, {
          orgId: actor.orgId,
          branchId: actor.branchId,
          actorRole: 'guest',
          action: 'payment.cash_claim',
          entity: 'payments',
          entityId: payment.id,
          after: { amount: money(remaining) },
        });

        return { payment_id: payment.id, status: 'pending', request_id: requestId };
      },
    );
  }

  // -------------------------------------------------------------------------
  // Merchant QR payments (A.2, CUS-04) - the restaurant owns the QR, no gateway
  // -------------------------------------------------------------------------

  /** Active QR methods + the amount still payable for this order. */
  async qrOptions(
    actor: GuestActorInput,
    orderId: string,
  ): Promise<{
    order_id: string;
    amount: string;
    currency: string;
    reference: string;
    methods: Array<{
      id: string;
      label: string;
      account_name: string | null;
      account_number: string | null;
      note: string | null;
      qr_image: string;
    }>;
  }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: actor.orgId, branchIds: [actor.branchId] },
      async (tx) => {
        const order = await this.ordering.getGuestOrderForPayment(
          tx,
          orderId,
          actor.guestSessionId,
        );
        if (!order) throw notFound('Order not found');
        if (order.status === 'voided') {
          throw conflict('order-voided', 'Order is void', 'This order can no longer be paid.');
        }

        const methods = await tx
          .select()
          .from(branchPaymentMethods)
          .where(
            and(
              eq(branchPaymentMethods.branchId, actor.branchId),
              eq(branchPaymentMethods.isActive, true),
            ),
          )
          .orderBy(asc(branchPaymentMethods.sort));
        const amount = await this.qrAvailable(tx, order.id, order.total);

        return {
          order_id: order.id,
          amount: money(amount),
          currency: order.currency,
          reference: order.orderNo,
          methods: methods.map((method) => ({
            id: method.id,
            label: method.label,
            account_name: method.accountName,
            account_number: method.accountNumber,
            note: method.note,
            qr_image: method.qrImage,
          })),
        };
      },
    );
  }

  /** Guest scanned the merchant QR and says they paid; staff still has to confirm. */
  async claimQr(
    actor: GuestActorInput,
    orderId: string,
    dto: QrClaimDto,
  ): Promise<{ payment_id: string; status: 'pending'; amount: string; tip_amount: string }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: actor.orgId, branchIds: [actor.branchId] },
      async (tx) => {
        const order = await this.ordering.getGuestOrderForPayment(
          tx,
          orderId,
          actor.guestSessionId,
        );
        if (!order) throw notFound('Order not found');
        if (order.status === 'closed' || order.status === 'voided') {
          throw conflict('order-closed', 'Order is closed', 'This order can no longer be paid.');
        }

        const [method] = await tx
          .select()
          .from(branchPaymentMethods)
          .where(
            and(
              eq(branchPaymentMethods.id, dto.method_id),
              eq(branchPaymentMethods.branchId, actor.branchId),
              eq(branchPaymentMethods.isActive, true),
            ),
          )
          .limit(1);
        if (!method) throw notFound('Payment method not found');

        const available = await this.qrAvailable(tx, order.id, order.total);
        const amount = dto.amount ? new Decimal(dto.amount) : available;
        if (amount.lte(0)) {
          throw conflict('already-paid', 'Nothing outstanding', 'This bill is already covered.');
        }
        if (amount.gt(available)) {
          throw conflict(
            'amount-exceeds-outstanding',
            'Amount exceeds the bill',
            `Only ${money(available)} is outstanding.`,
          );
        }

        const tip = dto.tip_amount ? new Decimal(dto.tip_amount) : new Decimal(0);
        const [payment] = await tx
          .insert(paymentsTable)
          .values({
            orderId: order.id,
            branchId: actor.branchId,
            provider: 'qr',
            providerRef: `qr-${randomUUID()}`,
            method: 'upi_qr',
            amount: money(amount),
            tipAmount: money(tip),
            status: 'pending',
            customerReference: dto.customer_reference ?? null,
            claimedAt: new Date(),
          })
          .returning();
        if (!payment) throw new Error('payment insert returned no row');

        await this.audit.recordDrizzle(tx, {
          orgId: actor.orgId,
          branchId: actor.branchId,
          actorRole: 'guest',
          action: 'payment.qr_claimed',
          entity: 'payments',
          entityId: payment.id,
          after: {
            amount: money(amount),
            tip_amount: money(tip),
            method: method.label,
            customer_reference: dto.customer_reference ?? null,
          },
        });

        return {
          payment_id: payment.id,
          status: 'pending',
          amount: money(payment.amount),
          tip_amount: money(payment.tipAmount),
        };
      },
    );
  }

  async listPendingQr(input: { orgId: string; branchIds: string[] }): Promise<{
    payments: Array<{
      payment_id: string;
      order_id: string;
      order_no: string;
      table_label: string | null;
      amount: string;
      tip_amount: string;
      customer_reference: string | null;
      claimed_at: Date;
    }>;
  }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const rows = await tx
          .select({
            id: paymentsTable.id,
            orderId: paymentsTable.orderId,
            orderNo: orders.orderNo,
            tableLabel: restaurantTables.label,
            amount: paymentsTable.amount,
            tipAmount: paymentsTable.tipAmount,
            customerReference: paymentsTable.customerReference,
            claimedAt: paymentsTable.claimedAt,
            createdAt: paymentsTable.createdAt,
          })
          .from(paymentsTable)
          .innerJoin(orders, eq(paymentsTable.orderId, orders.id))
          .leftJoin(restaurantTables, eq(orders.tableId, restaurantTables.id))
          .where(
            and(
              eq(paymentsTable.provider, 'qr'),
              eq(paymentsTable.status, 'pending'),
              sql`${paymentsTable.claimedAt} is not null`,
            ),
          )
          .orderBy(asc(paymentsTable.claimedAt));
        return {
          payments: rows.map((row) => ({
            payment_id: row.id,
            order_id: row.orderId,
            order_no: row.orderNo,
            table_label: row.tableLabel,
            amount: money(row.amount),
            tip_amount: money(row.tipAmount),
            customer_reference: row.customerReference,
            claimed_at: row.claimedAt ?? row.createdAt,
          })),
        };
      },
    );
  }

  async decideQr(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKey: string | null;
    paymentId: string;
    decision: 'confirm' | 'reject';
    amount?: string;
    note?: string;
  }): Promise<{ payment_id: string; status: 'captured' | 'failed'; order_closed: boolean }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const [payment] = await tx
          .select()
          .from(paymentsTable)
          .where(
            and(
              eq(paymentsTable.id, input.paymentId),
              eq(paymentsTable.provider, 'qr'),
              eq(paymentsTable.status, 'pending'),
            ),
          )
          .limit(1);
        if (!payment) throw notFound('Payment claim not found');

        if (input.decision === 'reject') {
          await tx
            .update(paymentsTable)
            .set({ status: 'failed' })
            .where(eq(paymentsTable.id, payment.id));
          await this.audit.recordDrizzle(tx, {
            orgId: input.orgId,
            branchId: payment.branchId,
            actorId: input.staffId,
            actorRole: input.roleKey,
            action: 'payment.qr_rejected',
            entity: 'payments',
            entityId: payment.id,
            before: { status: 'pending' },
            after: { status: 'failed', note: input.note ?? null },
          });
          return { payment_id: payment.id, status: 'failed' as const, order_closed: false };
        }

        const amount = input.amount ? new Decimal(input.amount) : new Decimal(payment.amount);
        await this.capture(tx, {
          orgId: input.orgId,
          payment,
          amount,
          actorId: input.staffId,
          actorRole: input.roleKey,
        });
        const orderClosed = await this.closeIfSettled(tx, payment.orderId, input.orgId);
        return { payment_id: payment.id, status: 'captured' as const, order_closed: orderClosed };
      },
    );
  }

  async listPaymentMethods(
    orgId: string,
    branchId: string,
  ): Promise<{
    methods: Array<{
      id: string;
      label: string;
      account_name: string | null;
      account_number: string | null;
      note: string | null;
      qr_image: string;
      is_active: boolean;
      sort: number;
    }>;
  }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const methods = await tx
        .select()
        .from(branchPaymentMethods)
        .where(eq(branchPaymentMethods.branchId, branchId))
        .orderBy(asc(branchPaymentMethods.sort));
      return { methods: methods.map((method) => this.toMethodResponse(method)) };
    });
  }

  async putPaymentMethods(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    methods: PaymentMethodInputDto[];
  }): Promise<{
    methods: Array<{
      id: string;
      label: string;
      account_name: string | null;
      account_number: string | null;
      note: string | null;
      qr_image: string;
      is_active: boolean;
      sort: number;
    }>;
  }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        await tx
          .delete(branchPaymentMethods)
          .where(eq(branchPaymentMethods.branchId, input.branchId));
        for (const [index, method] of input.methods.entries()) {
          await tx.insert(branchPaymentMethods).values({
            branchId: input.branchId,
            label: method.label,
            accountName: method.account_name ?? null,
            accountNumber: method.account_number ?? null,
            note: method.note ?? null,
            qrImage: method.qr_image,
            isActive: method.is_active ?? true,
            sort: method.sort ?? index,
          });
        }

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: 'manager',
          action: 'payment_methods.updated',
          entity: 'branch_payment_methods',
          entityId: input.branchId,
          after: { count: input.methods.length },
        });

        const methods = await tx
          .select()
          .from(branchPaymentMethods)
          .where(eq(branchPaymentMethods.branchId, input.branchId))
          .orderBy(asc(branchPaymentMethods.sort));
        return { methods: methods.map((method) => this.toMethodResponse(method)) };
      },
    );
  }

  private toMethodResponse(method: PaymentMethodRow): {
    id: string;
    label: string;
    account_name: string | null;
    account_number: string | null;
    note: string | null;
    qr_image: string;
    is_active: boolean;
    sort: number;
  } {
    return {
      id: method.id,
      label: method.label,
      account_name: method.accountName,
      account_number: method.accountNumber,
      note: method.note,
      qr_image: method.qrImage,
      is_active: method.isActive,
      sort: method.sort,
    };
  }

  async split(
    actor: GuestActorInput,
    orderId: string,
    dto: PaymentSplitDto,
  ): Promise<{ parts: Array<{ label: string; payment_id: string; amount: string }> }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: actor.orgId, branchIds: [actor.branchId] },
      async (tx) => {
        const order = await this.ordering.getGuestOrderForPayment(
          tx,
          orderId,
          actor.guestSessionId,
        );
        if (!order) throw notFound('Order not found');
        if (order.status === 'closed' || order.status === 'voided') {
          throw conflict('order-closed', 'Order is closed', 'This order can no longer be split.');
        }

        const remaining = await this.remaining(tx, order.id, order.total);
        const total = dto.parts.reduce(
          (sum, part) => sum.add(new Decimal(part.amount)),
          new Decimal(0),
        );
        if (total.gt(remaining)) {
          throw badRequest('Split parts exceed the outstanding amount', {
            outstanding: money(remaining),
            requested: money(total),
          });
        }

        const created: Array<{ label: string; payment_id: string; amount: string }> = [];
        for (const part of dto.parts) {
          const [payment] = await tx
            .insert(paymentsTable)
            .values({
              orderId: order.id,
              branchId: actor.branchId,
              provider: 'cash',
              providerRef: `split-${randomUUID()}`,
              method: 'cash',
              amount: money(part.amount),
              status: 'pending',
            })
            .returning();
          if (!payment) throw new Error('payment insert returned no row');
          created.push({
            label: part.label,
            payment_id: payment.id,
            amount: money(payment.amount),
          });
        }

        await this.audit.recordDrizzle(tx, {
          orgId: actor.orgId,
          branchId: actor.branchId,
          actorRole: 'guest',
          action: 'payment.split_created',
          entity: 'orders',
          entityId: order.id,
          after: { parts: created.length, total: money(total) },
        });

        return { parts: created };
      },
    );
  }

  async addTip(
    actor: GuestActorInput,
    orderId: string,
    dto: TipDto,
  ): Promise<{ payment_id: string; tip_amount: string }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: actor.orgId, branchIds: [actor.branchId] },
      async (tx) => {
        const [payment] = await tx
          .select()
          .from(paymentsTable)
          .where(
            and(
              eq(paymentsTable.id, dto.payment_id),
              eq(paymentsTable.orderId, orderId),
              eq(paymentsTable.branchId, actor.branchId),
            ),
          )
          .limit(1);
        if (!payment) throw notFound('Payment not found');
        if (payment.status !== 'captured') {
          throw conflict(
            'payment-not-captured',
            'Tip not allowed yet',
            'Tips attach to captured payments.',
          );
        }

        const [updated] = await tx
          .update(paymentsTable)
          .set({ tipAmount: money(dto.amount) })
          .where(eq(paymentsTable.id, payment.id))
          .returning();
        if (!updated) throw notFound('Payment not found');

        await this.audit.recordDrizzle(tx, {
          orgId: actor.orgId,
          branchId: actor.branchId,
          actorRole: 'guest',
          action: 'payment.tip',
          entity: 'payments',
          entityId: payment.id,
          after: { tip_amount: money(updated.tipAmount) },
        });

        return { payment_id: updated.id, tip_amount: money(updated.tipAmount) };
      },
    );
  }

  async receipt(actor: GuestActorInput, orderId: string): Promise<Record<string, unknown>> {
    return this.tenant.drizzleTransactionFor(
      { orgId: actor.orgId, branchIds: [actor.branchId] },
      async (tx) => {
        const order = await this.ordering.getOrderReceiptHeader(tx, orderId, actor.guestSessionId);
        if (!order) throw notFound('Order not found');
        const rows = await tx
          .select()
          .from(paymentsTable)
          .where(eq(paymentsTable.orderId, order.id))
          .orderBy(asc(paymentsTable.createdAt));

        return {
          order_id: order.id,
          order_no: order.orderNo,
          // The PDF render + object storage job lands with the worker (Phase 3).
          receipt_url: `https://rms.example/receipts/${order.id}`,
          totals: {
            subtotal: money(order.subtotal),
            tax: money(order.taxAmount),
            service_charge: money(order.serviceCharge),
            discount: money(order.discountAmount),
            total: money(order.total),
          },
          payments: rows.map((payment) => ({
            payment_id: payment.id,
            provider: payment.provider,
            method: payment.method,
            amount: money(payment.amount),
            tip_amount: money(payment.tipAmount),
            status: payment.status,
            captured_at: payment.capturedAt?.toISOString() ?? null,
          })),
        };
      },
    );
  }

  /** Staff confirm cash received; settles the order when the balance reaches zero. */
  async cashCollected(input: {
    orgId: string;
    branchIds: string[];
    staffId: string;
    roleKey: string | null;
    orderId: string;
    amount: string;
  }): Promise<{ payment_id: string; order_closed: boolean }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: input.branchIds },
      async (tx) => {
        const order = await this.ordering.getOrderForSettlement(tx, input.orderId);
        if (!order) throw notFound('Order not found');
        if (order.status === 'closed') {
          throw conflict('order-closed', 'Order already closed', 'This order is settled.');
        }

        const [pending] = await tx
          .select()
          .from(paymentsTable)
          .where(
            and(
              eq(paymentsTable.orderId, order.id),
              eq(paymentsTable.provider, 'cash'),
              eq(paymentsTable.status, 'pending'),
            ),
          )
          .orderBy(asc(paymentsTable.createdAt))
          .limit(1);

        const amount = new Decimal(input.amount);
        let payment: PaymentRow;
        if (pending) {
          payment = pending;
        } else {
          const [created] = await tx
            .insert(paymentsTable)
            .values({
              orderId: order.id,
              branchId: order.branchId,
              provider: 'cash',
              providerRef: `cash-${randomUUID()}`,
              method: 'cash',
              amount: money(amount),
              status: 'pending',
            })
            .returning();
          if (!created) throw new Error('payment insert returned no row');
          payment = created;
        }

        await this.capture(tx, {
          orgId: input.orgId,
          payment,
          amount,
          actorRole: input.roleKey,
          actorId: input.staffId,
        });

        const closed = await this.closeIfSettled(tx, order.id, input.orgId);
        return { payment_id: payment.id, order_closed: closed };
      },
    );
  }

  // -------------------------------------------------------------------------
  // Webhooks (signature-verified, idempotent via webhook_events)
  // -------------------------------------------------------------------------

  async handleStripe(
    rawBody: Buffer,
    signature: string | undefined,
  ): Promise<{ received: true; duplicate: boolean }> {
    if (!this.adapters.stripe.verifySignature(rawBody, signature)) {
      throw badRequest('Stripe signature verification failed');
    }
    const parsed = stripeWebhookEventSchema.safeParse(JSON.parse(rawBody.toString('utf8')));
    if (!parsed.success) throw badRequest('Malformed Stripe event');

    const claim = await claimWebhookEvent(this.prisma, 'stripe', parsed.data.id, parsed.data);
    if (claim === 'processed') return { received: true, duplicate: true };
    if (parsed.data.type !== 'payment_intent.succeeded') {
      await markWebhookEvent(this.prisma, 'stripe', parsed.data.id, 'processed');
      return { received: true, duplicate: false };
    }

    const object = parsed.data.data.object;
    const metadata = (object.metadata ?? {}) as Record<string, unknown>;
    try {
      await this.settleFromProvider({
        provider: 'stripe',
        providerRef: String(object.id ?? ''),
        orgId: typeof metadata.org_id === 'string' ? metadata.org_id : null,
        branchId: typeof metadata.branch_id === 'string' ? metadata.branch_id : null,
        providerAmount: typeof object.amount_received === 'number' ? object.amount_received : null,
      });
    } catch (error) {
      await markWebhookEvent(
        this.prisma,
        'stripe',
        parsed.data.id,
        'failed',
        webhookErrorMessage(error),
      );
      throw error;
    }

    await markWebhookEvent(this.prisma, 'stripe', parsed.data.id, 'processed');
    return { received: true, duplicate: false };
  }

  async handleRazorpay(
    rawBody: Buffer,
    signature: string | undefined,
  ): Promise<{ received: true; duplicate: boolean }> {
    if (!this.adapters.razorpay.verifySignature(rawBody, signature)) {
      throw badRequest('Razorpay signature verification failed');
    }
    const parsed = razorpayWebhookEventSchema.safeParse(JSON.parse(rawBody.toString('utf8')));
    if (!parsed.success) throw badRequest('Malformed Razorpay event');

    const eventId =
      typeof parsed.data.payload.event_id === 'string'
        ? parsed.data.payload.event_id
        : `${parsed.data.event}-${Date.now()}`;
    const claim = await claimWebhookEvent(this.prisma, 'razorpay', eventId, parsed.data);
    if (claim === 'processed') return { received: true, duplicate: true };
    if (parsed.data.event !== 'payment.captured') {
      await markWebhookEvent(this.prisma, 'razorpay', eventId, 'processed');
      return { received: true, duplicate: false };
    }

    const payment = parsed.data.payload.payment as { entity?: Record<string, unknown> } | undefined;
    const entity = payment?.entity ?? {};
    const notes = (entity.notes ?? {}) as Record<string, unknown>;

    try {
      await this.settleFromProvider({
        provider: 'razorpay',
        providerRef: String(entity.id ?? ''),
        orgId: typeof notes.org_id === 'string' ? notes.org_id : null,
        branchId: typeof notes.branch_id === 'string' ? notes.branch_id : null,
        providerAmount: typeof entity.amount === 'number' ? entity.amount : null,
      });
    } catch (error) {
      await markWebhookEvent(
        this.prisma,
        'razorpay',
        eventId,
        'failed',
        webhookErrorMessage(error),
      );
      throw error;
    }

    await markWebhookEvent(this.prisma, 'razorpay', eventId, 'processed');
    return { received: true, duplicate: false };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async settleFromProvider(input: {
    provider: 'stripe' | 'razorpay';
    providerRef: string;
    orgId: string | null;
    branchId: string | null;
    providerAmount: number | null;
  }): Promise<void> {
    if (!input.orgId || !input.branchId || !input.providerRef) {
      this.logger.warn(
        { provider: input.provider, providerRef: input.providerRef },
        'webhook missing routing metadata; acknowledged without settlement',
      );
      return;
    }

    const orgId = input.orgId;
    const branchId = input.branchId;

    await this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [payment] = await tx
        .select()
        .from(paymentsTable)
        .where(
          and(
            eq(paymentsTable.provider, input.provider),
            eq(paymentsTable.providerRef, input.providerRef),
          ),
        )
        .limit(1);
      if (!payment) {
        this.logger.warn(
          { provider: input.provider, providerRef: input.providerRef },
          'webhook for unknown payment',
        );
        return;
      }
      if (payment.status === 'captured') return;

      const providerAmount =
        input.providerAmount === null
          ? new Decimal(payment.amount)
          : new Decimal(input.providerAmount).div(100);

      await this.capture(tx, {
        orgId,
        payment,
        amount: providerAmount,
        actorId: null,
        actorRole: 'system',
      });

      await this.closeIfSettled(tx, payment.orderId, orgId);
    });
  }

  private async capture(
    tx: Transaction,
    input: {
      orgId: string;
      payment: PaymentRow;
      amount: Decimal;
      actorId: string | null;
      actorRole: string | null;
    },
  ): Promise<void> {
    const capturedAt = new Date();
    const [updated] = await tx
      .update(paymentsTable)
      .set({ status: 'captured', capturedAt, amount: money(input.amount) })
      .where(eq(paymentsTable.id, input.payment.id))
      .returning();
    if (!updated) throw notFound('Payment not found');

    await this.outbox.appendDrizzle(tx, {
      aggregateType: 'payment',
      aggregateId: updated.id,
      eventType: 'payment.captured',
      branchId: updated.branchId,
      payload: {
        payment_id: updated.id,
        order_id: updated.orderId,
        amount: money(updated.amount),
        tip_amount: money(updated.tipAmount),
        method: updated.method as PaymentMethod,
        provider: updated.provider as 'stripe' | 'razorpay' | 'cash' | 'qr',
      },
    });

    await this.audit.recordDrizzle(tx, {
      orgId: input.orgId,
      branchId: updated.branchId,
      actorId: input.actorId,
      actorRole: input.actorRole,
      action: 'payment.captured',
      entity: 'payments',
      entityId: updated.id,
      before: { status: input.payment.status },
      after: { status: 'captured', amount: money(updated.amount) },
    });
  }

  /**
   * Payments owns the ledger; ordering owns the order. When captured funds cover the
   * bill, ordering closes the order and emits order.closed (ADR-001).
   */
  private async closeIfSettled(tx: Transaction, orderId: string, orgId: string): Promise<boolean> {
    const [sum] = await tx
      .select({ total: sql<string>`coalesce(sum(${paymentsTable.amount}), '0')` })
      .from(paymentsTable)
      .where(and(eq(paymentsTable.orderId, orderId), eq(paymentsTable.status, 'captured')));
    const rows = await tx
      .select({ id: paymentsTable.id })
      .from(paymentsTable)
      .where(and(eq(paymentsTable.orderId, orderId), eq(paymentsTable.status, 'captured')));

    return this.ordering.closeOrderInTx(tx, {
      orgId,
      orderId,
      capturedTotal: new Decimal(sum?.total ?? '0'),
      paymentIds: rows.map((payment) => payment.id),
    });
  }

  private async remaining(tx: Transaction, orderId: string, total: Decimal): Promise<Decimal> {
    const [row] = await tx
      .select({ total: sql<string>`coalesce(sum(${paymentsTable.amount}), '0')` })
      .from(paymentsTable)
      .where(and(eq(paymentsTable.orderId, orderId), eq(paymentsTable.status, 'captured')));
    return new Decimal(total).sub(row?.total ?? '0');
  }

  /**
   * QR availability nets out captured money and recent pending claims, so two guests
   * on the same table cannot both "pay the full bill" in the 15-minute claim window.
   */
  private async qrAvailable(tx: Transaction, orderId: string, total: Decimal): Promise<Decimal> {
    const since = new Date(Date.now() - 15 * 60_000);
    const [captured] = await tx
      .select({ total: sql<string>`coalesce(sum(${paymentsTable.amount}), '0')` })
      .from(paymentsTable)
      .where(and(eq(paymentsTable.orderId, orderId), eq(paymentsTable.status, 'captured')));
    const [pending] = await tx
      .select({ total: sql<string>`coalesce(sum(${paymentsTable.amount}), '0')` })
      .from(paymentsTable)
      .where(
        and(
          eq(paymentsTable.orderId, orderId),
          eq(paymentsTable.provider, 'qr'),
          eq(paymentsTable.status, 'pending'),
          gte(paymentsTable.createdAt, since),
        ),
      );
    return new Decimal(total).sub(captured?.total ?? '0').sub(pending?.total ?? '0');
  }

  /** Exposed for shift reconciliation and tests. */
  assertStaff(actor: { kind: string }): void {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
  }

  get stripe(): PaymentAdapters['stripe'] {
    return this.adapters.stripe;
  }

  get razorpay(): PaymentAdapters['razorpay'] {
    return this.adapters.razorpay;
  }
}
