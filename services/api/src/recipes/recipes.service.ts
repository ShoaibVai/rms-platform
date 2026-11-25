import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  Decimal,
  eq,
  inArray,
  ingredients as ingredientsTable,
  menuItems,
  money,
  recipeItems,
  recipes,
} from '@rms/db/drizzle';
import type { Transaction } from '@rms/db/drizzle';
import { AuditService } from '../audit/audit.service.js';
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

interface MenuItemRow {
  id: string;
  slug: string;
  basePrice: string;
  nameI18n: unknown;
}

interface RecipeLineRow {
  recipeId: string;
  ingredientId: string;
  qtyPerPortion: string;
  name: string;
  unit: string;
  costPerUnit: string;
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
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx
        .select({
          id: ingredientsTable.id,
          name: ingredientsTable.name,
          unit: ingredientsTable.unit,
          costPerUnit: ingredientsTable.costPerUnit,
        })
        .from(ingredientsTable)
        .where(and(eq(ingredientsTable.orgId, orgId), eq(ingredientsTable.isActive, true)))
        .orderBy(asc(ingredientsTable.name));
      return {
        ingredients: rows.map((row) => ({
          id: row.id,
          name: row.name,
          unit: row.unit,
          cost_per_unit: new Decimal(row.costPerUnit).toFixed(4),
        })),
      };
    });
  }

  async list(orgId: string): Promise<{ recipes: RecipeView[] }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const items = await tx
        .select({
          id: menuItems.id,
          slug: menuItems.slug,
          basePrice: menuItems.basePrice,
          nameI18n: menuItems.nameI18n,
        })
        .from(menuItems)
        .where(and(eq(menuItems.orgId, orgId), eq(menuItems.isActive, true)))
        .orderBy(asc(menuItems.slug));

      const recipesByItem = await this.loadCurrentRecipes(
        tx,
        items.map((item) => item.id),
      );
      return {
        recipes: items.map((item) =>
          this.toView(
            item,
            (recipesByItem.get(item.id) ?? [])
              .slice(0, 1)
              .map((recipe) => ({ yieldPortions: recipe.yieldPortions, items: recipe.items })),
          ),
        ),
      };
    });
  }

  async put(input: {
    orgId: string;
    staffId: string;
    menuItemId: string;
    dto: PutRecipeDto;
  }): Promise<RecipeView> {
    return this.tenant.drizzleTransactionFor({ orgId: input.orgId, branchIds: [] }, async (tx) => {
      const [item] = await tx
        .select({
          id: menuItems.id,
          slug: menuItems.slug,
          basePrice: menuItems.basePrice,
          nameI18n: menuItems.nameI18n,
        })
        .from(menuItems)
        .where(
          and(
            eq(menuItems.id, input.menuItemId),
            eq(menuItems.orgId, input.orgId),
            eq(menuItems.isActive, true),
          ),
        )
        .limit(1);
      if (!item) throw notFound('Menu item not found');
      if (input.dto.items.length === 0) throw badRequest('A recipe needs at least one ingredient');

      const ingredientIds = input.dto.items.map((line) => line.ingredient_id);
      const known = await tx
        .select({ id: ingredientsTable.id })
        .from(ingredientsTable)
        .where(
          and(
            inArray(ingredientsTable.id, ingredientIds),
            eq(ingredientsTable.orgId, input.orgId),
            eq(ingredientsTable.isActive, true),
          ),
        );
      if (known.length !== new Set(ingredientIds).size) {
        throw badRequest('One or more ingredients are unknown');
      }

      await tx
        .update(recipes)
        .set({ isCurrent: false })
        .where(and(eq(recipes.menuItemId, item.id), eq(recipes.isCurrent, true)));

      const [recipe] = await tx
        .insert(recipes)
        .values({
          orgId: input.orgId,
          menuItemId: item.id,
          yieldPortions: input.dto.yield_portions ?? 1,
          isCurrent: true,
        })
        .returning({ id: recipes.id, yieldPortions: recipes.yieldPortions });
      if (!recipe) throw new Error('recipe insert returned no row');

      await tx.insert(recipeItems).values(
        input.dto.items.map((line) => ({
          recipeId: recipe.id,
          ingredientId: line.ingredient_id,
          qtyPerPortion: line.qty_per_portion,
        })),
      );

      const lines = await tx
        .select({
          recipeId: recipeItems.recipeId,
          ingredientId: recipeItems.ingredientId,
          qtyPerPortion: recipeItems.qtyPerPortion,
          name: ingredientsTable.name,
          unit: ingredientsTable.unit,
          costPerUnit: ingredientsTable.costPerUnit,
        })
        .from(recipeItems)
        .innerJoin(ingredientsTable, eq(recipeItems.ingredientId, ingredientsTable.id))
        .where(eq(recipeItems.recipeId, recipe.id));

      await this.audit.recordDrizzle(tx, {
        orgId: input.orgId,
        actorId: input.staffId,
        actorRole: 'manager',
        action: 'recipe.updated',
        entity: 'recipes',
        entityId: recipe.id,
        after: {
          menu_item_id: item.id,
          yield_portions: recipe.yieldPortions,
          lines: lines.length,
        },
      });

      return this.toView(item, [{ yieldPortions: recipe.yieldPortions, items: lines }]);
    });
  }

  private async loadCurrentRecipes(
    tx: Transaction,
    itemIds: string[],
  ): Promise<Map<string, Array<{ yieldPortions: number; items: RecipeLineRow[] }>>> {
    const result = new Map<string, Array<{ yieldPortions: number; items: RecipeLineRow[] }>>();
    if (itemIds.length === 0) return result;

    const recipeRows = await tx
      .select({
        id: recipes.id,
        menuItemId: recipes.menuItemId,
        yieldPortions: recipes.yieldPortions,
      })
      .from(recipes)
      .where(and(inArray(recipes.menuItemId, itemIds), eq(recipes.isCurrent, true)));

    const recipeIds = recipeRows.map((recipe) => recipe.id);
    const lines = recipeIds.length
      ? await tx
          .select({
            recipeId: recipeItems.recipeId,
            ingredientId: recipeItems.ingredientId,
            qtyPerPortion: recipeItems.qtyPerPortion,
            name: ingredientsTable.name,
            unit: ingredientsTable.unit,
            costPerUnit: ingredientsTable.costPerUnit,
          })
          .from(recipeItems)
          .innerJoin(ingredientsTable, eq(recipeItems.ingredientId, ingredientsTable.id))
          .where(inArray(recipeItems.recipeId, recipeIds))
      : [];

    for (const recipe of recipeRows) {
      const bag = result.get(recipe.menuItemId) ?? [];
      bag.push({
        yieldPortions: recipe.yieldPortions,
        items: lines.filter((line) => line.recipeId === recipe.id),
      });
      result.set(recipe.menuItemId, bag);
    }
    return result;
  }

  private toView(
    row: MenuItemRow,
    recipeRows: Array<{ yieldPortions: number; items: RecipeLineRow[] }>,
  ): RecipeView {
    const recipe = recipeRows[0];
    const lines: RecipeLine[] = (recipe?.items ?? []).map((line) => ({
      ingredient_id: line.ingredientId,
      name: line.name,
      unit: line.unit,
      qty_per_portion: new Decimal(line.qtyPerPortion).toFixed(4),
      cost_per_unit: new Decimal(line.costPerUnit).toFixed(4),
    }));
    const totalCost = lines.reduce(
      (sum, line) => sum.add(new Decimal(line.qty_per_portion).mul(line.cost_per_unit)),
      new Decimal(0),
    );
    const portions = recipe?.yieldPortions ?? 1;
    const plateCost = totalCost.div(portions);
    const basePrice = new Decimal(row.basePrice);
    const margin = basePrice.sub(plateCost);
    const foodCostPct = basePrice.gt(0) ? Number(plateCost.div(basePrice).mul(100).toFixed(2)) : 0;
    const name =
      typeof row.nameI18n === 'object' && row.nameI18n !== null && 'en' in row.nameI18n
        ? String((row.nameI18n as { en?: unknown }).en ?? row.slug)
        : row.slug;
    return {
      menu_item_id: row.id,
      name,
      base_price: money(basePrice),
      yield_portions: portions,
      plate_cost: money(plateCost),
      margin: money(margin),
      food_cost_pct: foodCostPct,
      items: lines,
    };
  }
}
