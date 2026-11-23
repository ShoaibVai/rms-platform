import {
  Link,
  Outlet,
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { Badge, Button } from '@rms/ui-kit';
import { DashboardScreen } from './screens/Dashboard.js';
import { MenuAdminScreen } from './screens/MenuAdmin.js';
import { QrSheetScreen } from './screens/QrSheet.js';
import { useAdmin } from './state.js';

function Shell(): JSX.Element {
  const { session, branchId, branches, switchTo, logout } = useAdmin();

  return (
    <div className="theme-light min-h-dvh bg-[var(--rms-bg)] text-[var(--rms-text)]">
      <header className="sticky top-0 z-10 border-b border-line bg-[color-mix(in_srgb,var(--rms-bg)_92%,transparent)] backdrop-blur">
        <div className="admin-shell flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="flex items-baseline gap-3">
            <p className="rms-display m-0 text-xl">RMS</p>
            <Badge>admin</Badge>
          </div>

          <nav className="flex flex-wrap items-center gap-1" aria-label="Admin sections">
            <Link
              to="/"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Dashboard
            </Link>
            <Link
              to="/menu"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Menu
            </Link>
            <Link
              to="/qr"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              QR
            </Link>
          </nav>

          <div className="flex items-center gap-2">
            <label className="text-xs text-muted" htmlFor="branch">
              Branch
            </label>
            <select
              id="branch"
              className="rms-select !min-h-[2.25rem] !w-auto"
              value={branchId}
              onChange={(event) => void switchTo(event.target.value)}
            >
              {branches.map((id) => (
                <option key={id} value={id}>
                  {id.slice(0, 8)}
                </option>
              ))}
            </select>
            <span className="hidden text-xs text-muted md:inline">{session.staff.full_name}</span>
            <Button variant="ghost" onClick={logout}>
              Sign out
            </Button>
          </div>
        </div>
      </header>
      <main>
        <Outlet />
      </main>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Shell });

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: DashboardScreen,
});

const menuRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/menu',
  component: MenuAdminScreen,
});

const qrRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/qr',
  component: QrSheetScreen,
});

const routeTree = rootRoute.addChildren([dashboardRoute, menuRoute, qrRoute]);

export const router = createRouter({
  routeTree,
  history: createHashHistory(),
  defaultPreload: false,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
