import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { badRequest, forbidden } from '../platform/problems.js';
import { PutRolePermissionsDto, PutSettingDto } from './dto/settings.dto.js';
import { SettingsService } from './settings.service.js';

/** SCR-17 / UI-32: settings, RBAC matrix and integrations. */
@Controller('a')
@Surface('admin')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('settings')
  @RequirePermissions('reports.view.branch')
  async listSettings(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.settings.listSettings(actor.orgId);
  }

  @Put('settings/:key')
  @RequirePermissions('rbac.manage')
  @HttpCode(200)
  async putSetting(
    @Param('key') key: string,
    @Body() dto: PutSettingDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!/^[a-z0-9_.-]{1,80}$/.test(key)) throw badRequest('Invalid setting key');
    return this.settings.putSetting({
      orgId: actor.orgId,
      staffId: actor.staffId,
      key,
      value: dto.value,
    });
  }

  @Get('rbac/roles')
  @RequirePermissions('reports.view.branch')
  async rbac(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.settings.rbacMatrix(actor.orgId);
  }

  @Put('rbac/roles/:roleId/permissions')
  @RequirePermissions('rbac.manage')
  @HttpCode(200)
  async putRolePermissions(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @Body() dto: PutRolePermissionsDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.settings.putRolePermissions({
      orgId: actor.orgId,
      staffId: actor.staffId,
      roleId,
      permissions: dto.permissions as never,
    });
  }

  @Get('integrations')
  @RequirePermissions('reports.view.branch')
  async integrations(
    @Query('branch_id') branchId: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    const branch = branchId ?? actor.branchIds[0];
    if (!branch) throw badRequest('No branch in token scope');
    if (!actor.branchIds.includes(branch)) throw forbidden('Branch scope');
    return this.settings.integrations(actor.orgId, branch);
  }
}

/** CUS-03: the guest in-waiting panel reads only non-sensitive settings. */
@Controller('g')
@Surface('guest')
export class GuestSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('branch-info')
  async branchInfo(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.settings.guestInfo(actor.orgId, actor.branchId);
  }
}
