import { IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength } from 'class-validator';

export class GuestListQueryDto {
  @IsOptional()
  @IsIn(['new', 'regular', 'lapsed', 'vip'])
  segment?: 'new' | 'regular' | 'lapsed' | 'vip';

  @IsOptional()
  @IsInt()
  limit?: number;

  @IsOptional()
  @IsString()
  cursor?: string;
}

export class GuestUpdateDto {
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  notes?: string | null;

  @IsOptional()
  @IsIn(['new', 'regular', 'lapsed', 'vip'])
  segment?: 'new' | 'regular' | 'lapsed' | 'vip';

  @IsOptional()
  @IsBoolean()
  consent_contact?: boolean;
}

export class LoyaltyAdjustDto {
  @IsInt()
  delta!: number;

  @IsString()
  @MaxLength(300)
  reason!: string;
}
