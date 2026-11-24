import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { GuestReviewsController, ReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

@Module({
  imports: [AuditModule],
  controllers: [GuestReviewsController, ReviewsController],
  providers: [ReviewsService],
  exports: [ReviewsService],
})
export class ReviewsModule {}
