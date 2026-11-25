/**
 * Admin surface (/a) — docs/contracts/01-rest-api.md §3.
 * The API doc names representative endpoints; these schemas capture the fields
 * the data model and UI contracts already define. Expand here before adding a
 * controller, never in an app-local type.
 */
import { z } from 'zod';
import {
  currencySchema,
  i18nTextSchema,
  isoDateTimeSchema,
  localeSchema,
  moneySchema,
  paginationQuerySchema,
  quantitySchema,
  uuidSchema,
} from './primitives.js';
import { paymentMethodSchema, prepStationSchema, tableStatusSchema } from './events.js';
import { permissionKeySchema, roleKeySchema } from './permissions.js';
import { floorResponseSchema, shiftSchema } from './rest-staff.js';

const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const timeStringSchema = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, 'expected HH:MM or HH:MM:SS');

// ---- Branches (MGT-10) -----------------------------------------------------
export const branchSchema = z.object({
  id: uuidSchema,
  org_id: uuidSchema,
  code: z.string(),
  name: z.string(),
  locale: localeSchema,
  timezone: z.string(),
  tax_rate: moneySchema,
  service_charge_rate: moneySchema,
  voice_persona_name: z.string().nullable(),
  voice_persona_avatar_url: z.string().url().nullable(),
  voice_config: z.record(z.unknown()),
  menu_version: z.number().int().positive(),
  address: z.record(z.unknown()),
  is_active: z.boolean(),
});
export type Branch = z.infer<typeof branchSchema>;

export const branchCreateRequestSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  locale: localeSchema.optional(),
  timezone: z.string().optional(),
  tax_rate: moneySchema.optional(),
  service_charge_rate: moneySchema.optional(),
  voice_persona_name: z.string().nullable().optional(),
  voice_persona_avatar_url: z.string().url().nullable().optional(),
  voice_config: z.record(z.unknown()).optional(),
  address: z.record(z.unknown()).optional(),
});
export type BranchCreateRequest = z.infer<typeof branchCreateRequestSchema>;

export const branchUpdateRequestSchema = branchCreateRequestSchema.partial();
export type BranchUpdateRequest = z.infer<typeof branchUpdateRequestSchema>;

/** Branch switching is a re-scoped token, not a re-login (UI-35). */
export const branchSwitchResponseSchema = z.object({
  session_token: z.string().min(1),
  branch_id: uuidSchema,
  expires_at: isoDateTimeSchema,
});
export type BranchSwitchResponse = z.infer<typeof branchSwitchResponseSchema>;

// ---- Menu (MGT-16) ---------------------------------------------------------
export const adminMenuItemSchema = z.object({
  id: uuidSchema,
  org_id: uuidSchema,
  category_id: uuidSchema,
  slug: z.string(),
  name_i18n: i18nTextSchema,
  description_i18n: i18nTextSchema,
  image_url: z.string().url().nullable(),
  base_price: moneySchema,
  dietary_tags: z.array(z.string()),
  allergens: z.array(z.string()),
  prep_station: prepStationSchema,
  prep_minutes: z.number().int().nonnegative(),
  is_active: z.boolean(),
});
export type AdminMenuItem = z.infer<typeof adminMenuItemSchema>;

export const menuItemCreateRequestSchema = adminMenuItemSchema.omit({
  id: true,
  org_id: true,
});
export type MenuItemCreateRequest = z.infer<typeof menuItemCreateRequestSchema>;

export const menuItemUpdateRequestSchema = menuItemCreateRequestSchema.partial();
export type MenuItemUpdateRequest = z.infer<typeof menuItemUpdateRequestSchema>;

export const branchOverrideSchema = z.object({
  branch_id: uuidSchema,
  menu_item_id: uuidSchema,
  price_override: moneySchema.nullable(),
  is_available: z.boolean(),
  is_hidden: z.boolean(),
  available_count: z.number().int().nonnegative().nullable(),
  updated_at: isoDateTimeSchema,
});
export type BranchOverride = z.infer<typeof branchOverrideSchema>;

