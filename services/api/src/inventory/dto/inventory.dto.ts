import { Type } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

const QTY_PATTERN = /^-?\d+(\.\d{1,3})?$/;

export class InventoryAdjustDto {
  @IsUUID()
  ingredient_id!: string;

  @Matches(QTY_PATTERN, { message: 'delta must be a decimal with up to 3 places' })
  delta!: string;

  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class InventoryWasteDto {
  @IsUUID()
  ingredient_id!: string;

  @Matches(/^\d+(\.\d{1,3})?$/, { message: 'qty must be a positive decimal' })
  qty!: string;

  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class InventoryListQueryDto {
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  low?: boolean;
}
