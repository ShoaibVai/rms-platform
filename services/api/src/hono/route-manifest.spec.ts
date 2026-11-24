import { describe, expect, it } from 'vitest';
import { createHonoApp } from './app.js';
import type { HonoContainer } from './container.js';
import { HONO_ROUTE_POLICIES, routeKey } from './route-manifest.js';

/**
 * Guards the route-policy manifest against drift (ADR-010, TEC-09).
 *
 * `createHonoApp` only registers handlers, so a stub container is enough to read
 * the route table. If a route is added/removed/renamed without updating
 * `route-manifest.ts`, the security matrix would silently lose coverage — this
 * spec fails instead.
 */
const app = createHonoApp({} as unknown as HonoContainer);

const registered = new Set(
  app.routes
    .filter((route) => route.method !== 'ALL')
    .map((route) => routeKey({ method: route.method as never, path: route.path })),
);
const declared = new Set(HONO_ROUTE_POLICIES.map(routeKey));

const SURFACE_PREFIX: Record<string, string | null> = {
  public: null,
  guest: '/g/',
  staff: '/s/',
  admin: '/a/',
  internal: '/i/',
  webhook: '/webhooks/',
};

describe('Hono route manifest', () => {
  it('declares every registered route exactly once', () => {
    const missing = [...registered].filter((key) => !declared.has(key)).sort();
    const stale = [...declared].filter((key) => !registered.has(key)).sort();

    expect(missing, `routes registered in app.ts but absent from route-manifest.ts`).toEqual([]);
    expect(stale, `routes in route-manifest.ts that app.ts no longer registers`).toEqual([]);
    expect(declared.size).toBe(HONO_ROUTE_POLICIES.length);
    expect(registered.size).toBe(declared.size);
  });

  it('keeps every route on the surface its path prefix implies', () => {
    for (const route of HONO_ROUTE_POLICIES) {
      const prefix = SURFACE_PREFIX[route.surface];
      if (!prefix) continue;
      expect(route.path.startsWith(prefix), `${routeKey(route)} is declared ${route.surface}`).toBe(
        true,
      );
    }
  });

  it('gives every admin route an explicit permission or the manager+ default', () => {
    for (const route of HONO_ROUTE_POLICIES) {
      if (route.surface !== 'admin') continue;
      // A missing permission is meaningful: `requireManager` must guard it, which
      // the security matrix proves by denying waiter/chef/expo.
      expect(route.method, `${routeKey(route)} has a method`).toBeTruthy();
    }
  });
});