export const putBranchOverrideRequestSchema = branchOverrideSchema.omit({
  branch_id: true,
  menu_item_id: true,
  updated_at: true,
});
export type PutBranchOverrideRequest = z.infer<typeof putBranchOverrideRequestSchema>;

export const menuPublishResponseSchema = z.object({
  branch_id: uuidSchema,
  menu_version: z.number().int().positive(),
});
export type MenuPublishResponse = z.infer<typeof menuPublishResponseSchema>;

// ---- QR builder (MGT-16, UI-31) -------------------------------------------
export const qrSheetQuerySchema = z.object({
  format: z.enum(['pdf', 'png', 'svg']).default('pdf'),
});
export type QrSheetQuery = z.infer<typeof qrSheetQuerySchema>;

export const qrSheetTableSchema = z.object({
  table_id: uuidSchema,
  label: z.string(),
  qr_url: z.string().url(),
});

export const qrSheetResponseSchema = z.object({
  branch_id: uuidSchema,
  format: z.enum(['pdf', 'png', 'svg']),
  url: z.string().url(),
  tables: z.array(qrSheetTableSchema),
});
export type QrSheetResponse = z.infer<typeof qrSheetResponseSchema>;

// ---- Payment QR builder (A.2, CUS-04) --------------------------------------
export const branchPaymentMethodSchema = z.object({
  id: uuidSchema.optional(),
  label: z.string().min(1).max(80),
  account_name: z.string().max(120).nullable().optional(),
  account_number: z.string().max(64).nullable().optional(),
  note: z.string().max(300).nullable().optional(),
  /** data:image/(png|jpeg|webp);base64,... - max 96 KB keeps the JSON body small. */
  qr_image: z
    .string()
    .min(1)
    .max(96_000)
    .refine(
      (value) => /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(value),
      'qr_image must be a base64 PNG/JPEG/WebP data URL',
    ),
  is_active: z.boolean().default(true),
  sort: z.number().int().nonnegative().default(0),
});
export type BranchPaymentMethod = z.infer<typeof branchPaymentMethodSchema>;

export const putBranchPaymentMethodsRequestSchema = z.object({
  methods: z.array(branchPaymentMethodSchema).max(10),
});
export type PutBranchPaymentMethodsRequest = z.infer<typeof putBranchPaymentMethodsRequestSchema>;

export const branchPaymentMethodsResponseSchema = z.object({
  methods: z.array(branchPaymentMethodSchema),
});
export type BranchPaymentMethodsResponse = z.infer<typeof branchPaymentMethodsResponseSchema>;

// ---- Floor plan (MGT-04) ---------------------------------------------------
export const floorPlanTableInputSchema = z.object({
  id: uuidSchema.optional(),
  zone_id: uuidSchema.optional(),
  label: z.string().min(1),
  seats: z.number().int().positive(),
  shape: z.enum(['square', 'round', 'rect']).default('square'),
  x: z.number().int(),
  y: z.number().int(),
  status: tableStatusSchema.optional(),
});
export type FloorPlanTableInput = z.infer<typeof floorPlanTableInputSchema>;

export const floorPlanZoneInputSchema = z.object({
  id: uuidSchema.optional(),
  name: z.string().min(1),
  sort: z.number().int().default(0),
  tables: z.array(floorPlanTableInputSchema),
});
export type FloorPlanZoneInput = z.infer<typeof floorPlanZoneInputSchema>;

export const putFloorPlanRequestSchema = z.object({
  zones: z.array(floorPlanZoneInputSchema),
});
export type PutFloorPlanRequest = z.infer<typeof putFloorPlanRequestSchema>;
export const putFloorPlanResponseSchema = floorResponseSchema;

// ---- Inventory (MGT-02) ----------------------------------------------------
export const inventoryLevelSchema = z.object({
  branch_id: uuidSchema,
  ingredient_id: uuidSchema,
  name: z.string(),
  unit: z.string(),
  qty_on_hand: quantitySchema,
  reorder_level: quantitySchema,
  is_low: z.boolean(),
});
export type InventoryLevel = z.infer<typeof inventoryLevelSchema>;

