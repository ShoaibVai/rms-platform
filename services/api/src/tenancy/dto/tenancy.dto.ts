import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { MONEY_PATTERN, LOCALES } from '@rms/shared-types';

export class BranchCreateDto {
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  code!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsIn([...LOCALES])
  locale?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  timezone?: string;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  tax_rate?: string;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  service_charge_rate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  voice_persona_name?: string | null;

  @IsOptional()
  @IsUrl()
  voice_persona_avatar_url?: string | null;

  @IsOptional()
  @IsObject()
  voice_config?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  address?: Record<string, unknown>;
}

export class BranchUpdateDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  code?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @IsIn([...LOCALES])
  locale?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  timezone?: string;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  tax_rate?: string;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  service_charge_rate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  voice_persona_name?: string | null;

  @IsOptional()
  @IsUrl()
  voice_persona_avatar_url?: string | null;

  @IsOptional()
  @IsObject()
  voice_config?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  address?: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}
