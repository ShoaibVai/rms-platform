# **Restaurant Management System**

### **Feature & UI Documentation**

| **Field**                | **Value**                                                                                                                                                                                  |
| :----------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Document title**       | RMS Feature & UI Specification                                                                                                                                                             |
| **Version**              | 1.1 — Updated Payment Flow                                                                                                                                                                 |
| **Status**               | Consolidated (draft features + research + reference UI + QR payment update)                                                                                                                |
| **Date**                 | 2026-11-24                                                                                                                                                                                 |
| **Reference product UI** | sholoaanabangali.com/branch-2 (voice-first virtual waiter)                                                                                                                                 |
| **Primary sources**      | Original project reel (WebSoln Labs); reference site; GitHub repos (ChefOS, BeepBite, URY, gradbot, realtime-openai-ax, OrderWorder); Reddit/operator discussions; industry buyer's guides |

---

## **1. Overview**

#### **1.1 Purpose**

This document consolidates all functional features and UI features for the Restaurant Management System (RMS) into a single reference specification. It combines the original draft feature list, additional features identified through online research, and the voice-first interface pattern modelled on the reference site.

#### **1.2 Product Summary**

A multi-branch restaurant management platform with a **voice-first, guest-facing virtual waiter** at the front, backed by kitchen operations (KDS), staff tooling, and a management/admin layer covering inventory, reservations, CRM, loyalty, payroll, and reporting.

#### **1.3 Personas**

| **Persona**                    | **Primary Surface**                        | **Key Needs**                                                                      |
| :----------------------------- | :----------------------------------------- | :--------------------------------------------------------------------------------- |
| **Guest**                      | QR menu / voice waiter / static payment QR | Fast ordering, accurate availability, dietary safety, easy scan-to-pay, human help |
| **Waiter**                     | Mobile/tablet app                          | Fast order entry, tableside actions, payment verification, live sync to kitchen    |
| **Kitchen staff**              | KDS board / expo screen                    | Clear tickets, station routing, timers                                             |
| **Manager**                    | Admin dashboard                            | Live floor view, inventory, staff, payment QR setup, reports                       |
| **Owner / multi-branch admin** | Admin + consolidated reports               | Cross-branch control, margins, data ownership                                      |

---

## **2. Feature Catalogue**

#### **2.0 Legend**

##### **Priority definitions**

| **Code** | **Meaning**                       |
| :------- | :-------------------------------- |
| **P0**   | MVP — required for launch         |
| **P1**   | Phase 2 — high value, post-launch |
| **P2**   | Phase 3 — differentiator / scale  |

**ID scheme:** CUS = guest-facing, OPS = staff & kitchen, MGT = management, TEC = technical/platform, UI = UI component, SCR = screen.

#### **2.1 Guest-Facing Features (CUS)**

