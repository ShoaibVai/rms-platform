# admin-web — Management dashboard (SCR-10…17)

- **Stack**: React 18 + Vite + TanStack Router/Table + Recharts, desktop-first (UI-45)
- **Screens**: dashboard KPIs + live floor/KDS widget (WS `branch:{id}`, `kpi.tick`), menu & QR builder, floor-plan editor (drag-drop canvas persisting to `PUT /a/branches/{id}/floor`), inventory/recipes, staff scheduling, reports (charts, heatmap, voice funnel UI-36), CRM drawer (UI-37), review inbox (UI-38), RBAC matrix (UI-32), branch switcher (UI-35)
- **Reports**: long builds poll `POST /a/reports/custom` job status; downloads served from object storage
