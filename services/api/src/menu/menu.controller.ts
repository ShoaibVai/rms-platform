import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { IsUUID } from 'class-validator';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import { BranchOverrideDto, MenuItemCreateDto, MenuItemUpdateDto } from './dto/menu.dto.js';
import { MenuService } from './menu.service.js';

class PublishMenuDto {
  @IsUUID()
  branch_id!: string;
}

/** Guest menu (SCR-02, CUS-10/12/14). Cacheable by ETag on `menu_version`. */
@Controller('g')
@Surface('guest')
export class MenuController {
  constructor(private readonly menu: MenuService) {}

  @Get('menu')
  async getMenu(
    @CurrentActor() actor: Actor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    const menu = await this.menu.getMenu(actor.orgId, actor.branchId);

    response.setHeader('ETag', menu.etag);
    response.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    if (request.headers['if-none-match'] === menu.etag) {
      response.status(304);
      return undefined;
    }
    return menu;
  }

  @Get('menu/items/:id')
  async getItem(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.menu.getItem(id, actor.orgId, actor.branchId);
  }

  @Get('menu/suggestions')
  async suggestions(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'guest') throw forbidden('Guest route');
    return this.menu.getSuggestions(actor.orgId, actor.branchId);
  }
}

/**
 * Admin menu (MGT-16). Catalog is org-scoped; overrides and publishing are
 * branch-scoped (ADR-004).
 */
@Controller('a')
@Surface('admin')
export class AdminMenuController {
  constructor(private readonly menu: MenuService) {}

  @Get('menu/items')
  @RequirePermissions('menu.publish')
  async list(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.menu.listItems(actor.orgId);
  }

  @Post('menu/items')
  @RequirePermissions('menu.publish')
  async create(@Body() dto: MenuItemCreateDto, @CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.menu.createItem(actor.orgId, dto, actor.staffId);
  }

  @Patch('menu/items/:id')
  @RequirePermissions('menu.publish')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: MenuItemUpdateDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.menu.updateItem(id, actor.orgId, dto, actor.staffId);
  }

  @Post('menu/publish')
  @RequirePermissions('menu.publish')
  async publish(@Body() dto: PublishMenuDto, @CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    this.menu.assertBranchScope(dto.branch_id, actor.branchIds);
    return this.menu.publish(dto.branch_id, actor.orgId, actor.staffId);
  }

  /** Price / availability (86) override for one branch. */
  @Put('branches/:id/overrides/:itemId')
  @RequirePermissions('menu.overrides')
  async override(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() dto: BranchOverrideDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    this.menu.assertBranchScope(branchId, actor.branchIds);
    return this.menu.putOverride(branchId, itemId, actor.orgId, dto, actor.staffId);
  }

  /** Staff-side search for the order screen; same effective-menu rules as the guest. */
  @Get('branches/:id/menu')
  @RequirePermissions('orders.create')
  async branchMenu(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: Actor,
    @Query('locale') _locale: string | undefined,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    this.menu.assertBranchScope(branchId, actor.branchIds);
    return this.menu.getMenu(actor.orgId, branchId);
  }

  /** OPS-01/05: staff order screen needs the same modifier groups the guest sees. */
  @Get('branches/:id/menu/items/:itemId')
  @RequirePermissions('orders.create')
  async branchMenuItem(
    @Param('id', new ParseUUIDPipe()) branchId: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    this.menu.assertBranchScope(branchId, actor.branchIds);
    return this.menu.getItem(itemId, actor.orgId, branchId);
  }
}