| **ID** | **Feature**                                      | **Description**                                                                                                                                                       | **Priority** | **Source**                           |
| :----- | :----------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------- | :----------------------------------- |
| CUS-01 | QR Code Menu & Self-Ordering                     | Unique per-table QR code opens a dynamic digital menu; guests order from their own phone.                                                                             | **P0**       | Original draft                       |
| CUS-02 | Real-Time Availability Sync                      | Items 86'd in the kitchen disappear instantly from the QR menu; prevents sold-out orders.                                                                             | **P0**       | Reddit / operators                   |
| CUS-03 | In-Waiting Entertainment                         | WiFi access, rewards, and mini-games shown while guests wait.                                                                                                         | **P1**       | Original draft                       |
| CUS-04 | Tableside QR Payment & Bill Splitting            | Split bill, calculate tip, scan the branch's uploaded payment QR code to pay externally, and submit payment confirmation (with optional Transaction ID) at the table. | **P0**       | Original draft (revised)             |
| CUS-05 | Digital Receipts & One-Tap Reviews               | Email receipt; single-tap review prompt after payment verification.                                                                                                   | **P1**       | Original draft                       |
| CUS-06 | Live Order Tracking                              | Guest sees status: placed → preparing → ready.                                                                                                                        | **P1**       | Research (repo patterns)             |
| CUS-07 | Loyalty & Rewards Lookup                         | Guest checks and redeems points/rewards from their device.                                                                                                            | **P2**       | Original draft                       |
| CUS-08 | Allergy & Dietary Filters That Reach the Kitchen | Filters are functional, not cosmetic; selections transmit to the kitchen ticket.                                                                                      | **P0**       | Reddit / operators                   |
| CUS-09 | "Ask for a Human" Escape Hatch                   | Always-visible button to call a server when the digital flow fails.                                                                                                   | **P0**       | Reddit / operators                   |
| CUS-10 | Mobile-Optimized Menu Design                     | Photo-rich, phone-first menu layout — not a static PDF.                                                                                                               | **P0**       | Reddit / operators                   |
| CUS-11 | Voice-First Virtual Waiter Ordering              | Named persona greets guest; natural-language browsing and ordering via microphone, with visual sync.                                                                  | **P1**       | Reference site                       |
| CUS-12 | Item Customization / Modifiers                   | Visual and voice-driven modifiers (spice, sides, add-ons, bread, sauces); modifiers reach kitchen.                                                                    | **P0**       | Reference site / repos               |
| CUS-13 | Multilingual Support                             | Language switching in UI and voice; localized menu content.                                                                                                           | **P1**       | Reference site / gradbot             |
| CUS-14 | Quick-Reply Suggestions                          | Predefined response chips ("Show vegetarian options", "What's popular?").                                                                                             | **P1**       | gradbot / conversational UI patterns |

#### **2.2 Staff & Kitchen Features (OPS)**

| **ID** | **Feature**                      | **Description**                                                                                         | **Priority** | **Source**               |
| :----- | :------------------------------- | :------------------------------------------------------------------------------------------------------ | :----------- | :----------------------- |
| OPS-01 | One-Tap Order Sending            | Staff fires an order to the kitchen with one tap.                                                       | **P0**       | Original draft           |
| OPS-02 | Kitchen Display System (KDS)     | Live ticket board with timers, order aging, and status.                                                 | **P0**       | Original draft           |
| OPS-03 | Per-Station Routing & Expo View  | Auto-route to grill/fry/cold; expediter view consolidates tickets for plating.                          | **P0**       | Research (repo patterns) |
| OPS-04 | Tableside Service Actions        | Voids, comps, splits, QR payment verification, and manager approvals performed at the table or counter. | **P1**       | Original draft           |
| OPS-05 | Mobile-First Order Taking        | Waitstaff take orders on phone/tablet with live sync to kitchen and cashier.                            | **P0**       | Research                 |
| OPS-06 | Role-Based Access Control (RBAC) | Permission levels for waiter, chef, manager, admin.                                                     | **P0**       | Research                 |
| OPS-07 | Real-Time Notifications & Alerts | Instant alerts for new/updated orders, guest QR payment confirmations, and tables needing attention.    | **P0**       | Research                 |
| OPS-08 | Shift & Cash Reconciliation      | End-of-shift totals, cash drawer and QR transfer reconciliation, shift handover.                        | **P1**       | Research (repo patterns) |
| OPS-09 | KOT Printing                     | Kitchen Order Tickets printed to thermal printers alongside KDS.                                        | **P0**       | Research                 |

#### **2.3 Management Features (MGT)**

