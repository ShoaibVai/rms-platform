import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class OrderLineDto {
  /** Client line reference (cart line / offline PWA line) for `sold_out_line_ids`. */
  @IsOptional()
  @IsUUID()
  line_id?: string;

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

export class CreateOrderDto {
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

export class StaffCreateOrderDto extends CreateOrderDto {
  @IsUUID()
  table_id!: string;

  @IsIn(['waiter'])
  channel!: 'waiter';
}

export class VoidLineDto {
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class ApprovalDecisionDto {
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class HumanHelpDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
