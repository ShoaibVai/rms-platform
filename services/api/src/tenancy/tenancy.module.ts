import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { TenancyService } from './tenancy.service.js';

@Module({
  imports: [AuditModule],
  providers: [TenancyService],
  exports: [TenancyService],
})
export class TenancyModule {}
