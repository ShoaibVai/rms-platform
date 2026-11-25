export interface InventoryAdjustDto {
  ingredient_id: string;
  /** Signed decimal with up to 3 places. */
  delta: string;
  reason: string;
}

export interface InventoryWasteDto {
  ingredient_id: string;
  /** Positive decimal with up to 3 places. */
  qty: string;
  reason: string;
}

export interface InventoryListQueryDto {
  low?: boolean;
}
