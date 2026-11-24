import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import { ReportsService } from './reports.service.js';

const GROUPS = ['item', 'hour', 'station'] as const;
type Group = (typeof GROUPS)[number];

/** MGT-09/17/18 / SCR-15: sales, heatmap and voice funnel. */
@Controller('a')
@Surface('admin')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('branches/:id/reports/sales')
  @RequirePermissions('reports.view.branch')
  async sales(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('by') by: string | undefined,
    @Query('date') date: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    const group: Group = (GROUPS as readonly string[]).includes(by ?? '') ? (by as Group) : 'item';
    return this.reports.sales(actor.orgId, branchId, group, date);
  }

  @Get('branches/:id/reports/voice-funnel')
  @RequirePermissions('reports.view.branch')
  async voiceFunnel(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('date') date: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.reports.voiceFunnel(actor.orgId, branchId, date);
  }

  @Get('branches/:id/reports/insights')
  @RequirePermissions('reports.view.branch')
  async insights(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('date') date: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.reports.insights(actor.orgId, branchId, date);
  }
}
