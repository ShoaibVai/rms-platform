export interface MenuItemCreateDto {
  category_id: string;
  slug: string;
  name_i18n: Record<string, string>;
  description_i18n?: Record<string, string>;
  image_url?: string | null;
  /** Decimal string, 2 places. */
  base_price: string;
  dietary_tags?: string[];
  allergens?: string[];
  prep_station: string;
  prep_minutes: number;
  is_active?: boolean;
}

export interface MenuItemUpdateDto {
  category_id?: string;
  slug?: string;
  name_i18n?: Record<string, string>;
  description_i18n?: Record<string, string>;
  image_url?: string | null;
  base_price?: string;
  dietary_tags?: string[];
  allergens?: string[];
  prep_station?: string;
  prep_minutes?: number;
  is_active?: boolean;
}

export interface BranchOverrideDto {
  price_override?: string | null;
  is_available: boolean;
  is_hidden: boolean;
  available_count?: number | null;
}
