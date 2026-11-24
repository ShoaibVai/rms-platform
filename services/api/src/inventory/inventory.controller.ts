import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import { InventoryAdjustDto, InventoryWasteDto } from './dto/inventory.dto.js';
import { InventoryService } from './inventory.service.js';

/** MGT-02 / SCR-13: branch inventory, low-stock alerts and the movement ledger. */
@Controller('a')
@Surface('admin')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('branches/:id/inventory')
  @RequirePermissions('reports.view.branch')
  async list(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('low') low: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.inventory.list(actor.orgId, branchId, low === 'true');
  }

  @Get('branches/:id/inventory/movements')
  @RequirePermissions('reports.view.branch')
  async movements(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('limit') limit: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.inventory.movements(actor.orgId, branchId, limit ? Number(limit) || 50 : 50);
  }

  @Post('branches/:id/inventory/adjust')
  @RequirePermissions('inventory.adjust')
  @HttpCode(200)
  async adjust(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Body() dto: InventoryAdjustDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.inventory.adjust({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      dto,
    });
  }

  @Post('branches/:id/inventory/waste')
  @RequirePermissions('inventory.waste')
  @HttpCode(200)
  async waste(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Body() dto: InventoryWasteDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.inventory.waste({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      dto,
    });
  }
}
