import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import {
  CreatePurchaseOrderDto,
  CreateSupplierDto,
  ReceivePurchaseOrderDto,
} from './dto/procurement.dto.js';
import { ProcurementService } from './procurement.service.js';

/** MGT-08 / SCR-13: suppliers, POs and goods receipts. */
@Controller('a')
@Surface('admin')
export class ProcurementController {
  constructor(private readonly procurement: ProcurementService) {}

  @Get('suppliers')
  @RequirePermissions('reports.view.branch')
  async suppliers(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.procurement.suppliers(actor.orgId);
  }

  @Post('suppliers')
  @RequirePermissions('inventory.adjust')
  @HttpCode(201)
  async createSupplier(
    @Body() dto: CreateSupplierDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.procurement.createSupplier({
      orgId: actor.orgId,
      staffId: actor.staffId,
      dto,
    });
  }

  @Get('branches/:id/purchase-orders')
  @RequirePermissions('reports.view.branch')
  async list(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.procurement.listPurchaseOrders(actor.orgId, branchId);
  }

  @Post('branches/:id/purchase-orders')
  @RequirePermissions('inventory.adjust')
  @HttpCode(201)
  async create(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Body() dto: CreatePurchaseOrderDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.procurement.createPurchaseOrder({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      dto,
    });
  }

  @Post('branches/:id/purchase-orders/:poId/receive')
  @RequirePermissions('inventory.adjust')
  @HttpCode(200)
  async receive(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Param('poId', new ParseUUIDPipe()) poId: string,
    @Body() dto: ReceivePurchaseOrderDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.procurement.receivePurchaseOrder({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      poId,
      dto,
    });
  }
}
