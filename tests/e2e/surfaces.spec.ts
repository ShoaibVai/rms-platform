import { expect, test } from '@playwright/test';
import { APP, login, openGuestTable } from './helpers.js';

/**
 * All four surfaces are served (Vite preview locally, nginx when STAGING_URL is
 * set) and their first screen renders against the live API.
 */
test('guest app serves the QR menu', async ({ page }) => {
  await openGuestTable(page, 'qr-branch-1-t06');
  await expect(page.getByTestId('dish').first()).toBeVisible();
  await expect(page.getByText('Table', { exact: true })).toBeVisible();
});

test('staff app shows the floor plan', async ({ page }) => {
  await login(page, APP.staff, 'waiter@demo.rms');
  await expect(page.getByRole('heading', { name: 'Floor' })).toBeVisible();
  await expect(page.getByText(/available|occupied|dirty|blocked/i).first()).toBeVisible();
});

test('kds app shows the kitchen board', async ({ page }) => {
  await login(page, APP.kds, 'chef@demo.rms');
  await expect(page.getByRole('heading', { name: 'Kitchen' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Station filter' })).toBeVisible();
});

test('admin app loads the dashboard, menu and QR sheet', async ({ page }) => {
  await login(page, APP.admin, 'manager@demo.rms');
  await expect(page.getByText('Menu items')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  await page.getByRole('link', { name: 'Menu' }).click();
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible();
  await expect(page.locator('.admin-table tbody tr').first()).toBeVisible();

  await page.getByRole('link', { name: 'QR' }).click();
  await expect(page.getByRole('heading', { name: 'Table QR codes' })).toBeVisible();
});
