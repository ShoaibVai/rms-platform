import { Injectable } from '@nestjs/common';
import { Prisma as PrismaNs } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { money } from '../platform/money.js';
import { badRequest, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import type { PutRecipeDto } from './dto/recipe.dto.js';

interface RecipeLine {
  ingredient_id: string;
  name: string;
  unit: string;
  qty_per_portion: string;
  cost_per_unit: string;
}

interface RecipeView {
  menu_item_id: string;
  name: string;
  base_price: string;
  yield_portions: number;
  plate_cost: string;
  margin: string;
  food_cost_pct: number;
  items: RecipeLine[];
}

/** MGT-03 / UI-34: recipes, plate cost and margin. */
@Injectable()
export class RecipesService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  async ingredients(orgId: string): Promise<{
    ingredients: Array<{ id: string; name: string; unit: string; cost_per_unit: string }>;
  }> {
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.ingredient.findMany({
        where: { orgId, isActive: true },
        orderBy: { name: 'asc' },
      });
      return {
        ingredients: rows.map((row) => ({
          id: row.id,
          name: row.name,
          unit: row.unit,
          cost_per_unit: row.costPerUnit.toFixed(4),
        })),
      };
    });
  }

  async list(orgId: string): Promise<{ recipes: RecipeView[] }> {
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const items = await tx.menuItem.findMany({
        where: { orgId, isActive: true },
        orderBy: { slug: 'asc' },
        include: {
          recipes: {
            where: { isCurrent: true },
            take: 1,
            include: { items: { include: { ingredient: true } } },
          },
        },
      });
      return {
        recipes: items.map((item) => this.toView(item)),
      };
    });
  }

  async put(input: {
    orgId: string;
    staffId: string;
    menuItemId: string;
    dto: PutRecipeDto;
  }): Promise<RecipeView> {
    return this.tenant.transactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const item = await tx.menuItem.findFirst({
        where: { id: input.menuItemId, orgId: input.orgId, isActive: true },
        include: { recipes: { where: { isCurrent: true }, select: { id: true } } },
      });
      if (!item) throw notFound('Menu item not found');
      if (input.dto.items.length === 0) throw badRequest('A recipe needs at least one ingredient');

      const ingredientIds = input.dto.items.map((line) => line.ingredient_id);
      const ingredients = await tx.ingredient.findMany({
        where: { id: { in: ingredientIds }, orgId: input.orgId, isActive: true },
      });
      if (ingredients.length !== new Set(ingredientIds).size) {
        throw badRequest('One or more ingredients are unknown');
      }

      for (const current of item.recipes) {
        await tx.recipe.update({ where: { id: current.id }, data: { isCurrent: false } });
      }

      const recipe = await tx.recipe.create({
        data: {
          orgId: input.orgId,
          menuItemId: item.id,
          yieldPortions: input.dto.yield_portions ?? 1,
          isCurrent: true,
          items: {
            create: input.dto.items.map((line) => ({
              ingredientId: line.ingredient_id,
              qtyPerPortion: new PrismaNs.Decimal(line.qty_per_portion),
            })),
          },
        },
        include: { items: { include: { ingredient: true } } },
      });

      await this.audit.record(tx, {
        orgId: input.orgId,
        actorId: input.staffId,
        actorRole: 'manager',
        action: 'recipe.updated',
        entity: 'recipes',
        entityId: recipe.id,
        after: {
          menu_item_id: item.id,
          yield_portions: recipe.yieldPortions,
          lines: recipe.items.length,
        },
      });

      return this.toView({
        id: item.id,
        slug: item.slug,
        basePrice: item.basePrice,
        nameI18n: item.nameI18n,
        recipes: [recipe],
      });
    });
  }

  private toView(row: {
    id: string;
    slug: string;
    basePrice: PrismaNs.Decimal;
    nameI18n: unknown;
    recipes: Array<{
      yieldPortions: number;
      items: Array<{
        ingredientId: string;
        qtyPerPortion: PrismaNs.Decimal;
        ingredient: { name: string; unit: string; costPerUnit: PrismaNs.Decimal };
      }>;
    }>;
  }): RecipeView {
    const recipe = row.recipes[0];
    const lines: RecipeLine[] = (recipe?.items ?? []).map((line) => ({
      ingredient_id: line.ingredientId,
      name: line.ingredient.name,
      unit: line.ingredient.unit,
      qty_per_portion: line.qtyPerPortion.toFixed(4),
      cost_per_unit: line.ingredient.costPerUnit.toFixed(4),
    }));
    const totalCost = lines.reduce(
      (sum, line) => sum.add(new PrismaNs.Decimal(line.qty_per_portion).mul(line.cost_per_unit)),
      new PrismaNs.Decimal(0),
    );
    const portions = recipe?.yieldPortions ?? 1;
    const plateCost = totalCost.div(portions);
    const margin = row.basePrice.sub(plateCost);
    const foodCostPct = row.basePrice.gt(0)
      ? Number(plateCost.div(row.basePrice).mul(100).toFixed(2))
      : 0;
    const name =
      typeof row.nameI18n === 'object' && row.nameI18n !== null && 'en' in row.nameI18n
        ? String((row.nameI18n as { en?: unknown }).en ?? row.slug)
        : row.slug;
    return {
      menu_item_id: row.id,
      name,
      base_price: money(row.basePrice),
      yield_portions: portions,
      plate_cost: money(plateCost),
      margin: money(margin),
      food_cost_pct: foodCostPct,
      items: lines,
    };
  }
}
