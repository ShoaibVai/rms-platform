/**
 * Staff + KDS surface (/s) — docs/contracts/01-rest-api.md §2.
 */
import { z } from 'zod';
import { isoDateTimeSchema, moneySchema, uuidSchema } from './primitives.js';
import {
  orderChannelSchema,
  orderItemStatusSchema,
  prepStationSchema,
  printJobKindSchema,
  printJobStatusSchema,
  tableStatusSchema,
} from './events.js';
import { createOrderResponseSchema, orderLineInputSchema } from './rest.js';

export const staffCreateOrderRequestSchema = z.object({
  table_id: uuidSchema,
  channel: z.literal('waiter'),
  items: z.array(orderLineInputSchema).min(1),
  allergy_flags: z.array(z.string()).default([]),
});
export type StaffCreateOrderRequest = z.infer<typeof staffCreateOrderRequestSchema>;

export const staffCreateOrderResponseSchema = createOrderResponseSchema;
export type StaffCreateOrderResponse = z.infer<typeof staffCreateOrderResponseSchema>;

export const fireOrderResponseSchema = z.object({
  order_id: uuidSchema,
  fired_at: isoDateTimeSchema,
  lines: z.array(
    z.object({
      line_id: uuidSchema,
      station: prepStationSchema,
    }),
  ),
});
export type FireOrderResponse = z.infer<typeof fireOrderResponseSchema>;

export const voidLineRequestSchema = z.object({
  reason: z.string().min(1).max(500),
});
export type VoidLineRequest = z.infer<typeof voidLineRequestSchema>;

export const voidLineResponseSchema = z.object({
  line_id: uuidSchema,
  status: z.enum(['voided', 'pending_approval']),
  approval_id: uuidSchema.nullable(),
});
export type VoidLineResponse = z.infer<typeof voidLineResponseSchema>;

// ---- Manager approvals (OPS-04/06) ----------------------------------------
export const approvalActionSchema = z.enum([
  'void_item',
  'comp_item',
  'void_order',
  'discount',
  'reprint',
]);
export type ApprovalAction = z.infer<typeof approvalActionSchema>;

export const approvalSchema = z.object({
  id: uuidSchema,
  branch_id: uuidSchema,
  order_id: uuidSchema,
  requested_by: uuidSchema,
  approved_by: uuidSchema.nullable(),
  action: approvalActionSchema,
  payload: z.record(z.unknown()),
  status: z.enum(['pending', 'approved', 'rejected']),
  created_at: isoDateTimeSchema,
  decided_at: isoDateTimeSchema.nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const approvalDecisionRequestSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().max(500).optional(),
});
export type ApprovalDecisionRequest = z.infer<typeof approvalDecisionRequestSchema>;

// ---- KDS (OPS-02/03) -------------------------------------------------------
export const kdsTicketItemSchema = z.object({
  line_id: uuidSchema,
  name: z.string(),
  qty: z.number().int().positive(),
  station: prepStationSchema,
  notes: z.string().nullable(),
  allergy_callout: z.string().nullable(),
  status: orderItemStatusSchema,
});
export type KdsTicketItem = z.infer<typeof kdsTicketItemSchema>;

export const kdsTicketSchema = z.object({
  order_id: uuidSchema,
  order_no: z.string(),
  table_label: z.string(),
  channel: orderChannelSchema,
  fired_at: isoDateTimeSchema.nullable(),
  items: z.array(kdsTicketItemSchema),
  allergy_flags: z.array(z.string()).default([]),
});
export type KdsTicket = z.infer<typeof kdsTicketSchema>;

export const kdsTicketsResponseSchema = z.object({
  tickets: z.array(kdsTicketSchema),
  snapshot_at: isoDateTimeSchema,
});
export type KdsTicketsResponse = z.infer<typeof kdsTicketsResponseSchema>;

export const kdsBumpResponseSchema = z.object({
  line_id: uuidSchema,
  order_id: uuidSchema,
  status: z.literal('ready'),
  order_ready: z.boolean(),
});
export type KdsBumpResponse = z.infer<typeof kdsBumpResponseSchema>;

export const kdsRecallRequestSchema = z.object({
  line_ids: z.array(uuidSchema).min(1),
});
export type KdsRecallRequest = z.infer<typeof kdsRecallRequestSchema>;

