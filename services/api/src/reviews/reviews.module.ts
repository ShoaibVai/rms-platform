import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { ReviewsService } from './reviews.service.js';

@Module({
  imports: [AuditModule],
  providers: [ReviewsService],
  exports: [ReviewsService],
})
export class ReviewsModule {}
