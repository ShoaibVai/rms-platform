import { Module } from '@nestjs/common';
import { MenuModule } from '../menu/menu.module.js';
import { OrderingModule } from '../ordering/ordering.module.js';
import { InternalCartService } from './internal-cart.service.js';
import { InternalController } from './internal.controller.js';

@Module({
  imports: [MenuModule, OrderingModule],
  controllers: [InternalController],
  providers: [InternalCartService],
})
export class InternalModule {}
