export interface PurchaseOrderItemDto {
  ingredient_id: string;
  qty_ordered: string;
  unit_cost: string;
}

export interface CreatePurchaseOrderDto {
  supplier_id: string;
  items: PurchaseOrderItemDto[];
}

export interface ReceiveItemDto {
  ingredient_id: string;
  qty_received: string;
}

export interface ReceivePurchaseOrderDto {
  items: ReceiveItemDto[];
}

export interface CreateSupplierDto {
  name: string;
  contact_name?: string;
  phone?: string;
}
