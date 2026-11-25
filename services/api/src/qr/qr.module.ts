import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { QrService } from './qr.service.js';

@Module({
  imports: [AuthModule],
  providers: [QrService],
})
export class QrModule {}
