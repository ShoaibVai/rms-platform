import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CrmService } from './crm.service.js';

@Module({
  imports: [AuditModule],
  providers: [CrmService],
  exports: [CrmService],
})
export class CrmModule {}
