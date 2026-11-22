import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ArrayMinSize, IsArray, IsUUID } from 'class-validator';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import { KdsService } from './kds.service.js';

class RecallDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('all', { each: true })
  line_ids!: string[];
}

/** Kitchen display (OPS-02/03, SCR-08/09). */
@Controller('s/kds')
@Surface('staff')
export class KdsController {
  constructor(private readonly kds: KdsService) {}

  @Get('tickets')
  @RequirePermissions('kds.bump')
  async tickets(
    @CurrentActor() actor: Actor,
    @Query('station') station?: string,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.kds.getTickets({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      station: station || undefined,
    });
  }

  @Post('lines/:lineId/bump')
  @RequirePermissions('kds.bump')
  @HttpCode(200)
  async bump(
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.kds.bump({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKey: actor.roleKeys[0] ?? null,
      lineId,
    });
  }

  @Post('tickets/:orderId/recall')
  @RequirePermissions('kds.bump')
  @HttpCode(200)
  async recall(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: RecallDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.kds.recall({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKey: actor.roleKeys[0] ?? null,
      orderId,
      lineIds: dto.line_ids,
    });
  }

  @Post('tickets/:orderId/reprint')
  @RequirePermissions('kds.bump')
  @HttpCode(202)
  async reprint(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.kds.reprint({
      orgId: actor.orgId,
      branchIds: actor.branchIds,
      staffId: actor.staffId,
      roleKey: actor.roleKeys[0] ?? null,
      orderId,
    });
  }
}
