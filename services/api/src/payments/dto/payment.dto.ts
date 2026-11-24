import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MONEY_PATTERN, PAYMENT_METHODS } from '@rms/shared-types';

const QR_IMAGE_PATTERN = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;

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

/** A.2: guest claims they scanned the merchant QR and paid. */
export class QrClaimDto {
  @IsUUID()
  method_id!: string;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  amount?: string;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  tip_amount?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customer_reference?: string;
}

export class QrDecisionDto {
  @IsIn(['confirm', 'reject'])
  decision!: 'confirm' | 'reject';

  @IsOptional()
  @Matches(MONEY_PATTERN)
  amount?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class PaymentMethodInputDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @MaxLength(80)
  label!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  account_name?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  account_number?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string | null;

  @IsString()
  @MaxLength(96_000)
  @Matches(QR_IMAGE_PATTERN, {
    message: 'qr_image must be a base64 PNG/JPEG/WebP data URL',
  })
  qr_image!: string;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99)
  sort?: number;
}

export class PutPaymentMethodsDto {
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PaymentMethodInputDto)
  methods!: PaymentMethodInputDto[];
}

/** Kept for the shift reconciliation contract (`counted_cash` uses the same pattern). */
export const PAYMENT_METHOD_VALUES = PAYMENT_METHODS;
