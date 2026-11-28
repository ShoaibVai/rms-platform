import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { guestAppBaseUrl, resolvePublicBaseUrl } from './public-url.js';

/**
 * MGT-16 / UI-31: QR links must follow the hosted domain. `PUBLIC_BASE_URL`
 * briefly defaulted to `https://rms.local`, which shipped dead printed codes.
 */
async function resolve(headers: Record<string, string>, configured?: string): Promise<string> {
  const app = new Hono();
  app.get('/probe', (c) => c.text(resolvePublicBaseUrl(c, configured)));
  const response = await app.request('/probe', { headers });
  return response.text();
}

describe('resolvePublicBaseUrl', () => {
  it('prefers the forwarded host a proxy reports', async () => {
    await expect(
      resolve({
        'x-forwarded-host': 'orders.venue.com',
        'x-forwarded-proto': 'https',
        origin: 'https://admin.venue.com',
      }),
    ).resolves.toBe('https://orders.venue.com');
  });

  it('keeps an explicit PUBLIC_BASE_URL for split-domain deployments', async () => {
    await expect(
      resolve(
        { 'x-forwarded-host': 'admin.venue.com', 'x-forwarded-proto': 'https' },
        'https://orders.venue.com',
      ),
    ).resolves.toBe('https://orders.venue.com');
  });

  it('ignores the legacy rms.local placeholder', async () => {
    await expect(resolve({ origin: 'https://admin.venue.com' }, 'https://rms.local')).resolves.toBe(
      'https://admin.venue.com',
    );
  });

  it('falls back to the admin Referer when no proxy headers exist', async () => {
    await expect(resolve({ referer: 'https://venue.com/admin/#/qr' })).resolves.toBe(
      'https://venue.com',
    );
  });

  it('falls back to the request origin as a last resort', async () => {
    await expect(resolve({})).resolves.toBe('http://localhost');
  });

  it('drops a bad forwarded host instead of emitting an invalid URL', async () => {
    await expect(
      resolve({ 'x-forwarded-host': 'not a host', origin: 'https://admin.venue.com' }),
    ).resolves.toBe('https://admin.venue.com');
  });
});

describe('guestAppBaseUrl', () => {
  it('appends the guest mount point once', () => {
    expect(guestAppBaseUrl('https://orders.venue.com')).toBe('https://orders.venue.com/guest/');
    expect(guestAppBaseUrl('https://orders.venue.com/')).toBe('https://orders.venue.com/guest/');
    expect(guestAppBaseUrl('https://orders.venue.com/guest')).toBe(
      'https://orders.venue.com/guest/',
    );
    expect(guestAppBaseUrl('https://orders.venue.com/guest/')).toBe(
      'https://orders.venue.com/guest/',
    );
  });
});