| **ID** | **Feature**                          | **Description**                                                                                                    | **Priority** | **Source**                |
| :----- | :----------------------------------- | :----------------------------------------------------------------------------------------------------------------- | :----------- | :------------------------ |
| MGT-01 | Unified Dashboard                    | Single live view of floor, kitchen, and guests: orders, table status, pending payment verifications, sales trends. | **P0**       | Original draft            |
| MGT-02 | Real-Time Inventory Tracking         | Ingredient-level stock, automatic deduction on sale, low-stock alerts, waste tracking.                             | **P0**       | Research (repo patterns)  |
| MGT-03 | Recipe Costing & Margin Analysis     | Ingredient-to-dish mapping; plate cost, gross margin, food-cost %.                                                 | **P1**       | Research (repo patterns)  |
| MGT-04 | Table & Floor Plan Management        | Visual floor plan with live table status (occupied/reserved/payment pending/dirty), waitlist.                      | **P0**       | Research                  |
| MGT-05 | Reservation System                   | Real-time availability, status tracking, double-booking prevention.                                                | **P1**       | Research (ChefOS/URY)     |
| MGT-06 | Staff Scheduling & Time Clock        | Schedule building, shift trades, clock-in records, labor forecasting from POS sales.                               | **P1**       | Research                  |
| MGT-07 | Payroll & Tip Pooling                | Integrated payroll with tip distribution logic and tax filing support.                                             | **P2**       | Industry guides           |
| MGT-08 | Supplier & Purchase Order Management | POs by supplier, goods receipts, invoice matching.                                                                 | **P2**       | Research (repo patterns)  |
| MGT-09 | Accounting & P&L Reporting           | Daily P&L, consumption reports, item-trend analysis.                                                               | **P1**       | Research                  |
| MGT-10 | Multi-Branch / Multi-Outlet Control  | Central menu with outlet-level pricing/availability/payment QR assets; consolidated cross-branch reporting.        | **P0**       | Reference site / research |
| MGT-11 | Customer CRM & Guest Profiles        | Unified profiles from POS/reservations/online; auto-segmentation (new, regular, lapsed, VIP); spend history.       | **P1**       | Reddit / industry guides  |
| MGT-12 | Loyalty & Membership Management      | Points allocation, tier upgrades, perks configured in admin.                                                       | **P2**       | Original draft            |
| MGT-13 | Review & Reputation Management       | Post-visit review requests; private recovery flow for negatives; unified inbox (Google/Yelp/TripAdvisor).          | **P2**       | Industry guides           |
| MGT-14 | AI-Powered Insights                  | Menu suggestions, sales forecasting, automated operational workflows.                                              | **P2**       | Research                  |
| MGT-15 | Omnichannel Communication            | WhatsApp/SMS/voice APIs for order updates, reservation confirmations, outreach.                                    | **P2**       | Research                  |
| MGT-16 | Menu & QR Builder                    | Create branch-specific menus; generate and print per-table QR codes.                                               | **P0**       | UI blueprint              |
| MGT-17 | Analytics & Custom Reporting         | Sales by item, busy-hour heatmaps, shift totals, custom report builder.                                            | **P1**       | Research                  |
| MGT-18 | Voice Session Analytics              | Conversation-to-order conversion, drop-off points, misrecognition rates, human-handoff frequency.                  | **P2**       | UI blueprint (new)        |

#### **2.4 Technical & Platform Features (TEC)**

| **ID** | **Feature**                        | **Description**                                                                                                                                                                                  | **Priority** | **Source**                 |
| :----- | :--------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------- | :------------------------- |
| TEC-01 | Offline Mode                       | Order taking, billing, and KDS continue during outages; sync on reconnect.                                                                                                                       | **P1**       | Research                   |
| TEC-02 | Self-Hostable / Data Ownership     | Deploy on own hardware or private cloud; no per-order fees; guest data owned by restaurant.                                                                                                      | **P1**       | Research / industry guides |
| TEC-03 | Branch Payment QR Asset Management | Upload, store, validate, and serve branch-uploaded static payment QR images (e.g., mobile wallets, bank QR) with manual staff verification workflow; no third-party payment gateway integration. | **P0**       | Product requirement        |
| TEC-04 | Thermal Printer Integration        | Bluetooth/networked printers for receipts and KOTs.                                                                                                                                              | **P0**       | Research                   |
| TEC-05 | PWA & Native Mobile Support        | PWA for guests/staff plus optional native iOS/Android apps.                                                                                                                                      | **P1**       | Research                   |
| TEC-06 | Analytics & Reporting Engine       | Data layer powering dashboards, charts, and exported reports.                                                                                                                                    | **P1**       | Research                   |
| TEC-07 | Voice Pipeline (STT → LLM → TTS)   | Speech-to-text, intent/tool-calling LLM, text-to-speech with conversation state machine.                                                                                                         | **P1**       | gradbot                    |
| TEC-08 | Real-Time Event Bus / Live Sync    | Tool calls and payment confirmations emit events that update menu, cart, KDS, and dashboards instantly.                                                                                          | **P0**       | realtime-openai-ax         |
| TEC-09 | Security & Compliance              | RBAC enforcement on payment QR asset uploads, image sanitization, encrypted data at rest and in transit, and audit logs on manual payment approvals (no cardholder data handled).                | **P0**       | Industry standard          |
| TEC-10 | Localization Framework             | String externalization, RTL support, locale-specific menu content and voice.                                                                                                                     | **P1**       | Reference site             |

