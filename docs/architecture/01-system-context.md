# 01 — System Context (C4 Level 1)

> RMS — Restaurant Management System. Full target state (P0 → P2) per `RMS Feature & UI Specification v1.0`.

## 1. System in one sentence

A multi-branch, self-hostable restaurant platform: voice-first guest ordering (QR + virtual waiter) at the edge, real-time kitchen operations (KDS) in the middle, and a management layer (inventory, CRM, loyalty, payroll, reporting) on top — all synchronized through a single real-time event backbone.

## 2. Context diagram

```mermaid
flowchart TB
    subgraph people["People"]
        G["Guest\n(scans table QR)"]
        W["Waiter\n(phone / tablet)"]
        K["Kitchen staff / Expo\n(KDS screen)"]
        M["Manager\n(admin dashboard)"]
        O["Owner / Multi-branch admin"]
    end

    RMS["Restaurant Management System (RMS)\nMulti-branch POS + KDS + voice ordering\n+ inventory + CRM + analytics"]

    subgraph ext["External Systems"]
        PAY["Payment Gateways\n(Stripe / Razorpay)"]
        STT["STT Provider\n(Deepgram / Whisper)"]
        LLM["LLM Provider\n(tool-calling chat model)"]
        TTS["TTS Provider\n(ElevenLabs / Deepgram)"]
        MSG["Messaging APIs\n(WhatsApp / SMS / Email)"]
        PRINT["Thermal Printers\n(ESC/POS, LAN / BT)"]
        REV["Review Platforms\n(Google / Yelp / TripAdvisor)"]
        OBJ["Object Storage / S3\n(menu photos, receipts)"]
    end

    G -->|"browses menu, orders by tap or voice, pays"| RMS
    W -->|"fires orders, tableside voids/comps, approvals"| RMS
    K -->|"bumps tickets, station routing"| RMS
    M -->|"menu, inventory, floor, staff, reports"| RMS
    O -->|"cross-branch control, consolidated P&L"| RMS

    RMS <-->|"tokenized charges, webhooks"| PAY
    RMS -->|"streams audio (PCM)"| STT
    RMS -->|"menu context + tool calls"| LLM
    RMS -->|"synthesized speech"| TTS
    RMS -->|"order updates, confirmations"| MSG
    RMS -->|"KOT + receipt print jobs"| PRINT
    RMS <-->|"review fetch / reply"| REV
    RMS -->|"images, PDF receipts"| OBJ
```

## 3. Actors and their architectural surface

| Actor | Primary surface | Auth model | Key spec IDs |
|---|---|---|---|
| Guest | QR → Guest PWA (tap + voice) | Anonymous, per-table signed session token | CUS-01…14 |
| Waiter | Staff PWA (mobile/tablet) | JWT + role `waiter` | OPS-01, 04, 05 |
| Kitchen / Expo | KDS app (landscape tablet) | JWT + role `chef` / `expo`, auto-login device profile | OPS-02, 03, 09 |
| Manager | Admin web | JWT + role `manager`, branch-scoped | MGT-01…18 |
| Owner | Admin web + consolidated reports | JWT + role `admin` / `owner`, org-scoped | MGT-09, 10 |

## 4. System-wide architectural forces

These forces (drawn from the spec's NFR section) shape every decision in this document set:

1. **Real-time is the product** — 86'd items must vanish from the guest menu, KDS tickets must age in color, and the voice agent's cart must mirror taps, all within hundreds of milliseconds (`TEC-08`).
2. **Branch-scoped everything** — menu, pricing, availability, persona, staff and reports are isolated per branch, centrally owned per organization (`MGT-10`, ADR-004).
3. **Self-hostable** — one docker-compose for a single-branch on-prem deployment; the same images scale to a multi-branch cloud topology (`TEC-02`).
4. **Graceful degradation** — mic denied, STT failure, or WAN outage never blocks ordering (`TEC-01`, ADR-006).
5. **Payments out of PCI scope** — no card data ever touches RMS storage; gateway tokenization only (`TEC-03`, ADR-007).
6. **Voice is Phase 2 but architecturally first-class** — the event bus and cart contracts are designed so the voice agent is just another order producer.

## 5. Trust boundaries (summary — details in security doc)

- **Public zone**: Guest PWA, guest REST endpoints, voice WebSocket — untrusted, rate-limited, table-token scoped.
- **Staff zone**: Staff/Admin PWAs, JWT-authenticated REST + WebSocket.
- **Private zone**: API, worker, voice-gateway, Postgres, Redis, printers — no direct ingress from the internet.
- **Third-party zone**: Payment/STT/LLM/TTS/messaging providers — outbound only, except provider webhooks (signature-verified).
