import { MiddlewareConsumer, Module } from '@nestjs/common';
import type { NestModule } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { FloorModule } from './floor/floor.module.js';
import { InternalModule } from './internal/internal.module.js';
import { KdsModule } from './kds/kds.module.js';
import { MenuModule } from './menu/menu.module.js';
import { OrderingModule } from './ordering/ordering.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { QrModule } from './qr/qr.module.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { VoiceModule } from './voice/voice.module.js';
import { RequestContextMiddleware } from './platform/request-context.middleware.js';

@Module({
  imports: [
    PlatformModule,
    AuthModule,
    QrModule,
    MenuModule,
    FloorModule,
    OrderingModule,
    KdsModule,
    PaymentsModule,
    InternalModule,
    TenancyModule,
    VoiceModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
