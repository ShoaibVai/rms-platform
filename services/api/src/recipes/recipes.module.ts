import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { RecipesService } from './recipes.service.js';

@Module({
  imports: [AuditModule],
  providers: [RecipesService],
  exports: [RecipesService],
})
export class RecipesModule {}
