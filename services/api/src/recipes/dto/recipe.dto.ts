import { Type } from 'class-transformer';
import { IsArray, IsInt, IsOptional, IsUUID, Matches, Min, ValidateNested } from 'class-validator';

const QTY4 = /^\d+(\.\d{1,4})?$/;

export class RecipeItemDto {
  @IsUUID()
  ingredient_id!: string;

  @Matches(QTY4, { message: 'qty_per_portion must have up to 4 decimal places' })
  qty_per_portion!: string;
}

export class PutRecipeDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  yield_portions?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RecipeItemDto)
  items!: RecipeItemDto[];
}
