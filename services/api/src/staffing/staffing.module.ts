import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { StaffingService } from './staffing.service.js';

@Module({
  imports: [AuditModule],
  providers: [StaffingService],
  exports: [StaffingService],
})
export class StaffingModule {}