---

## **3. UI Feature Specification**

#### **3.1 Design Principles**

**1. Voice is an option, never a requirement** — every voice path has a visual/tap equivalent.

**2. Two-way visual sync** — anything said is reflected on screen; anything tapped is reflected in the conversation.

**3. Branch-scoped context** — the active branch drives menu, pricing, availability, payment QR code, and persona.

**4. Graceful degradation** — mic denied, STT failure, or offline state never blocks ordering.

**5. Human help is always one tap away.**

#### **3.2 Screen Inventory (SCR)**

| **ID** | **Screen**                    | **Persona** | **Purpose**                                                                                                      | **Priority** |
| :----- | :---------------------------- | :---------- | :--------------------------------------------------------------------------------------------------------------- | :----------- |
| SCR-01 | Branch Landing / Greeting     | Guest       | Persona greeting, tap/voice entry, mic permission                                                                | **P0**       |
| SCR-02 | Voice Conversation & Ordering | Guest       | Transcript + live menu + live cart                                                                               | **P1**       |
| SCR-03 | Visual Menu Browse            | Guest       | Category browse, search, item detail                                                                             | **P0**       |
| SCR-04 | Cart & Checkout               | Guest       | Review, modifiers, order submit                                                                                  | **P0**       |
| SCR-05 | Order Status                  | Guest       | Placed → Preparing → Ready                                                                                       | **P1**       |
| SCR-06 | Payment & Split Bill          | Guest       | Split bill, calculate tip, display uploaded branch Payment QR code, submit payment confirmation / Transaction ID | **P0**       |
| SCR-07 | Review & Receipt              | Guest       | One-tap review, emailed receipt                                                                                  | **P1**       |
| SCR-08 | KDS Board                     | Kitchen     | Live tickets, timers, station tabs                                                                               | **P0**       |
| SCR-09 | Expo View                     | Expeditor   | Consolidated ticket consolidation                                                                                | **P0**       |
| SCR-10 | Admin Dashboard               | Manager     | Live floor + kitchen + payment verification alerts + sales KPIs                                                  | **P0**       |
| SCR-11 | Menu & QR Builder             | Manager     | Menu CRUD, table QR generation/preview                                                                           | **P0**       |
| SCR-12 | Reservations & Floor Plan     | Manager     | Drag-drop floor plan, reservations                                                                               | **P1**       |
| SCR-13 | Inventory & Recipes           | Manager     | Stock levels, deductions, costing                                                                                | **P0/P1**    |
| SCR-14 | Staff & Scheduling            | Manager     | Schedules, roles, time clock                                                                                     | **P1**       |
| SCR-15 | Reports & Analytics           | Owner       | Sales, trends, voice-session analytics                                                                           | **P1**       |
| SCR-16 | CRM & Loyalty                 | Manager     | Guest profiles, segments, rewards                                                                                | **P2**       |
| SCR-17 | Settings & RBAC               | Admin       | Permissions, branches, branch Payment QR upload & configuration, integrations                                    | **P0**       |