export const inventoryListQuerySchema = z.object({
  low: z.coerce.boolean().optional(),
});
export type InventoryListQuery = z.infer<typeof inventoryListQuerySchema>;

export const inventoryAdjustRequestSchema = z.object({
  ingredient_id: uuidSchema,
  delta: z.string().regex(/^-?\d+\.\d{3}$/),
  reason: z.string().min(1).max(500),
});
export type InventoryAdjustRequest = z.infer<typeof inventoryAdjustRequestSchema>;

export const inventoryWasteRequestSchema = z.object({
  ingredient_id: uuidSchema,
  qty: quantitySchema,
  reason: z.string().min(1).max(500),
});
export type InventoryWasteRequest = z.infer<typeof inventoryWasteRequestSchema>;

// ---- Recipes (MGT-03) ------------------------------------------------------
export const recipeItemSchema = z.object({
  ingredient_id: uuidSchema,
  qty_per_portion: z.string().regex(/^\d+\.\d{4}$/),
});
export type RecipeItem = z.infer<typeof recipeItemSchema>;

export const recipeSchema = z.object({
  id: uuidSchema,
  menu_item_id: uuidSchema,
  yield_portions: z.number().int().positive(),
  is_current: z.boolean(),
  items: z.array(recipeItemSchema),
});
export type Recipe = z.infer<typeof recipeSchema>;

export const putRecipeRequestSchema = z.object({
  yield_portions: z.number().int().positive().default(1),
  items: z.array(recipeItemSchema).min(1),
});
export type PutRecipeRequest = z.infer<typeof putRecipeRequestSchema>;

export const recipeCostResponseSchema = z.object({
  menu_item_id: uuidSchema,
  plate_cost: moneySchema,
  margin: moneySchema,
  currency: currencySchema,
});
export type RecipeCostResponse = z.infer<typeof recipeCostResponseSchema>;

// ---- Procurement (MGT-08) --------------------------------------------------
export const purchaseOrderItemInputSchema = z.object({
  ingredient_id: uuidSchema,
  qty_ordered: quantitySchema,
  unit_cost: z.string().regex(/^\d+\.\d{4}$/),
});
export type PurchaseOrderItemInput = z.infer<typeof purchaseOrderItemInputSchema>;

export const createPurchaseOrderRequestSchema = z.object({
  supplier_id: uuidSchema,
  items: z.array(purchaseOrderItemInputSchema).min(1),
});
export type CreatePurchaseOrderRequest = z.infer<typeof createPurchaseOrderRequestSchema>;

export const receivePurchaseOrderRequestSchema = z.object({
  items: z.array(
    z.object({
      ingredient_id: uuidSchema,
      qty_received: quantitySchema,
    }),
  ),
});
export type ReceivePurchaseOrderRequest = z.infer<typeof receivePurchaseOrderRequestSchema>;

export const purchaseOrderSchema = z.object({
  id: uuidSchema,
  branch_id: uuidSchema,
  supplier_id: uuidSchema,
  status: z.enum(['draft', 'sent', 'received', 'cancelled']),
  total: moneySchema,
  items: z.array(purchaseOrderItemInputSchema),
  created_at: isoDateTimeSchema,
  received_at: isoDateTimeSchema.nullable(),
});
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;

// ---- Reservations (MGT-05) -------------------------------------------------
export const reservationStatusSchema = z.enum([
  'pending',
  'confirmed',
  'seated',
  'no_show',
  'cancelled',
]);
export const reservationSourceSchema = z.enum(['qr', 'phone', 'whatsapp', 'walk_in']);

export const reservationSchema = z.object({
  id: uuidSchema,
  branch_id: uuidSchema,
  guest_id: uuidSchema.nullable(),
  table_id: uuidSchema.nullable(),
  party_size: z.number().int().positive(),
  slot: isoDateTimeSchema,
  status: reservationStatusSchema,
  source: reservationSourceSchema,
  created_at: isoDateTimeSchema,
});
export type Reservation = z.infer<typeof reservationSchema>;

