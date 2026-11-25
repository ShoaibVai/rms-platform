export interface BranchCreateDto {
  code: string;
  name: string;
  locale?: string;
  timezone?: string;
  /** Decimal string, 2 places. */
  tax_rate?: string;
  service_charge_rate?: string;
  voice_persona_name?: string | null;
  voice_persona_avatar_url?: string | null;
  voice_config?: Record<string, unknown>;
  address?: Record<string, unknown>;
}

export interface BranchUpdateDto {
  code?: string;
  name?: string;
  locale?: string;
  timezone?: string;
  tax_rate?: string;
  service_charge_rate?: string;
  voice_persona_name?: string | null;
  voice_persona_avatar_url?: string | null;
  voice_config?: Record<string, unknown>;
  address?: Record<string, unknown>;
  is_active?: boolean;
}