export const kdsReprintResponseSchema = z.object({
  order_id: uuidSchema,
  status: z.enum(['queued', 'printed', 'failed']),
  /** `print_jobs.id` (ADR-014). Replaces the former random `print_log_id`. */
  print_job_id: uuidSchema,
});
export type KdsReprintResponse = z.infer<typeof kdsReprintResponseSchema>;

/** OPS-09 / UI-25 print ledger row (ADR-014). The worker owns the transitions. */
export const printJobSchema = z.object({
  id: uuidSchema,
  branch_id: uuidSchema,
  order_id: uuidSchema.nullable(),
  kind: printJobKindSchema,
  station: prepStationSchema.nullable(),
  status: printJobStatusSchema,
  attempts: z.number().int().nonnegative(),
  printer_target: z.string().nullable(),
  requested_by: uuidSchema.nullable(),
  last_error: z.string().nullable(),
  created_at: isoDateTimeSchema,
  printed_at: isoDateTimeSchema.nullable(),
});
export type PrintJob = z.infer<typeof printJobSchema>;

export const printJobsResponseSchema = z.object({
  branch_id: uuidSchema,
  jobs: z.array(printJobSchema),
});
export type PrintJobsResponse = z.infer<typeof printJobsResponseSchema>;

// ---- Floor, tables, shifts (MGT-04, OPS-08) -------------------------------
export const floorTableSchema = z.object({
  id: uuidSchema,
  zone_id: uuidSchema.nullable(),
  label: z.string(),
  seats: z.number().int().positive(),
  shape: z.enum(['square', 'round', 'rect']),
  x: z.number().int(),
  y: z.number().int(),
  status: tableStatusSchema,
  open_order_id: uuidSchema.nullable(),
});
export type FloorTable = z.infer<typeof floorTableSchema>;

export const floorZoneSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  sort: z.number().int(),
  tables: z.array(floorTableSchema),
});
export type FloorZone = z.infer<typeof floorZoneSchema>;

export const floorResponseSchema = z.object({
  branch_id: uuidSchema,
  zones: z.array(floorZoneSchema),
});
export type FloorResponse = z.infer<typeof floorResponseSchema>;

export const tablePatchRequestSchema = z.object({
  status: tableStatusSchema,
});
export type TablePatchRequest = z.infer<typeof tablePatchRequestSchema>;

export const shiftSchema = z.object({
  id: uuidSchema,
  branch_id: uuidSchema,
  staff_id: uuidSchema,
  opened_at: isoDateTimeSchema,
  closed_at: isoDateTimeSchema.nullable(),
  opening_float: moneySchema,
  counted_cash: moneySchema.nullable(),
  expected_cash: moneySchema.nullable(),
  cash_variance: moneySchema.nullable(),
  status: z.enum(['open', 'closed']),
});
export type Shift = z.infer<typeof shiftSchema>;

export const closeShiftRequestSchema = z.object({
  counted_cash: moneySchema,
});
export type CloseShiftRequest = z.infer<typeof closeShiftRequestSchema>;

export const closeShiftResponseSchema = shiftSchema.extend({
  variance: moneySchema,
});
export type CloseShiftResponse = z.infer<typeof closeShiftResponseSchema>;

// ---- Merchant QR settlement (A.2, CUS-04) ---------------------------------
export const pendingQrPaymentSchema = z.object({
  payment_id: uuidSchema,
  order_id: uuidSchema,
  order_no: z.string(),
  table_label: z.string().nullable(),
  amount: moneySchema,
  tip_amount: moneySchema,
  customer_reference: z.string().nullable(),
  claimed_at: isoDateTimeSchema,
});
export type PendingQrPayment = z.infer<typeof pendingQrPaymentSchema>;

export const pendingQrPaymentsResponseSchema = z.object({
  payments: z.array(pendingQrPaymentSchema),
});
export type PendingQrPaymentsResponse = z.infer<typeof pendingQrPaymentsResponseSchema>;

export const qrPaymentDecisionRequestSchema = z.object({
  decision: z.enum(['confirm', 'reject']),
  /** Staff may confirm the amount actually received; defaults to the claim. */
  amount: moneySchema.optional(),
  note: z.string().max(500).optional(),
});
export type QrPaymentDecisionRequest = z.infer<typeof qrPaymentDecisionRequestSchema>;

export const qrPaymentDecisionResponseSchema = z.object({
  payment_id: uuidSchema,
  status: z.enum(['captured', 'failed']),
  order_closed: z.boolean(),
});
export type QrPaymentDecisionResponse = z.infer<typeof qrPaymentDecisionResponseSchema>;
