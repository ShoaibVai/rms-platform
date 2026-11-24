import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { badRequest, forbidden } from '../platform/problems.js';
import { CloseShiftDto, TablePatchDto } from './dto/floor.dto.js';
import { FloorService } from './floor.service.js';

class FloorPlanTableDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsOptional()
  @IsUUID()
  zone_id?: string;

  @IsString()
  @MaxLength(40)
  label!: string;

  @IsInt()
  @Min(1)
  seats!: number;

  @IsIn(['square', 'round', 'rect'])
  shape!: 'square' | 'round' | 'rect';

  @IsInt()
  @Min(0)
  x!: number;

  @IsInt()
  @Min(0)
  y!: number;
}

class FloorPlanZoneDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @MaxLength(80)
  name!: string;

  @IsInt()
  sort!: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FloorPlanTableDto)
  tables!: FloorPlanTableDto[];
}

class PutFloorPlanDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FloorPlanZoneDto)
  zones!: FloorPlanZoneDto[];
}

/** Floor, tables and shifts (MGT-04, OPS-08). */
@Controller('s')
@Surface('staff')
export class FloorController {
  constructor(private readonly floor: FloorService) {}

  @Get('floor')
  async floorPlan(
    @CurrentActor() actor: Actor,
    @Query('branch_id') branchId?: string,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    const branch = branchId ?? actor.branchIds[0];
    if (!branch) throw badRequest('No branch in token scope');
    if (!actor.branchIds.includes(branch)) throw forbidden('Branch is outside your token scope');
    return this.floor.getFloor(actor.orgId, branch);
  }

  @Patch('tables/:id')
  @RequirePermissions('floor.edit')
  async patchTable(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: TablePatchDto,
    @CurrentActor() actor: Actor,
    @Query('branch_id') branchId?: string,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    const branch = branchId ?? actor.branchIds[0];
    if (!branch) throw badRequest('No branch in token scope');
    if (!actor.branchIds.includes(branch)) throw forbidden('Branch is outside your token scope');

    return this.floor.setTableStatus({
      orgId: actor.orgId,
      branchId: branch,
      tableId: id,
      status: dto.status as never,
      actorId: actor.staffId,
      actorRole: actor.roleKeys[0] ?? null,
    });
  }

  @Get('shifts/current')
  async currentShift(
    @CurrentActor() actor: Actor,
    @Query('branch_id') branchId?: string,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    const branch = branchId ?? actor.branchIds[0];
    if (!branch) throw badRequest('No branch in token scope');
    if (!actor.branchIds.includes(branch)) throw forbidden('Branch is outside your token scope');
    return this.floor.currentShift(actor.orgId, branch, actor.staffId);
  }

  @Post('shifts/:id/close')
  @HttpCode(200)
  async closeShift(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CloseShiftDto,
    @CurrentActor() actor: Actor,
    @Query('branch_id') branchId?: string,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    const branch = branchId ?? actor.branchIds[0];
    if (!branch) throw badRequest('No branch in token scope');
    if (!actor.branchIds.includes(branch)) throw forbidden('Branch is outside your token scope');

    return this.floor.closeShift({
      orgId: actor.orgId,
      branchId: branch,
      staffId: actor.staffId,
      shiftId: id,
      countedCash: dto.counted_cash,
      actorRole: actor.roleKeys[0] ?? null,
    });
  }
}

/** MGT-04 / SCR-12 / UI-30: drag-and-drop floor plan editor (one transaction). */
@Controller('a')
@Surface('admin')
export class AdminFloorController {
  constructor(private readonly floor: FloorService) {}

  @Put('branches/:id/floor')
  @RequirePermissions('floor.edit')
  async replacePlan(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Body() dto: PutFloorPlanDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.floor.replaceFloorPlan({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      zones: dto.zones,
    });
  }
}
