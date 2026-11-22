import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  Min,
  IsUUID,
} from 'class-validator';
import { MONEY_PATTERN, PREP_STATIONS } from '@rms/shared-types';

export class MenuItemCreateDto {
  @IsUUID()
  category_id!: string;

  @IsString()
  @MaxLength(120)
  slug!: string;

  @IsObject()
  name_i18n!: Record<string, string>;

  @IsOptional()
  @IsObject()
  description_i18n?: Record<string, string>;

  @IsOptional()
  @IsUrl()
  image_url?: string | null;

  @Matches(MONEY_PATTERN)
  base_price!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  dietary_tags?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allergens?: string[];

  @IsIn([...PREP_STATIONS])
  prep_station!: string;

  @IsInt()
  @Min(0)
  prep_minutes!: number;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class MenuItemUpdateDto {
  @IsOptional()
  @IsUUID()
  category_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  slug?: string;

  @IsOptional()
  @IsObject()
  name_i18n?: Record<string, string>;

  @IsOptional()
  @IsObject()
  description_i18n?: Record<string, string>;

  @IsOptional()
  @IsUrl()
  image_url?: string | null;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  base_price?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  dietary_tags?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allergens?: string[];

  @IsOptional()
  @IsIn([...PREP_STATIONS])
  prep_station?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  prep_minutes?: number;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class BranchOverrideDto {
  @IsOptional()
  @Matches(MONEY_PATTERN)
  price_override?: string | null;

  @IsBoolean()
  is_available!: boolean;

  @IsBoolean()
  is_hidden!: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  available_count?: number | null;
}
