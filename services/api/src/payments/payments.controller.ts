import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import {
  CashClaimDto,
  CashCollectedDto,
  PaymentInitDto,
  PaymentSplitDto,
  PutPaymentMethodsDto,
  QrClaimDto,
  QrDecisionDto,
  TipDto,
} from './dto/payment.dto.js';
import { PaymentsService } from './payments.service.js';

/** Guest payment surface (CUS-04/05). Gateway-hosted checkout only (ADR-007). */
@Controller('g')
@Surface('guest')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('orders/:id/pay/init')
  @HttpCode(201)
  async init(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PaymentInitDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.payments.initPayment(
      { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
      id,
      dto,
    );
  }

  @Post('orders/:id/pay/split')
  @HttpCode(201)
  async split(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PaymentSplitDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.payments.split(
      { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
      id,
      dto,
    );
  }

  @Post('orders/:id/pay/cash-claim')
  @HttpCode(201)
  async cashClaim(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CashClaimDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.payments.claimCash(
      { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
      id,
      dto,
    );
  }

  /** A.2: merchant QR the guest can scan (no gateway). */
  @Get('orders/:id/pay/options')
  async qrOptions(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.payments.qrOptions(
      { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
      id,
    );
  }

  @Post('orders/:id/pay/qr-claim')
  @HttpCode(201)
  async qrClaim(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: QrClaimDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.payments.claimQr(
      { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
      id,
      dto,
    );
  }

  @Post('orders/:id/tip')
  @HttpCode(200)
  async tip(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: TipDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.payments.addTip(
      { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
      id,
      dto,
    );
  }

  @Get('orders/:id/receipt')
  async receipt(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.payments.receipt(
      { orgId: actor.orgId, branchId: actor.branchId, guestSessionId: actor.guestSessionId },
      id,
    );
  }
}

/** Staff settlement (OPS-08 cash handling). */
@Controller('s')
@Surface('staff')
export class StaffPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('orders/:id/cash-collected')
  @RequirePermissions('orders.fire')
  @HttpCode(200)
  async cashCollected(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CashCollectedDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.payments.cashCollected({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKey: actor.roleKeys[0] ?? null,
      orderId: id,
      amount: dto.amount,
    });
  }

  /** A.2: QR claims waiting for a human to verify the banking app. */
  @Get('payments/pending')
  @RequirePermissions('orders.fire')
  async pendingQr(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.payments.listPendingQr({ orgId: actor.orgId, branchIds: actor.branchIds });
  }

  @Post('payments/:paymentId/decide')
  @RequirePermissions('orders.fire')
  @HttpCode(200)
  async decideQr(
    @Param('paymentId', new ParseUUIDPipe()) paymentId: string,
    @Body() dto: QrDecisionDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.payments.decideQr({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKey: actor.roleKeys[0] ?? null,
      paymentId,
      decision: dto.decision,
      ...(dto.amount ? { amount: dto.amount } : {}),
      ...(dto.note ? { note: dto.note } : {}),
    });
  }
}

/** A.2: the restaurant uploads its own payment QR per branch. */
@Controller('a')
@Surface('admin')
export class AdminPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('branches/:id/payment-methods')
  @RequirePermissions('menu.overrides')
  async list(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.payments.listPaymentMethods(actor.orgId, branchId);
  }

  @Put('branches/:id/payment-methods')
  @RequirePermissions('menu.overrides')
  async put(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Body() dto: PutPaymentMethodsDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.payments.putPaymentMethods({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      methods: dto.methods,
    });
  }
}
