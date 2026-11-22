import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { CurrentActor } from './decorators/current-actor.decorator.js';
import { Surface } from './decorators/surface.decorator.js';
import type { StaffActor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import { AuthService } from './auth.service.js';

/**
 * Branch switching is a re-scoped token, not a re-login (ADR-004, UI-35).
 * Admin surface: manager or above (enforced by PermissionsGuard for unannotated routes).
 */
@Controller('a')
@Surface('admin')
export class BranchSwitchController {
  constructor(private readonly auth: AuthService) {}

  @Get('branches/:id/switch')
  async switch(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: StaffActor,
  ): Promise<{ session_token: string; branch_id: string; expires_at: string }> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.auth.switchBranch(
      actor.staffId,
      actor.orgId,
      actor.branchIds,
      actor.roleKeys,
      branchId,
    );
  }
}