#### **3.3 Entry & Greeting Layer — SCR-01**

| **ID** | **UI Component**             | **Behaviour**                                                                    | **Delivers Feature** |
| :----- | :--------------------------- | :------------------------------------------------------------------------------- | :------------------- |
| UI-01  | Virtual Waiter Avatar & Name | Persona (e.g., "Sabu") with name and greeting; customizable per branch in admin. | CUS-11, MGT-10       |
| UI-02  | Branch Context Header        | Shows active branch; sets menu/pricing/availability scope.                       | MGT-10               |
| UI-03  | Greeting Message             | Explains the two input modes and sets expectations.                              | CUS-11               |
| UI-04  | "Tap to Order" Button        | Opens visual menu browse.                                                        | CUS-01, CUS-10       |
| UI-05  | "Tap to Speak" Button        | Activates microphone (after permission).                                         | CUS-11               |
| UI-06  | Microphone Permission Prompt | Requested on demand; clear denial fallback to tap flow.                          | CUS-09, CUS-11       |
| UI-07  | Language Switcher            | Toggles UI and voice language.                                                   | CUS-13               |

#### **3.4 Conversational Ordering Panel — SCR-02**

Layout: conversation column (left/top) + live visual context column (right/bottom); stacks vertically on mobile.

| **ID** | **UI Component**                  | **Behaviour**                                                           | **Delivers Feature** |
| :----- | :-------------------------------- | :---------------------------------------------------------------------- | :------------------- |
| UI-08  | Live Transcript / Chat Bubbles    | Shows guest speech and system interpretation; editable text fallback.   | CUS-11, CUS-09       |
| UI-09  | Live Menu Panel with Highlighting | Scrolls to and highlights items as mentioned in conversation.           | CUS-11, CUS-12       |
| UI-10  | Live Cart Panel                   | Real-time add/remove/quantity; mirrors voice and tap input.             | CUS-01, CUS-11       |
| UI-11  | Quick-Reply Suggestion Chips      | Contextual chips to steer conversation.                                 | CUS-14               |
| UI-12  | Item Customization Cards          | Visual modifiers synced with voice-set modifiers.                       | CUS-12               |
| UI-13  | Allergy & Dietary Filter Bar      | Persistent filters; selections written to kitchen ticket.               | CUS-08               |
| UI-14  | "Ask for a Human" Button          | Always visible; notifies floor staff with table number.                 | CUS-09               |
| UI-15  | Agent State Indicator             | Listening / thinking / speaking / error states.                         | CUS-11               |
| UI-16  | Text Input Field                  | Keyboard fallback for noisy environments.                               | CUS-09, CUS-13       |
| UI-17  | Availability Badge                | "Sold out" overlay; removes item from voice + visual flows live.        | CUS-02               |
| UI-18  | 86'd-Item Interruption Message    | If an item sells out mid-order, agent explains and offers alternatives. | CUS-02               |

#### **3.5 Kitchen & Operations UI — SCR-08 / SCR-09**

| **ID** | **UI Component**               | **Behaviour**                                               | **Delivers Feature** |
| :----- | :----------------------------- | :---------------------------------------------------------- | :------------------- |
| UI-19  | Ticket Cards with Aging Colour | Green → amber → red escalation by elapsed time.             | OPS-02               |
| UI-20  | Station Filter Tabs            | Grill / fry / cold / all views.                             | OPS-03               |
| UI-21  | Bump / Complete Actions        | One-tap ticket completion; updates guest status.            | OPS-02, CUS-06       |
| UI-22  | Expo Consolidation View        | Merges multi-station items per table for final plating.     | OPS-03               |
| UI-23  | Modifier & Allergy Callouts    | High-contrast callout block for allergy and modifier notes. | CUS-08               |
| UI-24  | New-Order Alert Toast + Sound  | Optional audible/visual alert on ticket arrival.            | OPS-07               |
| UI-25  | KOT Print Status               | Per-ticket printer state and reprint action.                | OPS-09, TEC-04       |
| UI-26  | Offline Banner                 | Indicates local-only mode and pending sync count.           | TEC-01               |

