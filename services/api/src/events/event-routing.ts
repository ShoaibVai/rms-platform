import { rooms } from '@rms/shared-types';
import type { EventType, Namespace } from '@rms/shared-types';

export interface RoomTarget {
  namespace: Namespace;
  room: string;
}

export const KDS_NAMESPACE: Namespace = '/kds';
export const STAFF_NAMESPACE: Namespace = '/staff';
export const GUEST_NAMESPACE: Namespace = '/guest';
export const ADMIN_NAMESPACE: Namespace = '/admin';

/**
 * Event → room fan-out (docs/contracts/02-realtime-channels.md).
 *
 * Explicit table instead of convention-based routing: a new event type must be
 * classified here or it does not reach a client.
 */
export function targetsForEvent(
  type: EventType | 'kpi.tick',
  branchId: string | null,
  payload: unknown,
): RoomTarget[] {
  if (!branchId) return [];
  // ADR-014: `print.requested` is a command for `worker-kot-print`, not a UI
  // delta, so it is deliberately unclassified (documented "no client room").
  if (type === 'print.requested') return [];
  const body = (payload ?? {}) as Record<string, unknown>;
  const orderId = typeof body.order_id === 'string' ? body.order_id : null;
  const tableId = typeof body.table_id === 'string' ? body.table_id : null;

  const targets: RoomTarget[] = [];
  const add = (namespace: Namespace, room: string): void => {
    targets.push({ namespace, room });
  };

  const branchRooms = (): void => {
    add(STAFF_NAMESPACE, rooms.staffBranch(branchId));
    add(ADMIN_NAMESPACE, rooms.staffBranch(branchId));
  };

  switch (type) {
    case 'order.placed':
      add(KDS_NAMESPACE, rooms.kdsBranch(branchId));
      branchRooms();
      break;
    case 'order.fired':
    case 'order.item_added':
    case 'order.item_voided':
    case 'order.line_bumped':
    case 'order.ready':
      add(KDS_NAMESPACE, rooms.kdsBranch(branchId));
      branchRooms();
      if (orderId) add(GUEST_NAMESPACE, rooms.guestOrder(orderId));
      break;
    case 'order.closed':
      branchRooms();
      if (orderId) add(GUEST_NAMESPACE, rooms.guestOrder(orderId));
      break;
    case 'cart.updated':
      // ADR-013 §4: the guest table room converges tap and voice, and staff see
      // the live cart on the floor/table detail.
      branchRooms();
      if (tableId) add(GUEST_NAMESPACE, rooms.guestTable(tableId));
      break;
    case 'item.sold_out':
    case 'item.restored':
    case 'menu.published':
      add(GUEST_NAMESPACE, rooms.guestMenu(branchId));
      branchRooms();
      break;
    case 'table.status_changed':
      branchRooms();
      if (tableId) add(GUEST_NAMESPACE, rooms.guestTable(tableId));
      break;
    case 'human_help.requested':
    case 'human_help.resolved':
      add(STAFF_NAMESPACE, rooms.staffHelp(branchId));
      branchRooms();
      if (tableId) add(GUEST_NAMESPACE, rooms.guestTable(tableId));
      break;
    case 'payment.captured':
    case 'payment.failed':
    case 'refund.issued':
      branchRooms();
      if (orderId) add(GUEST_NAMESPACE, rooms.guestOrder(orderId));
      break;
    case 'inventory.low_stock':
    case 'inventory.adjusted':
    case 'inventory.deducted':
    case 'po.received':
    case 'reservation.created':
    case 'reservation.updated':
    case 'shift.opened':
    case 'shift.closed':
    case 'clock.in':
    case 'clock.out':
      branchRooms();
      break;
    case 'voice.session_started':
    case 'voice.cart_first_item':
    case 'voice.checkout_intended':
    case 'voice.handoff':
    case 'voice.session_ended':
    case 'kpi.tick':
      branchRooms();
      break;
    default:
      break;
  }

  return targets;
}
