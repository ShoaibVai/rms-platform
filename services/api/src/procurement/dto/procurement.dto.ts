import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

const QTY3 = /^\d+(\.\d{1,3})?$/;
const MONEY4 = /^\d+(\.\d{1,4})?$/;

export class PurchaseOrderItemDto {
  @IsUUID()
  ingredient_id!: string;

  @Matches(QTY3)
  qty_ordered!: string;

  @Matches(MONEY4)
  unit_cost!: string;
}

export class CreatePurchaseOrderDto {
  @IsUUID()
  supplier_id!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PurchaseOrderItemDto)
  items!: PurchaseOrderItemDto[];
}

export class ReceiveItemDto {
  @IsUUID()
  ingredient_id!: string;

  @Matches(QTY3)
  qty_received!: string;
}

export class ReceivePurchaseOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReceiveItemDto)
  items!: ReceiveItemDto[];
}

export class CreateSupplierDto {
  @IsString()
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  contact_name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;
}
