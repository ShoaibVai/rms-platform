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
import { CrmScreen } from './screens/Crm.js';
import { FloorPlanScreen } from './screens/FloorPlan.js';
import { InventoryScreen } from './screens/Inventory.js';
import { MenuAdminScreen } from './screens/MenuAdmin.js';
import { PaymentsScreen } from './screens/Payments.js';
import { QrSheetScreen } from './screens/QrSheet.js';
import { ProcurementScreen } from './screens/Procurement.js';
import { RecipesScreen } from './screens/Recipes.js';
import { ReportsScreen } from './screens/Reports.js';
import { ReservationsScreen } from './screens/Reservations.js';
import { ReviewsScreen } from './screens/Reviews.js';
import { SettingsScreen } from './screens/Settings.js';
import { StaffingScreen } from './screens/Staffing.js';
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
              to="/inventory"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Inventory
            </Link>
            <Link
              to="/recipes"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Recipes
            </Link>
            <Link
              to="/procurement"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Purchasing
            </Link>
            <Link
              to="/floor"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Floor
            </Link>
            <Link
              to="/reservations"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Bookings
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
            <Link
              to="/payments"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Payments
            </Link>
            <Link
              to="/reports"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Reports
            </Link>
            <Link
              to="/crm"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Guests
            </Link>
            <Link
              to="/settings"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Settings
            </Link>
            <Link
              to="/reviews"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Reviews
            </Link>
            <Link
              to="/staffing"
              className="rms-chip"
              activeProps={{
                'aria-current': 'page',
                className: 'rms-chip !border-accent !text-accent',
              }}
            >
              Staffing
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

const inventoryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/inventory',
  component: InventoryScreen,
});

const recipesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/recipes',
  component: RecipesScreen,
});

const procurementRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/procurement',
  component: ProcurementScreen,
});

const floorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/floor',
  component: FloorPlanScreen,
});

const reservationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reservations',
  component: ReservationsScreen,
});

const reportsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reports',
  component: ReportsScreen,
});

const crmRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/crm',
  component: CrmScreen,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: SettingsScreen,
});

const reviewsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reviews',
  component: ReviewsScreen,
});

const staffingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/staffing',
  component: StaffingScreen,
});

const qrRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/qr',
  component: QrSheetScreen,
});

const paymentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/payments',
  component: PaymentsScreen,
});

const routeTree = rootRoute.addChildren([
  dashboardRoute,
  menuRoute,
  inventoryRoute,
  recipesRoute,
  procurementRoute,
  floorRoute,
  reservationsRoute,
  reportsRoute,
  crmRoute,
  settingsRoute,
  reviewsRoute,
  staffingRoute,
  qrRoute,
  paymentsRoute,
]);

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
