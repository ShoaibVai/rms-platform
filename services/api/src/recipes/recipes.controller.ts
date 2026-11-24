import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { CurrentActor } from '../auth/decorators/current-actor.decorator.js';
import { RequirePermissions } from '../auth/decorators/permissions.decorator.js';
import { Surface } from '../auth/decorators/surface.decorator.js';
import type { Actor } from '../platform/request-context.js';
import { forbidden } from '../platform/problems.js';
import { PutRecipeDto } from './dto/recipe.dto.js';
import { RecipesService } from './recipes.service.js';

/** MGT-03 / SCR-13 / UI-34: recipe costing. */
@Controller('a')
@Surface('admin')
export class RecipesController {
  constructor(private readonly recipes: RecipesService) {}

  @Get('recipes')
  @RequirePermissions('menu.publish')
  async list(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.recipes.list(actor.orgId);
  }

  @Get('recipes/ingredients')
  @RequirePermissions('menu.publish')
  async ingredients(@CurrentActor() actor: Actor): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.recipes.ingredients(actor.orgId);
  }

  @Put('recipes/:itemId')
  @RequirePermissions('menu.publish')
  @HttpCode(200)
  async put(
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() dto: PutRecipeDto,
    @CurrentActor() actor: Actor,
  ): Promise<unknown> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return this.recipes.put({
      orgId: actor.orgId,
      staffId: actor.staffId,
      menuItemId: itemId,
      dto,
    });
  }
}
