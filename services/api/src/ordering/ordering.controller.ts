import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { CurrentPermissions } from '../auth/decorators/current-permissions.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import {
  ApprovalDecisionDto,
  CreateOrderDto,
  HumanHelpDto,
  StaffCreateOrderDto,
  VoidLineDto,
} from './dto/order.dto.js';
import { OrderingService } from './ordering.service.js';

/** Guest ordering surface (CUS-03/06, SCR-03/05). */
@Controller('g')
@Surface('guest')
export class OrderingController {
  constructor(private readonly ordering: OrderingService) {}

  @Post('orders')
  @HttpCode(201)
  async create(@Body() dto: CreateOrderDto, @CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.ordering.createGuestOrder({
      orgId: actor.orgId,
      branchId: actor.branchId,
      guestSessionId: actor.guestSessionId,
      tableId: actor.tableId,
      dto,
    });
  }

  @Get('orders/:id')
  async get(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.ordering.getGuestOrder(id, actor.guestSessionId, actor.orgId, actor.branchId);
  }

  @Post('orders/:id/items')
  async addItems(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateOrderDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.ordering.addGuestItems({
      orgId: actor.orgId,
      branchId: actor.branchId,
      guestSessionId: actor.guestSessionId,
      orderId: id,
      dto,
    });
  }

  @Delete('orders/:id/items/:lineId')
  async removeLine(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.ordering.removeGuestLine({
      orgId: actor.orgId,
      branchId: actor.branchId,
      guestSessionId: actor.guestSessionId,
      orderId: id,
      lineId,
    });
  }

  @Post('human-help')
  @HttpCode(201)
  async humanHelp(@Body() dto: HumanHelpDto, @CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    if (!actor.tableId) throw forbidden('Human help requires a table session');
    return this.ordering.requestHumanHelp({
      orgId: actor.orgId,
      branchId: actor.branchId,
      tableId: actor.tableId,
      guestSessionId: actor.guestSessionId,
      reason: dto.reason ?? null,
    });
  }
}

/** Staff ordering surface (OPS-01, OPS-04, OPS-06). */
@Controller('s')
@Surface('staff')
export class StaffOrderingController {
  constructor(private readonly ordering: OrderingService) {}

  @Post('orders')
  @RequirePermissions('orders.create')
  @HttpCode(201)
  async create(@Body() dto: StaffCreateOrderDto, @CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.ordering.createStaffOrder({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKeys: actor.roleKeys,
      dto,
    });
  }

  @Post('orders/:id/fire')
  @RequirePermissions('orders.fire')
  async fire(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.ordering.fireOrder({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      orderId: id,
    });
  }

  @Post('orders/:id/lines/:lineId/void')
  @RequirePermissions('orders.create')
  async voidLine(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body() dto: VoidLineDto,
    @CurrentActor() actor: Actor,
    @CurrentPermissions() permissions: Set<string>,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.ordering.voidLine({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKeys: actor.roleKeys,
      permissions,
      orderId: id,
      lineId,
      reason: dto.reason,
      action: 'void',
    });
  }

  @Post('orders/:id/lines/:lineId/comp')
  @RequirePermissions('orders.create')
  async compLine(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body() dto: VoidLineDto,
    @CurrentActor() actor: Actor,
    @CurrentPermissions() permissions: Set<string>,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.ordering.voidLine({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKeys: actor.roleKeys,
      permissions,
      orderId: id,
      lineId,
      reason: dto.reason,
      action: 'comp',
    });
  }

  @Get('approvals')
  @RequirePermissions('approvals.decide')
  async approvals(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.ordering.listApprovals({ orgId: actor.orgId, branchIds: actor.branchIds });
  }

  @Post('approvals/:id/decide')
  @RequirePermissions('approvals.decide')
  async decide(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ApprovalDecisionDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.ordering.decideApproval({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKeys: actor.roleKeys,
      approvalId: id,
      decision: dto.decision,
      note: dto.note,
    });
  }
}
