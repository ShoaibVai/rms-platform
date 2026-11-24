import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import { CrmService } from './crm.service.js';
import { GuestUpdateDto, LoyaltyAdjustDto } from './dto/crm.dto.js';

/** MGT-11/12 / SCR-16 / UI-37: guest profiles, segments and loyalty. */
@Controller('a')
@Surface('admin')
export class CrmController {
  constructor(private readonly crm: CrmService) {}

  @Get('guests')
  @RequirePermissions('reports.view.branch')
  async list(
    @Query('segment') segment: string | undefined,
    @Query('limit') limit: string | undefined,
    @Query('cursor') cursor: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.crm.list(actor.orgId, segment, limit ? Number(limit) || 50 : 50, cursor);
  }

  @Get('guests/:id')
  @RequirePermissions('reports.view.branch')
  async detail(
    @Param('id', new ParseUUIDPipe()) guestId: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.crm.detail(actor.orgId, guestId);
  }

  @Patch('guests/:id')
  @RequirePermissions('approvals.decide')
  @HttpCode(200)
  async update(
    @Param('id', new ParseUUIDPipe()) guestId: string,
    @Body() dto: GuestUpdateDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.crm.update({
      orgId: actor.orgId,
      staffId: actor.staffId,
      guestId,
      ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
      ...(dto.segment ? { segment: dto.segment } : {}),
      ...(dto.consent_contact !== undefined ? { consent_contact: dto.consent_contact } : {}),
    });
  }

  @Post('guests/:id/loyalty')
  @RequirePermissions('approvals.decide')
  @HttpCode(200)
  async adjust(
    @Param('id', new ParseUUIDPipe()) guestId: string,
    @Body() dto: LoyaltyAdjustDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.crm.adjustPoints({
      orgId: actor.orgId,
      staffId: actor.staffId,
      guestId,
      delta: dto.delta,
      reason: dto.reason,
    });
  }
}
