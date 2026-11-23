import { expect, test } from '@playwright/test';
import { APP, addFirstDish, login, openGuestTable } from './helpers.js';

/**
 * Phase 4 exit gate: QR → order → KDS in real time.
 * The hard SLO (commit → socket p99 < 300 ms) is measured by the api metric;
 * this asserts the user-visible path, including the socket hop, stays snappy.
 */
test('guest places an order and the kitchen ticket arrives live', async ({ browser }) => {
  const kdsContext = await browser.newContext();
  const kds = await kdsContext.newPage();
  await login(kds, APP.kds, 'chef@demo.rms');
  await expect(kds.getByRole('heading', { name: 'Kitchen' })).toBeVisible();

  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await openGuestTable(guest, 'qr-branch-1-t08');
  await addFirstDish(guest);

  const started = Date.now();
  await guest.getByTestId('place-order').click();
  await expect(guest.getByTestId('order-no')).toBeVisible();
  const orderNo = (await guest.getByTestId('order-no').textContent())?.trim() ?? '';
  expect(orderNo).toMatch(/.+-\d{4}$/);

  // Live push: the ticket must appear without a manual refresh.
  await expect(kds.getByTestId('kds-order-no').filter({ hasText: orderNo })).toBeVisible({
    timeout: 10_000,
  });
  const elapsed = Date.now() - started;
  test.info().annotations.push({ type: 'socket-delivery-ms', description: String(elapsed) });
  expect(elapsed, 'order → KDS is a socket push, not a poll').toBeLessThan(2_000);

  // OPS-02: bumping the line is idempotent and clears it from the line.
  const ticket = kds.getByTestId('kds-ticket').filter({ hasText: orderNo });
  const bump = ticket.locator('.bump-btn:not([disabled])').first();
  if (await bump.count()) {
    const before = await ticket.locator('.bump-btn:not([disabled])').count();
    await bump.click();
    await expect(ticket.locator('.bump-btn:not([disabled])')).toHaveCount(before - 1);
  }

  await guestContext.close();
  await kdsContext.close();
});