#### **3.6 Admin UI — SCR-10 to SCR-17**

| **ID** | **UI Component**                | **Behaviour**                                                                           | **Delivers Feature** |
| :----- | :------------------------------ | :-------------------------------------------------------------------------------------- | :------------------- |
| UI-27  | Dashboard KPI Cards             | Covers, avg ticket, open tables, KDS load, today's sales.                               | MGT-01               |
| UI-28  | Live Floor + Kitchen Widget     | Side-by-side table status (including pending QR payment verification) and KDS snapshot. | MGT-01, MGT-04       |
| UI-29  | Charts & Heatmaps               | Sales trends, busy-hour heatmap, item performance.                                      | MGT-17               |
| UI-30  | Drag-and-Drop Floor Plan Editor | Table shapes, zones, seat counts, statuses.                                             | MGT-04               |
| UI-31  | QR Generator & Preview          | Generate per-table QR, download/print sheet.                                            | MGT-16               |
| UI-32  | Role Permission Matrix          | Grid of roles × permissions.                                                            | OPS-06               |
| UI-33  | Inventory Level & Alert List    | Low-stock list with reorder actions.                                                    | MGT-02               |
| UI-34  | Recipe Cost Editor              | Ingredient lines, yield, auto plate-cost and margin.                                    | MGT-03               |
| UI-35  | Branch Switcher                 | Global header control for multi-outlet views.                                           | MGT-10               |
| UI-36  | Voice Session Funnel Chart      | Sessions → carts → orders → human handoffs.                                             | MGT-18               |
| UI-37  | Guest Profile Drawer            | Segment, spend history, loyalty tier, notes.                                            | MGT-11, MGT-12       |
| UI-38  | Review Inbox                    | Unified review feed with recovery workflow.                                             | MGT-13               |

#### **3.7 Global UI States & Behaviours**

| **ID** | **UI Element**            | **Behaviour**                                                                   |
| :----- | :------------------------ | :------------------------------------------------------------------------------ |
| UI-39  | Loading / Skeleton States | Applied to menu, KDS, dashboard fetches.                                        |
| UI-40  | Empty States              | Guided actions (e.g., "No open tables — add a reservation").                    |
| UI-41  | Error States              | Retry action + support link; never dead-ends.                                   |
| UI-42  | Toast Notifications       | Non-blocking confirmations and alerts.                                          |
| UI-43  | Connectivity Indicator    | Online / degraded / offline, with pending-sync count.                           |
| UI-44  | Accessibility Layer       | WCAG AA contrast, screen-reader labels, keyboard navigation, voice+text parity. |
| UI-45  | Responsive Breakpoints    | Guest UI phone-first; KDS landscape tablet; admin desktop-first.                |
| UI-46  | Session Timeout & Re-auth | For admin/staff surfaces; guest sessions persist per table.                     |

---

## **4. Feature-to-UI Traceability Matrix**

