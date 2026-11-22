import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Surface } from '../auth/decorators/surface.decorator.js';
import {
  CartAddItemDto,
  CartCheckoutDto,
  CartFiltersDto,
  CartPatchItemDto,
  CartSessionDto,
  InternalHumanHelpDto,
} from './dto/internal.dto.js';
import { InternalCartService } from './internal-cart.service.js';

class SearchQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  q!: string;
}

/**
 * Internal surface (docs/contracts/01-rest-api.md §4). Service-token only; never
 * proxied publicly. Called by voice-gateway and workers, which hold no DB access.
 */
@Controller('i')
@Surface('internal')
export class InternalController {
  constructor(private readonly cart: InternalCartService) {}

  @Get('cart')
  async getCart(
    @Query('guest_session_id', new ParseUUIDPipe()) sessionId: string,
  ): Promise<unknown> {
    return this.cart.getCart(sessionId);
  }

  @Post('cart/items')
  @HttpCode(201)
  async addItem(@Body() dto: CartAddItemDto): Promise<unknown> {
    return this.cart.addItem(dto);
  }

  @Patch('cart/items/:lineId')
  async patchItem(
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body() dto: CartPatchItemDto,
  ): Promise<unknown> {
    return this.cart.patchItem(lineId, dto);
  }

  @Delete('cart/items/:lineId')
  async removeItem(
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Query('guest_session_id', new ParseUUIDPipe()) sessionId: string,
  ): Promise<unknown> {
    return this.cart.removeItem(lineId, sessionId);
  }

  @Post('cart/filters')
  async setFilters(@Body() dto: CartFiltersDto): Promise<unknown> {
    return this.cart.setFilters(dto);
  }

  @Get('menu/search')
  async search(
    @Query('guest_session_id', new ParseUUIDPipe()) sessionId: string,
    @Query() query: SearchQueryDto,
  ): Promise<unknown> {
    return this.cart.search(sessionId, query.q);
  }

  @Get('menu/suggestions')
  async suggestions(
    @Query('guest_session_id', new ParseUUIDPipe()) sessionId: string,
  ): Promise<unknown> {
    return this.cart.suggestions(sessionId);
  }

  @Get('menu/items/:id')
  async item(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('guest_session_id', new ParseUUIDPipe()) sessionId: string,
  ): Promise<unknown> {
    return this.cart.itemDetail(sessionId, id);
  }

  @Post('human-help')
  @HttpCode(201)
  async humanHelp(@Body() dto: InternalHumanHelpDto): Promise<unknown> {
    return this.cart.humanHelp(dto);
  }

  @Post('cart/checkout')
  @HttpCode(201)
  async checkout(@Body() dto: CartCheckoutDto): Promise<unknown> {
    return this.cart.checkout(dto);
  }

  /** Keeps the session-scoped contract explicit for the gateway. */
  @Get('cart/session')
  async session(@Query() dto: CartSessionDto): Promise<unknown> {
    return this.cart.resolveSession(dto.guest_session_id);
  }
}
