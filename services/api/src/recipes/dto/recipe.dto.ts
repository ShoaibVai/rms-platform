export interface RecipeItemDto {
  ingredient_id: string;
  /** Positive decimal with up to 4 places. */
  qty_per_portion: string;
}

export interface PutRecipeDto {
  yield_portions?: number;
  items: RecipeItemDto[];
}