| **Feature ID** | **Feature**                           | **Delivering Screens / Components**             |
| :------------- | :------------------------------------ | :---------------------------------------------- |
| CUS-01         | QR Menu & Self-Ordering               | SCR-01, SCR-03, UI-04, UI-10                    |
| CUS-02         | Real-Time Availability Sync           | UI-17, UI-18, SCR-03                            |
| CUS-03         | In-Waiting Entertainment              | SCR-01 (extended panel)                         |
| CUS-04         | Tableside QR Payment & Bill Splitting | SCR-06                                          |
| CUS-05         | Digital Receipts & One-Tap Reviews    | SCR-07                                          |
| CUS-06         | Live Order Tracking                   | SCR-05, UI-21                                   |
| CUS-07         | Loyalty & Rewards Lookup              | SCR-06, UI-37                                   |
| CUS-08         | Allergy Filters → Kitchen             | UI-13, UI-23                                    |
| CUS-09         | Ask for a Human                       | UI-06, UI-14, UI-16                             |
| CUS-10         | Mobile-Optimized Menu                 | SCR-03, UI-45                                   |
| CUS-11         | Voice-First Ordering                  | SCR-01, SCR-02, UI-01–UI-05, UI-08–UI-11, UI-15 |
| CUS-12         | Item Customization                    | UI-09, UI-12                                    |
| CUS-13         | Multilingual                          | UI-07, UI-16                                    |
| CUS-14         | Quick Replies                         | UI-11                                           |
| OPS-01         | One-Tap Order Sending                 | SCR-04 (staff mode)                             |
| OPS-02         | KDS                                   | SCR-08, UI-19, UI-21                            |
| OPS-03         | Station Routing & Expo                | UI-20, UI-22, SCR-09                            |
| OPS-04         | Tableside Actions                     | SCR-04 (staff mode)                             |
| OPS-05         | Mobile Order Taking                   | SCR-03/SCR-04 staff variants                    |
| OPS-06         | RBAC                                  | UI-32, SCR-17                                   |
| OPS-07         | Notifications                         | UI-24, UI-42                                    |
| OPS-08         | Shift & Cash Reconciliation           | SCR-15                                          |
| OPS-09         | KOT Printing                          | UI-25, TEC-04                                   |
| MGT-01         | Unified Dashboard                     | SCR-10, UI-27, UI-28                            |
| MGT-02         | Inventory Tracking                    | SCR-13, UI-33                                   |
| MGT-03         | Recipe Costing                        | UI-34                                           |
| MGT-04         | Floor Plan                            | SCR-12, UI-30                                   |
| MGT-05         | Reservations                          | SCR-12                                          |
| MGT-06         | Scheduling & Time Clock               | SCR-14                                          |
| MGT-07         | Payroll & Tips                        | SCR-14 (payroll module)                         |
| MGT-08         | Supplier & PO                         | SCR-13 (procurement tab)                        |
| MGT-09         | Accounting & P&L                      | SCR-15                                          |
| MGT-10         | Multi-Branch                          | UI-02, UI-35                                    |
| MGT-11         | CRM                                   | SCR-16, UI-37                                   |
| MGT-12         | Loyalty Admin                         | SCR-16, UI-37                                   |
| MGT-13         | Reputation                            | UI-38                                           |
| MGT-14         | AI Insights                           | SCR-15                                          |
| MGT-15         | Omnichannel                           | SCR-17 (integrations)                           |
| MGT-16         | Menu & QR Builder                     | SCR-11, UI-31                                   |
| MGT-17         | Analytics                             | SCR-15, UI-29                                   |
| MGT-18         | Voice Session Analytics               | UI-36                                           |
| TEC-01         | Offline Mode                          | UI-26, UI-43                                    |
| TEC-02         | Self-Hostable                         | SCR-17 (deployment)                             |
| TEC-03         | Branch Payment QR Asset Management    | SCR-06, SCR-17                                  |
| TEC-04         | Thermal Printers                      | UI-25                                           |
| TEC-05         | PWA/Native                            | Global                                          |
| TEC-07         | Voice Pipeline                        | SCR-02, UI-08, UI-15                            |
| TEC-08         | Event Bus                             | All live screens                                |

---

## **5. Non-Functional Requirements**

