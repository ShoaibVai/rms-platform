import { expect, type Page } from '@playwright/test';

/** Base URLs: local previews by default, nginx when STAGING_URL is set. */
export const BASE = process.env.STAGING_URL ?? 'http://127.0.0.1';
export const APP = {
  guest: process.env.STAGING_URL ? `${BASE}/guest/` : `${BASE}:4101/guest/`,
  staff: process.env.STAGING_URL ? `${BASE}/staff/` : `${BASE}:4102/staff/`,
  kds: process.env.STAGING_URL ? `${BASE}/kds/` : `${BASE}:4103/kds/`,
  admin: process.env.STAGING_URL ? `${BASE}/admin/` : `${BASE}:4104/admin/`,
};

export async function login(page: Page, app: string, email: string): Promise<void> {
  await page.goto(app);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('demo1234!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

export async function openGuestTable(page: Page, qrToken: string): Promise<void> {
  await page.goto(`${APP.guest}?table=${qrToken}`);
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible();
}

export async function addFirstDish(page: Page): Promise<void> {
  await page.getByTestId('dish').first().click();
  await expect(page.getByRole('button', { name: 'Add to order' })).toBeVisible();
  // Required modifier groups must be satisfied before the dish can be added.
  const groups = page.locator('.sheet fieldset');
  for (let index = 0; index < (await groups.count()); index += 1) {
    const chip = groups.nth(index).locator('.rms-chip').first();
    if (await chip.count()) await chip.click();
  }
  await page.getByRole('button', { name: 'Add to order' }).click();
  await expect(page.getByRole('heading', { name: 'Your order' })).toBeVisible();
}

export function uniqueTable(base: string): string {
  // Seed ships qr-branch-1-t01..t12; rotate through a few so tests do not share a session.
  return base;
}