export const createReservationRequestSchema = z.object({
  guest_id: uuidSchema.optional(),
  table_id: uuidSchema.optional(),
  party_size: z.number().int().positive(),
  slot: isoDateTimeSchema,
  source: reservationSourceSchema.optional(),
});
export type CreateReservationRequest = z.infer<typeof createReservationRequestSchema>;

export const updateReservationRequestSchema = z.object({
  table_id: uuidSchema.nullable().optional(),
  party_size: z.number().int().positive().optional(),
  slot: isoDateTimeSchema.optional(),
  status: reservationStatusSchema.optional(),
});
export type UpdateReservationRequest = z.infer<typeof updateReservationRequestSchema>;

// ---- Staffing (MGT-06, MGT-07, OPS-08) ------------------------------------
/** Invitation: creates the staff user and branch/role bindings in one transaction. */
export const staffInviteRequestSchema = z.object({
  email: z.string().email().max(320),
  full_name: z.string().min(1).max(160),
  phone: z.string().max(40).nullable().optional(),
  branch_ids: z.array(uuidSchema).min(1),
  role_id: uuidSchema,
});
export type StaffInviteRequest = z.infer<typeof staffInviteRequestSchema>;

export const staffInviteResponseSchema = z.object({
  staff: z.object({
    id: uuidSchema,
    email: z.string().email(),
    full_name: z.string(),
    roles: z.array(z.object({ id: uuidSchema, key: z.string() })),
  }),
  /** One-time credential; only the argon2 hash is stored. */
  temporary_password: z.string().min(12),
});
export type StaffInviteResponse = z.infer<typeof staffInviteResponseSchema>;

export const scheduleEntrySchema = z.object({
  id: uuidSchema,
  branch_id: uuidSchema,
  staff_id: uuidSchema,
  work_date: dateStringSchema,
  start_at: timeStringSchema,
  end_at: timeStringSchema,
  role_id: uuidSchema.nullable(),
});
export type ScheduleEntry = z.infer<typeof scheduleEntrySchema>;

export const putScheduleRequestSchema = z.object({
  entries: z.array(scheduleEntrySchema.omit({ id: true, branch_id: true })),
});
export type PutScheduleRequest = z.infer<typeof putScheduleRequestSchema>;

export const timeclockEntrySchema = z.object({
  id: uuidSchema,
  staff_id: uuidSchema,
  branch_id: uuidSchema,
  clock_in: isoDateTimeSchema,
  clock_out: isoDateTimeSchema.nullable(),
});
export type TimeclockEntry = z.infer<typeof timeclockEntrySchema>;

export const payrollRunRequestSchema = z.object({
  period_start: dateStringSchema,
  period_end: dateStringSchema,
});
export type PayrollRunRequest = z.infer<typeof payrollRunRequestSchema>;

export const payrollRunResponseSchema = z.object({
  job_id: uuidSchema,
  status: z.enum(['queued', 'running', 'ready', 'failed']),
  download_url: z.string().url().nullable(),
});
export type PayrollRunResponse = z.infer<typeof payrollRunResponseSchema>;

export const shiftListResponseSchema = z.object({
  shifts: z.array(shiftSchema),
});
export const tipPoolEntrySchema = z.object({
  id: uuidSchema,
  shift_id: uuidSchema,
  staff_id: uuidSchema,
  amount: moneySchema,
});
export type TipPoolEntry = z.infer<typeof tipPoolEntrySchema>;

// ---- CRM & loyalty (MGT-11/12) --------------------------------------------
export const guestSegmentSchema = z.enum(['new', 'regular', 'lapsed', 'vip']);
export const guestProfileSchema = z.object({
  id: uuidSchema,
  org_id: uuidSchema,
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  full_name: z.string().nullable(),
  segment: guestSegmentSchema,
  total_visits: z.number().int().nonnegative(),
  total_spend: moneySchema,
  last_visit_at: isoDateTimeSchema.nullable(),
  notes: z.string().nullable(),
  consent_contact: z.boolean(),
  created_at: isoDateTimeSchema,
  loyalty: z
    .object({
      points: z.number().int().nonnegative(),
      tier: z.enum(['bronze', 'silver', 'gold']),
    })
    .nullable(),
});
export type GuestProfile = z.infer<typeof guestProfileSchema>;

