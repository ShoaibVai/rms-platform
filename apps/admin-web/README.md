# admin-web - Management dashboard (SCR-10…17)

- **Stack**: React 18 + Vite + TanStack Router/Table + Recharts, desktop-first (UI-45)
- **Screens**: dashboard KPIs + live floor/KDS widget (WS `branch:{id}`, `kpi.tick`), menu & QR builder, floor-plan editor (drag-drop canvas persisting to `PUT /a/branches/{id}/floor`), inventory/recipes, staff scheduling, reports (charts, heatmap, voice funnel UI-36), CRM drawer (UI-37), review inbox (UI-38), RBAC matrix (UI-32), branch switcher (UI-35)
- **Reports**: long builds poll `POST /a/reports/custom` job status; downloads served from object storage

## Implemented

- Dashboard: branch identity, menu/availability counts, live floor + kitchen snapshot, today's sales, live `/admin` event counter, menu-by-station chart
- Menu: TanStack Table over `GET /a/menu/items`, effective branch prices, per-item override editor (price, 86, hidden, count), publish
- **Inventory**: stock levels, low-stock filter, adjustments/waste, movement ledger
- **Recipes**: ingredient lines, yield, plate cost, margin, food-cost %
- **Purchasing**: suppliers, purchase orders, goods receipt → stock
- **Floor plan editor**: drag tables on a grid, zones, seats/shapes, blocked while an order/reservation is open
- **Reservations**: day book, create/status transitions, double-booking error
- **Reports**: sales by item/hour/station, busy-hour heatmap, CSV export, voice funnel, heuristic AI insights
- **Guests & loyalty**: segments, spend history, notes, points adjustment, recent orders
- **Review inbox**: star ratings, private recovery notes and status workflow
- **Settings**: RBAC matrix, JSON org settings, integration status
- **Staffing**: weekly schedule, time clock, payroll hours/tips preview + CSV
- **Payments**: upload merchant bKash/Nagad/bank QR images per branch (ADR-009)
- QR sheet: per-table URLs from `GET /a/branches/{id}/qr-sheet` with copy-to-clipboard
- Branch switcher uses `GET /a/branches/{id}/switch` (re-scoped token, UI-35), not re-login

## Running

```bash
pnpm --filter @rms/admin-web dev     # http://127.0.0.1:4104/admin/
```

Demo: `manager@demo.rms` / `owner@demo.rms`, password `demo1234!`.
