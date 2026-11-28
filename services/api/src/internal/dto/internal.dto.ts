export interface CartSessionDto {
  guest_session_id: string;
}

export interface CartAddItemDto extends CartSessionDto {
  menu_item_id: string;
  qty: number;
  modifier_ids?: string[];
  notes?: string | null;
}

export interface CartPatchItemDto extends CartSessionDto {
  qty?: number;
  notes?: string | null;
}

export interface CartFiltersDto extends CartSessionDto {
  filters: Record<string, unknown>;
}

export interface CartCheckoutDto extends CartSessionDto {
  /** ADR-013 §5 optimistic-concurrency token; items come from the draft. */
  cart_version: number;
}

export interface InternalHumanHelpDto extends CartSessionDto {
  reason?: string;
}