export const guestListQuerySchema = paginationQuerySchema.extend({
  segment: guestSegmentSchema.optional(),
});
export type GuestListQuery = z.infer<typeof guestListQuerySchema>;

// ---- Guest data rights (docs/security §5, GDPR export/delete) --------------
export const guestExportOrderLineSchema = z.object({
  line_id: uuidSchema,
  menu_item_id: uuidSchema,
  name: z.string(),
  qty: z.number().int().positive(),
  unit_price: moneySchema,
  status: z.string(),
  station: z.string(),
  notes: z.string().nullable(),
});
export type GuestExportOrderLine = z.infer<typeof guestExportOrderLineSchema>;

export const guestExportOrderSchema = z.object({
  id: uuidSchema,
  order_no: z.string(),
  branch_id: uuidSchema,
  channel: z.enum(['qr', 'waiter', 'voice']),
  status: z.string(),
  currency: currencySchema,
  subtotal: moneySchema,
  tax: moneySchema,
  service_charge: moneySchema,
  discount: moneySchema,
  total: moneySchema,
  allergy_flags: z.array(z.string()),
  placed_at: isoDateTimeSchema.nullable(),
  closed_at: isoDateTimeSchema.nullable(),
  items: z.array(guestExportOrderLineSchema),
});
export type GuestExportOrder = z.infer<typeof guestExportOrderSchema>;

export const guestExportReservationSchema = z.object({
  id: uuidSchema,
  branch_id: uuidSchema,
  slot: isoDateTimeSchema,
  party_size: z.number().int().positive(),
  status: z.string(),
  source: z.string(),
});
export type GuestExportReservation = z.infer<typeof guestExportReservationSchema>;

export const guestExportLoyaltySchema = z.object({
  account: z
    .object({
      points: z.number().int().nonnegative(),
      tier: z.enum(['bronze', 'silver', 'gold']),
    })
    .nullable(),
  transactions: z.array(
    z.object({
      id: z.string(),
      delta: z.number().int(),
      reason: z.string(),
      created_at: isoDateTimeSchema,
    }),
  ),
});
export type GuestExportLoyalty = z.infer<typeof guestExportLoyaltySchema>;

export const guestExportVoiceTurnSchema = z.object({
  turn_idx: z.number().int().nonnegative(),
  role: z.enum(['guest', 'agent']),
  text: z.string(),
  occurred_at: isoDateTimeSchema,
});
export type GuestExportVoiceTurn = z.infer<typeof guestExportVoiceTurnSchema>;

export const guestExportVoiceSessionSchema = z.object({
  session_id: uuidSchema,
  branch_id: uuidSchema,
  locale: localeSchema,
  started_at: isoDateTimeSchema,
  ended_at: isoDateTimeSchema.nullable(),
  outcome: z.string().nullable(),
  turns: z.array(guestExportVoiceTurnSchema),
});
export type GuestExportVoiceSession = z.infer<typeof guestExportVoiceSessionSchema>;

export const guestDataExportSchema = z.object({
  format: z.literal('rms.guest.export.v1'),
  generated_at: isoDateTimeSchema,
  guest: guestProfileSchema,
  orders: z.array(guestExportOrderSchema),
  reservations: z.array(guestExportReservationSchema),
  loyalty: guestExportLoyaltySchema,
  voice_sessions: z.array(guestExportVoiceSessionSchema),
});
export type GuestDataExport = z.infer<typeof guestDataExportSchema>;

export const guestDeleteResponseSchema = z.object({
  guest_id: uuidSchema,
  deleted_at: isoDateTimeSchema,
  anonymized_orders: z.number().int().nonnegative(),
  purged_transcripts: z.number().int().nonnegative(),
});
export type GuestDeleteResponse = z.infer<typeof guestDeleteResponseSchema>;

export const loyaltyRuleSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  rule: z.record(z.unknown()),
  is_active: z.boolean(),
});
export type LoyaltyRule = z.infer<typeof loyaltyRuleSchema>;

