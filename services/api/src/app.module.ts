import { MiddlewareConsumer, Module } from '@nestjs/common';
import type { NestModule } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { CartModule } from './cart/cart.module.js';
import { CrmModule } from './crm/crm.module.js';
import { FloorModule } from './floor/floor.module.js';
import { InternalModule } from './internal/internal.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { KdsModule } from './kds/kds.module.js';
import { MenuModule } from './menu/menu.module.js';
import { OrderingModule } from './ordering/ordering.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { ProcurementModule } from './procurement/procurement.module.js';
import { QrModule } from './qr/qr.module.js';
import { RecipesModule } from './recipes/recipes.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { ReservationsModule } from './reservations/reservations.module.js';
import { ReviewsModule } from './reviews/reviews.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { StaffingModule } from './staffing/staffing.module.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { VoiceModule } from './voice/voice.module.js';
import { RequestContextMiddleware } from './platform/request-context.middleware.js';

@Module({
  imports: [
    PlatformModule,
    AuthModule,
    CrmModule,
    QrModule,
    MenuModule,
    FloorModule,
    InventoryModule,
    RecipesModule,
    ProcurementModule,
    OrderingModule,
    KdsModule,
    CartModule,
    PaymentsModule,
    ReservationsModule,
    ReportsModule,
    ReviewsModule,
    SettingsModule,
    StaffingModule,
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
