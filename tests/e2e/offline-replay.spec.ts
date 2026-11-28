import { expect, test } from '@playwright/test';
import { APP, addFirstDish, login, openGuestTable } from './helpers.js';

/**
 * ADR-006 offline replay: an order placed with the WAN down is queued in
 * IndexedDB with an Idempotency-Key, then replayed on reconnect.
 */
test('guest order survives an offline window and syncs on reconnect', async ({ page, context }) => {
  await openGuestTable(page, 'qr-branch-1-t07');
  await addFirstDish(page);

  await context.setOffline(true);
  await page.getByTestId('place-order').click();
  await expect(page.getByRole('heading', { name: 'Order saved' })).toBeVisible();
  await expect(page.getByText(/waiting to sync/)).toBeVisible();

  await context.setOffline(false);

  // The outbox replays and the app follows the accepted order.
  await expect(page.getByTestId('order-no')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('order-no')).toContainText('-');
});

test('guest menu survives an offline cold reload (ADR-006 read mirror)', async ({
  page,
  context,
}) => {
  await openGuestTable(page, 'qr-branch-1-t06');
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible();

  // Let the service worker take control, then reload once online so the shell
  // is precached before the network is cut.
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller));
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible();
  const dish = page.locator('.dish').first();
  await expect(dish).toBeVisible();

  await context.setOffline(true);
  await page.reload();

  // Shell from Workbox, menu from the IndexedDB mirror — no error state.
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.dish').first()).toBeVisible();
  await expect(page.getByText(/We could not load the menu/)).toHaveCount(0);

  await context.setOffline(false);
});

test('kitchen bump queues offline and replays idempotently', async ({ page, context }) => {
  await login(page, APP.kds, 'chef@demo.rms');
  await expect(page.getByRole('heading', { name: 'Kitchen' })).toBeVisible();

  const bump = page.locator('.bump-btn:not([disabled])').first();
  test.skip((await bump.count()) === 0, 'no open ticket in the seeded data');

  await context.setOffline(true);
  await bump.click();
  await expect(page.getByText(/pending sync/).first()).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByText(/pending sync/)).toHaveCount(0, { timeout: 15_000 });
});
