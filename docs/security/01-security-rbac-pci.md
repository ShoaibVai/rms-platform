# 01 — Security, RBAC & PCI-DSS Design (TEC-09, OPS-06)

## 1. Trust zones & network segmentation

```mermaid
flowchart TB
    subgraph public["Public zone (untrusted)"]
        GPWA["Guest PWA + /g API + /voice WS"]
    end
    subgraph staff["Staff zone (JWT, TLS only via internet or VPN)"]
        SPWA["Staff/KDS/Admin PWAs + /s /a APIs"]
    end
    subgraph app["Application zone (no ingress)"]
        API["api"] --- WRK["worker"] --- VG["voice-gateway"]
    end
    subgraph data["Data zone (private subnet, TLS in transit, encrypted at rest)"]
        PG[("PostgreSQL")] --- RD[("Redis")] --- OS[("Object storage")]
    end
    subgraph third["Third-party zone"]
        PAYP["Payment gateways"]
        AIP["AI providers"]
    end

    GPWA --> API
    SPWA --> API
    API <--> PAYP
    VG <--> AIP
    app --> data
    WH["Provider webhooks"] -->|"raw body + HMAC"| WHV["nginx :8443 internal vhost"]
    WHV --> API
```

Firewall rules: only nginx 443 exposed publicly; api/worker/voice-gateway reachable from nginx; data zone reachable only from app zone; egress from app zone restricted to an allow-list (gateway domains, AI providers, SMTP). Provider webhooks do **not** traverse the public vhost: `https://…/webhooks/*` answers 404, and callbacks are forwarded to the internal 8443 listener whose `allow` list lives in `infra/nginx/webhook-allow.conf` (default deny). The API verifies the signature over the exact request bytes.

## 2. Authentication

| Surface | Mechanism | Lifetime / rotation |
|---|---|---|
| Staff/Admin | JWT access token (RS256, `branch_ids`, `org_id`, `role_keys` claims) | 15 min; refresh token rotation with reuse detection (`refresh_tokens.revoked_at`) |
| Guest | Opaque signed session token (HMAC, table-scoped, no PII) | Life of table session; invalidated when table status → `available` |
| Voice-gateway → api | Service token (mTLS in cloud, shared secret on-prem) | Rotated per deploy |
| KDS device | Long-lived device token + PIN re-auth on role change | UI-46 session timeout 15 min idle for staff surfaces |

Password policy: argon2id hashing, min 10 chars, breach-list check. Login rate limit 5/min/IP + exponential lockout.

## 3. RBAC model (OPS-06, UI-32)

Permission keys follow `{module}.{action}`; roles map to keys via `role_permissions` (org-configurable, with defaults below):

| Permission | waiter | chef | expo | manager | admin | owner |
|---|---|---|---|---|---|---|
| orders.create/fire | ✔ | | | ✔ | ✔ | |
| orders.void (own lines) | ✔ | | | ✔ | ✔ | |
| orders.void (approved) | | | | ✔ | ✔ | |
| approvals.decide | | | | ✔ | ✔ | |
| kds.bump | | ✔ | ✔ | ✔ | | |
| menu.publish / overrides (86) | | ✔ | | ✔ | ✔ | |
| inventory.adjust / waste | | | | ✔ | ✔ | |
| floor/reservations edit | | | | ✔ | ✔ | |
| reports.view (branch) | | | | ✔ | ✔ | ✔ |
| reports.view (org) / payroll | | | | | ✔ | ✔ |
| rbac.manage / branches.manage | | | | | ✔ | ✔ |

Enforcement layers: (1) Hono route middleware on every route (JWT/RBAC + branch scope + zod validator, ADR-010); (2) Postgres RLS on every tenant table (ADR-004) — a forged token with inflated claims still cannot read another branch; (3) audit log on every mutation with before/after diff.

## 4. PCI-DSS scope reduction (ADR-007)

- **Cardholder data never enters RMS**: payments use gateway-hosted checkout / gateway SDK fields (Stripe Elements, Razorpay Checkout). RMS stores only `provider_ref` (token), amount, method, status → **SAQ-A** eligibility.
- UPI QR: RMS generates the payment link; PAN-free by design.
- No PAN in logs: nginx and pino scrub `authorization` bodies; webhook payloads are persisted with card metadata stripped before insert.
- Quarterly: ASV scan on public host; annual re-validation that no new integration captures card data.

## 5. Data protection & privacy (spec §5)

- **At rest**: Postgres volume + object storage encrypted (LUKS / cloud KMS); backups encrypted with separate keys.
- **In transit**: TLS 1.3 everywhere including internal (on-prem: self-signed CA pinned on printer/LAN devices).
- **Voice privacy**: raw audio never persisted; transcripts retained per branch policy (default 30 days) unless `consent_recording`; retention job hard-deletes expired turns.
- **Guest rights**: `POST /a/guests/{id}/export` (GDPR-style JSON dump incl. orders, loyalty, reservations, voice transcripts reachable via the guest's orders) and `/delete` (soft-delete + PII purge: profile fields, order line notes/allergy data, transcripts and review comments; anonymized order/payment rows and the loyalty ledger are retained, balance zeroed) — each mapped to `audit_logs` (`guest.exported`, `guest.deleted`) without copying the erased values into the log. Deleted guests disappear from the admin list/detail.
- **Audit**: `audit_logs` is append-only (no UPDATE/DELETE grants for the app role); monthly hash-chain anchor published to object storage for tamper evidence.

## 6. Application security controls (OWASP ASVS L2)

- Input validation: zod schemas on every Hono route chain; JSONB payloads schema-checked (zod) in worker consumers.
- SQL injection: Drizzle parameterized queries only; no raw string interpolation.
- XSS: React escaping by default; menu i18n strings sanitized on admin input; CSP `default-src 'self'` + allowed provider frames (gateway checkout).
- CSRF: token-in-header pattern for cookie-less SPA + SameSite=Strict for admin cookies.
- SSRF: egress allow-list; webhook URLs never derived from user input.
- Rate limits: `/g/*` 60 req/min/session, `/voice` 1 concurrent stream/session, login and OTP endpoints stricter; Redis token buckets.
- Dependency hygiene: lockfiles + weekly `npm audit`/Trivy scan in CI, fail on high.
- Secrets: never in env for cloud (secret manager); `.env.example` documents keys; no secrets in images.

## 7. Security testing gates in CI

1. SAST (Semgrep) + dependency scan on PR.
2. DAST (ZAP baseline) against staging nightly.
3. AuthZ matrix test: automated suite asserts every role×endpoint pair (403 expected where the matrix says no) — prevents RBAC regressions when endpoints are added.
4. Chaos/abuse: replay of stale guest tokens, cross-branch IDOR probes, outbox poisoning attempts.