| **Category**      | **Requirement**                                                                                                                                  |
| :---------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Performance**   | Menu load < 1.5 s on 3G; voice response < 1.5 s after end of speech; KDS ticket latency < 500 ms.                                                |
| **Availability**  | 99.9% uptime target; degraded (offline) mode for order taking and KDS.                                                                           |
| **Scalability**   | Multi-branch tenancy; per-branch isolation of menus, pricing, payment QR assets, staff, and reports.                                             |
| **Accessibility** | WCAG 2.1 AA; voice–text parity; keyboard operability on all staff/admin surfaces.                                                                |
| **Security**      | RBAC-protected payment QR upload and manual confirmation audit logs (no card processing / PCI-DSS scope); encrypted data at rest and in transit. |
| **Privacy**       | No voice recording retention without explicit consent; guest data export/deletion on request.                                                    |
| **Localization**  | Full string externalization; RTL support; locale-aware currency and tax.                                                                         |
| **Observability** | Logging of voice pipeline stages (STT confidence, intent, tool calls) for quality tuning.                                                        |

---

## **6. Release Phasing**

| **Phase**        | **Scope**                                                           | **Features**                                                                                                                                 |
| :--------------- | :------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------- |
| **MVP (P0)**     | Guest ordering + kitchen backbone + static QR checkout + core admin | CUS-01, 02, 04, 08, 09, 10, 12; OPS-01, 02, 03, 05, 06, 07, 09; MGT-01, 02, 04, 10, 16; TEC-03, 04, 08, 09; all P0 screens and UI components |
| **Phase 2 (P1)** | Voice layer + operational depth                                     | CUS-03, 05, 06, 11, 13, 14; OPS-04, 08; MGT-03, 05, 06, 09, 11, 17; TEC-01, 02, 05, 06, 07, 10                                               |
| **Phase 3 (P2)** | Differentiators                                                     | CUS-07; MGT-07, 08, 12, 13, 14, 15, 18                                                                                                       |

---

## **7. Assumptions & Open Questions**

| **#** | **Item**                                       | **Type**      | **Notes**                                                                                                                                                                            |
| :---- | :--------------------------------------------- | :------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Voice persona is per-branch configurable       | Assumption    | Derived from branch-scoped URL pattern.                                                                                                                                              |
| 2     | Voice ordering is Phase 2, not MVP             | Decision      | Reduces launch risk; tap flow is the MVP path.                                                                                                                                       |
| 3     | STT/TTS language coverage                      | Open question | Must match branch locales (e.g., Bengali + English).                                                                                                                                 |
| 4     | Voice recording retention policy               | Open question | Legal/privacy review required.                                                                                                                                                       |
| 5     | Static Payment QR upload & manual verification | Decision      | No payment gateway integration; restaurants upload their own payment QR image per branch (`SCR-17`), guests scan and pay externally (`SCR-06`), and staff verify receipt (`SCR-10`). |
| 6     | Multiple payment QR codes per branch           | Open question | Confirm whether a branch can upload multiple QR images (e.g., separate bKash, Nagad, and Bank QR tabs) or a single unified QR image.                                                 |
| 7     | Payroll module build vs. integrate             | Open question | MGT-07 may be integration rather than in-house.                                                                                                                                      |
| 8     | Offline KDS scope                              | Open question | Confirm local caching strategy per branch network reliability.                                                                                                                       |

---

## **8. Source References**

| **Ref** | **Source**                           | **Used For**                                                              |
| :------ | :----------------------------------- | :------------------------------------------------------------------------ |
| S1      | Original project reel (WebSoln Labs) | Base feature list (original draft)                                        |
| S2      | sholoaanabangali.com/branch-2        | Voice-first virtual waiter UI pattern, branch scoping, persona            |
| S3      | GitHub: ChefOS, BeepBite, URY        | Inventory, reservations, KDS routing, reporting, RBAC                     |
| S4      | GitHub: gradbot                      | Voice pipeline (STT/LLM/TTS), language switcher, quick replies            |
| S5      | GitHub: realtime-openai-ax           | Live cart/menu sync via event/observer pattern                            |
| S6      | GitHub: OrderWorder                  | Menu data injected into agent prompt for allergen accuracy                |
| S7      | Reddit / operator discussions        | 86'd-item sync, allergy notes to kitchen, human escape hatch, mobile menu |
| S8      | Industry buyer's guides              | Payroll, CRM segmentation, reputation management, data ownership          |

_End of document — Version 1.1_
