# Tenant onboarding (branch go-live)

Order matters: branch → floor/QR → menu → publish → staff/roles → printers →
smoke. All `/a` calls need a manager/admin token with a branch in scope; the
security matrix in `tests/security` defines which role may call what.

## 1. Branch and tax

```bash
curl -fsS -X POST "$API/a/branches" -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -H "idempotency-key: $(uuidgen)" \
  -d '{"code":"dhanmondi","name":"RMS Dhanmondi","locale":"bn",
       "timezone":"Asia/Dhaka","tax_rate":"5.00","service_charge_rate":"10.00",
       "voice_persona_name":"Sabu"}'
```

Tax and service charge are decimal **strings** and drive every order total.
`locale` is `en` or `bn`; the persona is optional.

## 2. Floor plan and QR tokens

```bash
curl -fsS -X PUT "$API/a/branches/$BRANCH/floor" -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"zones":[{"name":"Main Hall","sort":0,"tables":[
       {"label":"T01","seats":4,"shape":"square","x":20,"y":20}]}]}'
```

Tables receive QR tokens; re-running replaces the plan idempotently. Print the
sheet per branch:

```bash
curl -fsS "$API/a/branches/$BRANCH/qr-sheet?format=pdf" -o qr.pdf
```

## 3. Menu and publish

- `POST /a/menu/items` (category, slug, i18n `{en,bn}`, base price, station,
  prep minutes, allergens/dietary tags).
- `PUT /a/branches/$BRANCH/overrides/$ITEM` for price/86/available count.
- `POST /a/menu/publish` `{branch_id}` bumps `menu_version` and emits
  `menu.published` (guest menus and voice sessions refresh).

Recipe/plate cost: `PUT /a/recipes/$ITEM` after ingredients exist
(`GET /a/recipes/ingredients`).

## 4. Staff and roles

- `GET /a/staff` lists current staff.
- Role matrix: `GET /a/rbac/roles` then
  `PUT /a/rbac/roles/$ROLE/permissions`.
- **Gap:** there is no staff-invite endpoint yet; staff rows are provisioned by
  the seed or directly by an operator. Track this as a pilot blocker if the
  branch needs non-seeded staff.

## 5. Printers

`PRINTER_ENDPOINTS=tcp://host:9100,...` is a **worker-wide** setting (not
per branch yet). Set it in the worker env, restart the worker, then send a test
print via `POST /s/kds/tickets/$ORDER/reprint` and confirm
`GET /a/branches/$BRANCH/print-jobs` shows a `queued`/`printed` job. Remember:
reprint jobs stay `queued` until `worker-kot-print` consumes `print.requested`
(known gap, AGENTS §8).

## 6. Integrations and go-live smoke

- `GET /a/integrations?branch_id=$BRANCH` for merchant QR, voice, email,
  WhatsApp and storage status.
- Merchant QR: `PUT /a/branches/$BRANCH/payment-methods`.
- Smoke: scan a table QR → add to cart → checkout → KDS ticket < 500 ms →
  bump → receipt. Then check `/metrics` (`socket_delivery_seconds`,
  `rms_outbox_pending`) and `/health`.

## Rollback

Deactivate the branch (`PATCH /a/branches/$BRANCH` with `{"is_active":false}`)
and unpublish/hide menu items. Existing orders keep their snapshots; the branch
can be reactivated after the fix.
