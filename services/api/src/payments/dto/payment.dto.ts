import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MONEY_PATTERN, PAYMENT_METHODS } from '@rms/shared-types';

export class PaymentInitDto {
  @IsIn(['card', 'upi_qr', 'wallet'])
  method!: 'card' | 'upi_qr' | 'wallet';

  @IsOptional()
  split?: boolean;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  tip_amount?: string;
}

export class BillSplitPartDto {
  @IsString()
  @MaxLength(80)
  label!: string;

  @Matches(MONEY_PATTERN)
  amount!: string;

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  item_line_ids?: string[];
}

export class PaymentSplitDto {
  @IsArray()
  @ArrayMinSize(2)
  @ValidateNested({ each: true })
  @Type(() => BillSplitPartDto)
  parts!: BillSplitPartDto[];
}

export class CashClaimDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class TipDto {
  @IsUUID()
  payment_id!: string;

  @Matches(MONEY_PATTERN)
  amount!: string;
}

export class CashCollectedDto {
  @Matches(MONEY_PATTERN)
  amount!: string;
}

/** Kept for the shift reconciliation contract (`counted_cash` uses the same pattern). */
export const PAYMENT_METHOD_VALUES = PAYMENT_METHODS;
