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
import { CreateReviewDto, UpdateReviewDto } from './dto/review.dto.js';
import { ReviewsService } from './reviews.service.js';

/** CUS-05: one-tap review after a closed order. */
@Controller('g')
@Surface('guest')
export class GuestReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post('orders/:id/review')
  @HttpCode(201)
  async create(
    @Param('id', new ParseUUIDPipe()) orderId: string,
    @Body() dto: CreateReviewDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.reviews.createGuest({
      orgId: actor.orgId,
      branchId: actor.branchId,
      guestSessionId: actor.guestSessionId,
      orderId,
      rating: dto.rating,
      ...(dto.comment ? { comment: dto.comment } : {}),
    });
  }
}

/** MGT-13 / UI-38: unified review inbox + recovery workflow. */
@Controller('a')
@Surface('admin')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('branches/:id/reviews')
  @RequirePermissions('reports.view.branch')
  async list(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Query('status') status: string | undefined,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.reviews.list(actor.orgId, branchId, status);
  }

  @Patch('branches/:id/reviews/:reviewId')
  @RequirePermissions('approvals.decide')
  @HttpCode(200)
  async update(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Param('reviewId', new ParseUUIDPipe()) reviewId: string,
    @Body() dto: UpdateReviewDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    if (!actor.branchIds.includes(branchId)) throw forbidden('Branch scope');
    return this.reviews.update({
      orgId: actor.orgId,
      branchId,
      staffId: actor.staffId,
      reviewId,
      ...(dto.status ? { status: dto.status } : {}),
      ...(dto.recovery_note !== undefined ? { recovery_note: dto.recovery_note } : {}),
    });
  }
}
