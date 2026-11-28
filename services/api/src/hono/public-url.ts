import type { Context } from 'hono';

/**
 * MGT-16 / UI-31: printed QR sheets must encode the domain the venue is actually
 * hosted on. `PUBLIC_BASE_URL` used to default to `https://rms.local`, so every
 * generated sheet shipped a link that only resolved on a developer machine.
 * The origin is now resolved per request instead (AGENTS §5A, ADR-010).
 */

/** The guest PWA is mounted at `/guest/` (Vite `base`, nginx alias). */
const GUEST_APP_PATH = '/guest/';

/** Historic placeholder from `.env.example`; treat it as "not configured". */
const LEGACY_PLACEHOLDER_ORIGIN = /^https?:\/\/rms\.local\/?$/i;

const TRAILING_SLASHES = /\/+$/;

function firstHeaderValue(value: string | undefined): string | undefined {
  const first = value?.split(',')[0]?.trim();
  return first ? first : undefined;
}

function toHttpOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Resolution order:
 *
 * 1. an explicitly configured `PUBLIC_BASE_URL` (split-domain deployments where
 *    the admin console and the guest PWA are not on the same origin)
 * 2. the proxy's forwarded host (`X-Forwarded-Host` + `X-Forwarded-Proto`)
 * 3. the `Origin` / `Referer` of the admin request that asked for the sheet
 * 4. the origin the API request itself arrived on
 */
export function resolvePublicBaseUrl(c: Context, configured?: string): string {
  const pinned = configured?.trim();
  if (pinned && !LEGACY_PLACEHOLDER_ORIGIN.test(pinned)) {
    const origin = toHttpOrigin(pinned);
    if (origin) return origin;
  }

  const forwardedHost = firstHeaderValue(c.req.header('x-forwarded-host'));
  if (forwardedHost) {
    const forwardedProto = firstHeaderValue(c.req.header('x-forwarded-proto')) ?? 'https';
    const origin = toHttpOrigin(`${forwardedProto}://${forwardedHost}`);
    if (origin) return origin;
  }

  const callerOrigin =
    toHttpOrigin(firstHeaderValue(c.req.header('origin'))) ??
    toHttpOrigin(firstHeaderValue(c.req.header('referer')));
  if (callerOrigin) return callerOrigin;

  return toHttpOrigin(c.req.url) ?? 'http://localhost';
}

/** Absolute base URL of the guest PWA, always ending in a slash. */
export function guestAppBaseUrl(origin: string): string {
  const base = origin.replace(TRAILING_SLASHES, '');
  return base.endsWith(GUEST_APP_PATH.slice(0, -1)) ? `${base}/` : `${base}${GUEST_APP_PATH}`;
}
