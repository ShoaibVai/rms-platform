import { describe, expect, it } from 'vitest';
import { targetsForEvent } from './event-routing.js';

const BRANCH = '00000000-0000-4000-8000-000000000011';
const ORDER = '00000000-0000-4000-8000-000000000901';
const TABLE = '00000000-0000-4000-8000-000000000401';

describe('event → room routing (docs/contracts/02-realtime-channels.md)', () => {
  it('sends order.placed to the kitchen and staff branch rooms', () => {
    const targets = targetsForEvent('order.placed', BRANCH, {
      order_id: ORDER,
      order_no: 'T01-0001',
    });
    expect(targets).toEqual(
      expect.arrayContaining([
        { namespace: '/kds', room: `kds:${BRANCH}` },
        { namespace: '/staff', room: `branch:${BRANCH}` },
        { namespace: '/admin', room: `branch:${BRANCH}` },
      ]),
    );
  });

  it('adds the guest order room for status events', () => {
    const targets = targetsForEvent('order.ready', BRANCH, { order_id: ORDER });
    expect(targets).toContainEqual({ namespace: '/guest', room: `order:${ORDER}` });
  });

  it('routes help requests to staff help and the guest table', () => {
    const targets = targetsForEvent('human_help.requested', BRANCH, {
      request_id: ORDER,
      table_id: TABLE,
    });
    expect(targets).toContainEqual({ namespace: '/staff', room: `help:${BRANCH}` });
    expect(targets).toContainEqual({ namespace: '/guest', room: `table:${TABLE}` });
  });

  it('routes the durable cart to the guest table and the staff branch', () => {
    const targets = targetsForEvent('cart.updated', BRANCH, {
      cart_id: '00000000-0000-4000-8000-000000000902',
      table_id: TABLE,
      version: 3,
    });
    expect(targets).toContainEqual({ namespace: '/guest', room: `table:${TABLE}` });
    expect(targets).toContainEqual({ namespace: '/staff', room: `branch:${BRANCH}` });
    expect(targets).toContainEqual({ namespace: '/admin', room: `branch:${BRANCH}` });
  });

  it('keeps print.requested worker-only (no client room, ADR-014)', () => {
    expect(
      targetsForEvent('print.requested', BRANCH, {
        print_job_id: '00000000-0000-4000-8000-000000000903',
        order_id: ORDER,
      }),
    ).toEqual([]);
  });

  it('never routes an event without a branch (no tenant leak)', () => {
    expect(targetsForEvent('order.placed', null, { order_id: ORDER })).toEqual([]);
  });

  it('classifies every event type (no silent drops)', () => {
    const types = [
      'order.placed',
      'order.fired',
      'order.item_added',
      'order.item_voided',
      'order.line_bumped',
      'order.ready',
      'order.closed',
      'cart.updated',
      'item.sold_out',
      'item.restored',
      'menu.published',
      'table.status_changed',
      'reservation.created',
      'reservation.updated',
      'human_help.requested',
      'human_help.resolved',
      'payment.captured',
      'payment.failed',
      'refund.issued',
      'inventory.deducted',
      'inventory.low_stock',
      'inventory.adjusted',
      'po.received',
      'shift.opened',
      'shift.closed',
      'clock.in',
      'clock.out',
      'voice.session_started',
      'voice.cart_first_item',
      'voice.checkout_intended',
      'voice.handoff',
      'voice.session_ended',
    ] as const;

    for (const type of types) {
      expect(targetsForEvent(type, BRANCH, {}).length, type).toBeGreaterThan(0);
    }
  });
});
