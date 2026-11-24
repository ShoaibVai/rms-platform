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
import { CreateReservationDto, UpdateReservationDto } from './dto/reservation.dto.js';
import { ReservationsService } from './reservations.service.js';

/** MGT-05 / SCR-12: reservation book with double-booking prevented in SQL. */
@Controller('a')
@Surface('admin')
export class ReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  @Get('branches/:id/reservations')
  @RequirePermissions('reports.view.branch')
  async list(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('date') date: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.reservations.list(actor.orgId, branchId, date);
  }

  @Post('branches/:id/reservations')
  @RequirePermissions('reservations.edit')
  @HttpCode(201)
  async create(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Body() dto: CreateReservationDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.reservations.create({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      dto,
    });
  }

  @Patch('branches/:id/reservations/:reservationId')
  @RequirePermissions('reservations.edit')
  @HttpCode(200)
  async update(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Param('reservationId', new ParseUUIDPipe()) reservationId: string,
    @Body() dto: UpdateReservationDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.reservations.update({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      reservationId,
      dto,
    });
  }
}
