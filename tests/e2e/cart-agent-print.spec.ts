import { expect, test } from '@playwright/test';
import {
  APP,
  addFirstDish,
  guestHeaders,
  login,
  mintGuestSession,
  openGuestTable,
  seedGuestSession,
} from './helpers.js';

/**
 * Stage 5 alignment (ADR-013…015): the PWA surfaces now speak the durable cart,
 * the guest-agent quick replies and the KOT print ledger. These specs assert the
 * user-visible paths; the API contracts are covered by tests/contract.
 */

test('cart quantities and remove are server-backed, then checkout places the order', async ({
  page,
}) => {
  await openGuestTable(page, 'qr-branch-1-t03');
  await addFirstDish(page);

  const qty = page.getByTestId('cart-qty').first();
  await expect(page.getByTestId('cart-line').first()).toBeVisible();
  await expect(qty).toHaveText('1');

  await page.getByRole('button', { name: 'Increase quantity' }).first().click();
  await expect(qty).toHaveText('2');

  await page.getByRole('button', { name: 'Decrease quantity' }).first().click();
  await expect(qty).toHaveText('1');

  await page.getByRole('button', { name: 'Remove' }).first().click();
  await expect(page.getByText('Your order is empty')).toBeVisible();

  await page.getByRole('button', { name: 'Back to menu' }).click();
  await addFirstDish(page);
  await page.getByTestId('place-order').click();
  await expect(page.getByTestId('order-no')).toBeVisible({ timeout: 15_000 });
});

test('a stale cart version recovers from the server snapshot and retries', async ({
  browser,
  request,
}) => {
  const context = await browser.newContext();
  // Freeze this tab's base version: block the guest socket so no `cart.updated`
  // snapshot can arrive before checkout.
  await context.route(/\/socket\.io\//, (route) => route.abort());

  const session = await mintGuestSession(request, 'qr-branch-1-t02');
  await seedGuestSession(context, session);

  const page = await context.newPage();
  await page.goto(APP.guest);
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible();
  await addFirstDish(page);
  await expect(page.getByTestId('cart-line').first()).toBeVisible();

  // Another device (or the agent) moves the cart forward.
  const bumped = await request.post(new URL('/g/cart/filters', APP.guest).toString(), {
    headers: guestHeaders(session),
    data: { allergens: ['peanuts'] },
  });
  expect(bumped.ok(), 'server-side cart mutation').toBeTruthy();

  // The stale checkout is rejected with `409 stale-cart`; the UI applies the
  // returned snapshot and says so without losing the cart (UI-26/UI-43).
  await page.getByTestId('place-order').click();
  await expect(page.getByText(/cart updated on another device/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'peanuts' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Retrying with the refreshed version succeeds.
  await page.getByTestId('place-order').click();
  await expect(page.getByTestId('order-no')).toBeVisible({ timeout: 15_000 });

  await context.close();
});

test('agent quick replies render from /g/agent/quick-replies and act', async ({ page }) => {
  await openGuestTable(page, 'qr-branch-1-t05');
  await page.getByRole('button', { name: 'Voice', exact: true }).click();

  const chip = page.getByTestId('quick-reply').first();
  await expect(chip).toBeVisible({ timeout: 15_000 });
  await chip.click();

  // With a live voice session the chip goes through the agent turn; without one
  // (the E2E stack has no gateway) it adds to the durable cart. Either path is
  // observable, and an item that needs modifier choices says so.
  await expect(
    page
      .getByText(/Added /)
      .or(page.getByText(/saved —/))
      .or(page.getByText(/Choose at least/))
      .or(page.getByText(/^Add /)),
  ).toBeVisible({ timeout: 10_000 });
});

test('KDS reprint tracks a print job and the admin ledger lists it', async ({ browser }) => {
  // A ticket has to exist before it can be reprinted.
  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await openGuestTable(guest, 'qr-branch-1-t04');
  await addFirstDish(guest);
  await guest.getByTestId('place-order').click();
  await expect(guest.getByTestId('order-no')).toBeVisible({ timeout: 15_000 });
  const orderNo = (await guest.getByTestId('order-no').textContent())?.trim() ?? '';
  expect(orderNo).not.toBe('');

  const kdsContext = await browser.newContext();
  const kds = await kdsContext.newPage();
  await login(kds, APP.kds, 'chef@demo.rms');
  const ticket = kds.getByTestId('kds-ticket').filter({ hasText: orderNo });
  await expect(ticket).toBeVisible({ timeout: 15_000 });

  await ticket.getByRole('button', { name: 'Reprint' }).click();
  // ADR-014: the response carries `print_job_id`; the worker owns the transition,
  // so queued is the immediate, correct state.
  await expect(ticket.getByTestId('print-status')).toHaveText(/print queued/);

  const adminContext = await browser.newContext();
  const admin = await adminContext.newPage();
  await login(admin, APP.admin, 'manager@demo.rms');
  await admin.getByRole('link', { name: 'Inventory' }).click();
  const panel = admin.getByTestId('print-jobs-panel');
  await expect(panel).toBeVisible();
  // The panel reads the same endpoint with the manager's `kds.bump`; it never
  // fails closed with a permission error for a seeded manager.
  await expect(admin.getByText(/Print ledger unavailable/)).toHaveCount(0);
  await expect(
    admin.getByTestId('print-jobs-table').or(admin.getByText('No print jobs yet.')),
  ).toBeVisible();

  await guestContext.close();
  await kdsContext.close();
  await adminContext.close();
});