export const putLoyaltyRulesRequestSchema = z.object({
  rules: z.array(loyaltyRuleSchema.omit({ id: true })),
});
export type PutLoyaltyRulesRequest = z.infer<typeof putLoyaltyRulesRequestSchema>;

// ---- Reports (MGT-09/17/18) ------------------------------------------------
export const reportQuerySchema = z.object({
  by: z.enum(['item', 'hour', 'branch']).optional(),
  date: dateStringSchema.optional(),
  branch_ids: z.array(uuidSchema).optional(),
});
export type ReportQuery = z.infer<typeof reportQuerySchema>;

export const salesReportRowSchema = z.object({
  key: z.string(),
  label: z.string(),
  orders: z.number().int().nonnegative(),
  covers: z.number().int().nonnegative(),
  revenue: moneySchema,
  avg_ticket: moneySchema,
});
export type SalesReportRow = z.infer<typeof salesReportRowSchema>;

export const salesReportResponseSchema = z.object({
  rows: z.array(salesReportRowSchema),
  totals: z.object({
    orders: z.number().int().nonnegative(),
    covers: z.number().int().nonnegative(),
    revenue: moneySchema,
    avg_ticket: moneySchema,
  }),
});
export type SalesReportResponse = z.infer<typeof salesReportResponseSchema>;

export const customReportRequestSchema = z.object({
  type: z.enum(['sales', 'pnl', 'inventory', 'voice_funnel']),
  params: z.record(z.unknown()).default({}),
  format: z.enum(['xlsx', 'pdf', 'csv']).default('xlsx'),
});
export type CustomReportRequest = z.infer<typeof customReportRequestSchema>;

export const customReportJobSchema = z.object({
  job_id: uuidSchema,
  status: z.enum(['queued', 'running', 'ready', 'failed']),
  download_url: z.string().url().nullable(),
  expires_at: isoDateTimeSchema.nullable(),
});
export type CustomReportJob = z.infer<typeof customReportJobSchema>;

export const voiceFunnelResponseSchema = z.object({
  sessions: z.number().int().nonnegative(),
  converted: z.number().int().nonnegative(),
  abandoned: z.number().int().nonnegative(),
  handoff: z.number().int().nonnegative(),
  avg_turns: z.number().nonnegative(),
  avg_latency_ms: z.number().int().nonnegative(),
});
export type VoiceFunnelResponse = z.infer<typeof voiceFunnelResponseSchema>;

// ---- Settings / RBAC (SCR-17, UI-32) --------------------------------------
export const settingSchema = z.object({
  key: z.string(),
  value: z.unknown(),
});
export type Setting = z.infer<typeof settingSchema>;

export const putSettingRequestSchema = z.object({
  value: z.unknown(),
});
export type PutSettingRequest = z.infer<typeof putSettingRequestSchema>;

export const rbacMatrixResponseSchema = z.object({
  roles: z.array(
    z.object({
      role: roleKeySchema,
      permissions: z.array(permissionKeySchema),
    }),
  ),
});
export type RbacMatrixResponse = z.infer<typeof rbacMatrixResponseSchema>;

export const putRolePermissionsRequestSchema = z.object({
  permissions: z.array(permissionKeySchema),
});
export type PutRolePermissionsRequest = z.infer<typeof putRolePermissionsRequestSchema>;

export const integrationStatusSchema = z.object({
  provider: z.string(),
  kind: z.enum(['payment', 'voice', 'messaging', 'storage', 'payroll']),
  status: z.enum(['configured', 'missing', 'error']),
  last_checked_at: isoDateTimeSchema,
});
export type IntegrationStatus = z.infer<typeof integrationStatusSchema>;

/** Payment-method metadata exposed to admin settings (ADR-007). */
export const paymentMethodOptionSchema = z.object({
  provider: z.string(),
  methods: z.array(paymentMethodSchema),
  enabled: z.boolean(),
});
export type PaymentMethodOption = z.infer<typeof paymentMethodOptionSchema>;
