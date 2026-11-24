import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { badRequest, forbidden } from '../platform/problems.js';
import { ClockDto, PutScheduleDto } from './dto/staffing.dto.js';
import { StaffingService } from './staffing.service.js';

/** MGT-06/07 / SCR-14: schedules, time clock and payroll preview. */
@Controller('a')
@Surface('admin')
export class StaffingController {
  constructor(private readonly staffing: StaffingService) {}

  @Get('staff')
  @RequirePermissions('reports.view.branch')
  async staff(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.staffing.staff(actor.orgId);
  }

  @Get('branches/:id/schedule')
  @RequirePermissions('reports.view.branch')
  async schedule(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.staffing.schedule(actor.orgId, branchId, from, to);
  }

  @Put('branches/:id/schedule')
  @RequirePermissions('floor.edit')
  @HttpCode(200)
  async putSchedule(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Body() dto: PutScheduleDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.staffing.putSchedule({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      dto,
    });
  }

  @Get('branches/:id/timeclock')
  @RequirePermissions('reports.view.branch')
  async timeclock(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('date') date: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.staffing.timeclock(actor.orgId, branchId, date);
  }

  @Get('branches/:id/payroll/preview')
  @RequirePermissions('payroll.run')
  async payroll(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    if (!from || !to) throw badRequest('from and to are required');
    return this.staffing.payrollPreview(actor.orgId, branchId, from, to);
  }
}

/** Staff self-service time clock (MGT-06). */
@Controller('s')
@Surface('staff')
export class StaffTimeclockController {
  constructor(private readonly staffing: StaffingService) {}

  @Post('timeclock')
  @RequirePermissions('orders.create')
  @HttpCode(200)
  async clock(@Body() dto: ClockDto, @CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    const branchId = actor.branchIds[0];
    if (!branchId) throw badRequest('No branch in token scope');
    return this.staffing.clock({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      action: dto.action,
    });
  }

  @Get('timeclock')
  @RequirePermissions('orders.create')
  async current(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    const branchId = actor.branchIds[0];
    if (!branchId) throw badRequest('No branch in token scope');
    return this.staffing.current(actor.orgId, branchId, actor.staffId);
  }
}
