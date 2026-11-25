import { Module } from '@nestjs/common';
import { EventsModule } from '../events/events.module.js';
import { MenuModule } from '../menu/menu.module.js';
import { OrderingModule } from '../ordering/ordering.module.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { CartService } from './cart.service.js';

/**
 * Cart bounded context (ADR-013). Owns `cart_drafts`, `cart_items` and
 * `cart_item_modifiers`; pricing/availability come from `MenuService` and order
 * creation from `OrderingService`, so there is no cross-module table write.
 */
@Module({
  imports: [MenuModule, OrderingModule, TenancyModule, EventsModule],
  providers: [CartService],
  exports: [CartService],
})
export class CartModule {}
