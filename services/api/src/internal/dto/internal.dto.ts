import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { OrderLineDto } from '../../ordering/dto/order.dto.js';

export class CartSessionDto {
  @IsUUID()
  guest_session_id!: string;
}

export class CartAddItemDto extends CartSessionDto {
  @IsUUID()
  menu_item_id!: string;

  @IsInt()
  @Min(1)
  qty!: number;

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  modifier_ids?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class CartPatchItemDto extends CartSessionDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  qty?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class CartFiltersDto extends CartSessionDto {
  @IsObject()
  filters!: Record<string, unknown>;
}

export class CartCheckoutDto extends CartSessionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => OrderLineDto)
  items!: OrderLineDto[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allergy_flags?: string[];
}

export class InternalHumanHelpDto extends CartSessionDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
