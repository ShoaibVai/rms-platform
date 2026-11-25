import { Module } from '@nestjs/common';
import { CartModule } from '../cart/cart.module.js';
import { MenuModule } from '../menu/menu.module.js';
import { OrderingModule } from '../ordering/ordering.module.js';
import { InternalCartService } from './internal-cart.service.js';
import { InternalController } from './internal.controller.js';

@Module({
  imports: [MenuModule, OrderingModule, CartModule],
  controllers: [InternalController],
  providers: [InternalCartService],
})
export class InternalModule {}
