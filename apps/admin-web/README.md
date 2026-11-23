# admin-web - Management dashboard (SCR-10…17)

- **Stack**: React 18 + Vite + TanStack Router/Table + Recharts, desktop-first (UI-45)
- **Screens**: dashboard KPIs + live floor/KDS widget (WS `branch:{id}`, `kpi.tick`), menu & QR builder, floor-plan editor (drag-drop canvas persisting to `PUT /a/branches/{id}/floor`), inventory/recipes, staff scheduling, reports (charts, heatmap, voice funnel UI-36), CRM drawer (UI-37), review inbox (UI-38), RBAC matrix (UI-32), branch switcher (UI-35)
- **Reports**: long builds poll `POST /a/reports/custom` job status; downloads served from object storage

## Implemented (Phase 4 slice)

- Dashboard: branch identity, menu/availability counts, tax & service rates, live `/admin` event counter, menu-by-station chart (Recharts)
- Menu: TanStack Table over `GET /a/menu/items`, effective branch prices from `/a/branches/{id}/menu`, per-item override editor (price, 86, hidden, count), publish (`menu_version` bump)
- QR sheet: per-table URLs from `GET /a/branches/{id}/qr-sheet` with copy-to-clipboard
- Branch switcher uses `GET /a/branches/{id}/switch` (re-scoped token, UI-35), not re-login

## Not yet built

Floor-plan editor, inventory/recipes/procurement, staffing/payroll, reports (PnL, heatmap,
voice funnel), CRM drawer, review inbox, RBAC matrix, settings/integrations. Their API
contracts exist in `packages/shared-types`; the routes are not implemented in `services/api`
yet, so building the screens now would require inventing endpoints. That is Phase 5 scope.

## Running

```bash
pnpm --filter @rms/admin-web dev     # http://127.0.0.1:4104/admin/
```

Demo: `manager@demo.rms` / `owner@demo.rms`, password `demo1234!`.
