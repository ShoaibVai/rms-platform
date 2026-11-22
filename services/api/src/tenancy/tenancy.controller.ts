import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import { AppConfig } from '../config/app-config.service.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import { BranchCreateDto, BranchUpdateDto } from './dto/tenancy.dto.js';
import { TenancyService } from './tenancy.service.js';

class QrSheetQueryDto {
  @IsOptional()
  @IsIn(['pdf', 'png', 'svg'])
  format?: 'pdf' | 'png' | 'svg';
}

/** Branch administration (MGT-10, MGT-16). Admin surface: manager+ by default. */
@Controller('a')
@Surface('admin')
export class TenancyController {
  constructor(
    private readonly tenancy: TenancyService,
    private readonly config: AppConfig,
  ) {}

  @Get('branches')
  async list(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.tenancy.listBranches(actor.orgId);
  }

  @Post('branches')
  @RequirePermissions('branches.manage')
  async create(@Body() dto: BranchCreateDto, @CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.tenancy.createBranch(actor.orgId, dto, actor.staffId);
  }

  @Patch('branches/:id')
  @RequirePermissions('branches.manage')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: BranchUpdateDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(id)) throw forbidden('Branch is outside your token scope');
    return this.tenancy.updateBranch(actor.orgId, id, dto, actor.staffId);
  }

  @Get('branches/:id/qr-sheet')
  @RequirePermissions('menu.publish')
  async qrSheet(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: QrSheetQueryDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(id)) throw forbidden('Branch is outside your token scope');
    return this.tenancy.qrSheet({
      orgId: actor.orgId,
      branchId: id,
      format: query.format ?? 'pdf',
      publicBaseUrl: this.config.env.PUBLIC_BASE_URL,
    });
  }
}
