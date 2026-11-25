import type { EventType } from '../../../packages/shared-types/src/index.js';

const BRANCH = '00000000-0000-4000-8000-000000000001';
const ORDER = '00000000-0000-4000-8000-000000000002';
const TABLE = '00000000-0000-4000-8000-000000000003';
const LINE = '00000000-0000-4000-8000-000000000004';
const ITEM = '00000000-0000-4000-8000-000000000005';
const ITEM_ALT = '00000000-0000-4000-8000-000000000006';
const STAFF = '00000000-0000-4000-8000-000000000007';
const GUEST = '00000000-0000-4000-8000-000000000008';
const PAYMENT = '00000000-0000-4000-8000-000000000009';
const RESERVATION = '00000000-0000-4000-8000-000000000010';
const REQUEST = '00000000-0000-4000-8000-000000000011';
const INGREDIENT = '00000000-0000-4000-8000-000000000012';
const PO = '00000000-0000-4000-8000-000000000013';
const SHIFT = '00000000-0000-4000-8000-000000000014';
const SESSION = '00000000-0000-4000-8000-000000000015';
const AT = '2026-11-22T12:33:41Z';

/**
 * One sample per event in docs/contracts/03-event-catalog.md.
 * These are contract fixtures: changing one changes the wire contract.
 */
export const EVENT_SAMPLES: Record<EventType, unknown> = {
  'order.placed': {
    order_id: ORDER,
    order_no: 'T12-0034',
    table_id: TABLE,
    channel: 'qr',
    items: [
      {
        line_id: LINE,
        name: 'Beef Biryani',
        qty: 2,
        station: 'grill',
        notes: 'one without onion',
        allergy_callout: 'PEANUT ALLERGY — GUEST 1',
        status: 'pending',
      },
    ],
    allergy_flags: ['peanuts'],
    totals: { subtotal: '1000.00', tax: '120.00', total: '1120.00' },
  },
  'order.fired': {
    order_id: ORDER,
    fired_at: AT,
    lines: [{ line_id: LINE, station: 'grill' }],
  },
  'order.item_added': {
    order_id: ORDER,
    line: {
      line_id: LINE,
      menu_item_id: ITEM,
      name: 'Beef Biryani',
      qty: 1,
      station: 'grill',
      status: 'pending',
    },
  },
  'order.item_voided': {
    order_id: ORDER,
    line_id: LINE,
    reason: 'guest changed mind',
    approved_by: STAFF,
  },
  'order.line_bumped': {
    order_id: ORDER,
    line_id: LINE,
    station: 'grill',
  },
  'order.ready': { order_id: ORDER },
  'order.closed': {
    order_id: ORDER,
    totals: { subtotal: '1000.00', tax: '120.00', total: '1120.00' },
    payment_ids: [PAYMENT],
  },
  'cart.updated': {
    cart_id: '00000000-0000-4000-8000-000000000016',
    guest_session_id: '00000000-0000-4000-8000-000000000017',
    table_id: TABLE,
    version: 3,
    status: 'open',
    items: [
      {
        line_id: LINE,
        menu_item_id: ITEM,
        name: 'Beef Biryani',
        qty: 2,
        unit_price: '480.00',
        modifiers: [{ id: ITEM_ALT, name: 'Extra raita', price_delta: '40.00' }],
        notes: 'one without onion',
      },
    ],
    totals: {
      subtotal: '1000.00',
      tax: '50.00',
      service_charge: '100.00',
      discount: '0.00',
      total: '1150.00',
    },
    filters: { allergens: ['peanuts'] },
    allergy_flags: ['peanuts'],
    updated_at: AT,
  },
  'print.requested': {
    print_job_id: '00000000-0000-4000-8000-000000000018',
    order_id: ORDER,
    kind: 'kot_reprint',
    station: 'grill',
    requested_by: STAFF,
    requested_at: AT,
  },
  'item.sold_out': {
    menu_item_id: ITEM,
    name: 'Beef Biryani',
    suggestions: [ITEM_ALT],
  },
  'item.restored': { menu_item_id: ITEM },
  'menu.published': { branch_id: BRANCH, menu_version: 42 },
  'table.status_changed': {
    table_id: TABLE,
    label: 'T12',
    status: 'occupied',
    open_order_id: ORDER,
    seats: 4,
  },
  'reservation.created': {
    reservation_id: RESERVATION,
    slot: '2026-11-23T19:30:00Z',
    party_size: 4,
    status: 'confirmed',
    guest_id: GUEST,
  },
  'reservation.updated': {
    reservation_id: RESERVATION,
    slot: '2026-11-23T19:30:00Z',
    party_size: 6,
    status: 'seated',
    guest_id: GUEST,
  },
  'human_help.requested': {
    request_id: REQUEST,
    table_id: TABLE,
    table_label: 'T12',
    reason: 'question about allergens',
    requested_at: AT,
  },
  'human_help.resolved': { request_id: REQUEST, staff_id: STAFF },
  'payment.captured': {
    payment_id: PAYMENT,
    order_id: ORDER,
    amount: '1120.00',
    tip_amount: '100.00',
    method: 'upi_qr',
    provider: 'razorpay',
  },
  'payment.failed': {
    payment_id: PAYMENT,
    order_id: ORDER,
    reason_code: 'card_declined',
  },
  'refund.issued': {
    payment_id: PAYMENT,
    order_id: ORDER,
    amount: '1120.00',
  },
  'inventory.deducted': {
    ingredient_id: INGREDIENT,
    qty: '2.500',
    order_id: ORDER,
  },
  'inventory.low_stock': {
    ingredient_id: INGREDIENT,
    name: 'Basmati Rice',
    qty_on_hand: '4.500',
    reorder_level: '10.000',
    unit: 'kg',
  },
  'inventory.adjusted': {
    ingredient_id: INGREDIENT,
    delta: '-1.000',
    reason: 'waste',
    staff_id: STAFF,
  },
  'po.received': {
    po_id: PO,
    items: [{ ingredient_id: INGREDIENT, qty: '25.000' }],
  },
  'shift.opened': { shift_id: SHIFT, staff_id: STAFF, at: AT },
  'shift.closed': { shift_id: SHIFT, staff_id: STAFF, variance: '-12.50' },
  'clock.in': { staff_id: STAFF, at: AT },
  'clock.out': { staff_id: STAFF, at: AT },
  'voice.session_started': { session_id: SESSION, branch_id: BRANCH, locale: 'bn' },
  'voice.cart_first_item': { session_id: SESSION, menu_item_id: ITEM },
  'voice.checkout_intended': { session_id: SESSION, cart_total: '1120.00' },
  'voice.handoff': { session_id: SESSION, reason: 'three_consecutive_failures' },
  'voice.session_ended': {
    session_id: SESSION,
    outcome: 'converted',
    turn_count: 7,
    stt_confidence_avg: 0.923,
    total_latency_ms: 12_400,
  },
};

export const SAMPLE_ENVELOPE = {
  id: 481523,
  type: 'order.line_bumped' as const,
  branch_id: BRANCH,
  occurred_at: AT,
  payload: EVENT_SAMPLES['order.line_bumped'],
};
