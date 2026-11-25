export interface OrderLineDto {
  /** Client line reference (cart line / offline PWA line) for `sold_out_line_ids`. */
  line_id?: string;
  menu_item_id: string;
  qty: number;
  modifier_ids?: string[];
  notes?: string | null;
}

export interface CreateOrderDto {
  items: OrderLineDto[];
  allergy_flags?: string[];
}

export interface StaffCreateOrderDto extends CreateOrderDto {
  table_id: string;
  channel: 'waiter';
}

export interface VoidLineDto {
  reason: string;
}

export interface ApprovalDecisionDto {
  decision: 'approve' | 'reject';
  note?: string;
}

export interface HumanHelpDto {
  reason?: string;
}
