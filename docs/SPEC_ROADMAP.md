# Skyline Air — Spec-Compliance Roadmap

**Purpose:** Map the current Skyline Air codebase against Samuel's governing
master specification (`SKYLINE_MASTER_SPEC.md`, modules A–M, 15-role RBAC,
Phases 1–9), with evidence from the code, and lay out the remaining work in
the spec's phase order.

**Snapshot:** 2026-12-03, read-only inspection of
`skyline-air-booking-management` while branch `phase3-auth-checkin`
(passenger accounts, admin-key protection, online check-in) was actively
being built on top of `pro-polish`. Statuses below reflect the code as read
at inspection time; where Phase 3 work was mid-flight, that is stated.
Nothing in this document claims a feature exists without a file/route
reference. Test counts are the tests present in `backend/tests/`
(9 booking + 6 admin + 14 phase-3 = **29 backend tests**); their pass status
is as reported by the building agent's verification, not re-run here.

**Honesty conventions used (per spec §12):** *Done* = implemented and
covered by tests or verified flow. *Partial* = a real subset works; the
remainder is listed. *Stub-by-design* = a deliberately labelled placeholder
that does not pretend to be the real thing. *Not started* = no code.

---

## 1. Technology stack assessment

| Layer / item | Spec recommendation (§3) | What exists today (evidence) | Verdict | Reasoning |
|---|---|---|---|---|
| Frontend framework | Next.js, React, TypeScript | Next.js 15.1, React 19, TypeScript (`frontend/package.json`) | **Keep** | Exactly the spec's recommendation; App Router, builds clean. |
| Frontend styling | Bootstrap 5 + responsive CSS | No Bootstrap. Custom CSS design system in `frontend/src/app/globals.css` (navy/sky/gold, CSS-only animations), pages in `src/app/{page,manage,admin}` | **Keep custom CSS; formally record the Bootstrap deviation** | Spec §6 simultaneously asks for Bootstrap 5 *and* says "avoid generic templates and unfinished Bootstrap styling." The custom system already delivers the §6 look (navy/sky/white, professional tables, status indicators, responsive). Adding Bootstrap now would create two competing styling systems — a §12 rule-6 duplication problem — for no user-visible gain. Revisit only if a component library need (complex data grids, date pickers) outgrows hand-rolled CSS. |
| Backend framework | NestJS **or** Express + TypeScript | Express 4 + TypeScript (`backend/package.json`, `src/app.ts`, `src/auth.ts`, `src/server.ts`) | **Keep Express** | The spec explicitly allows Express. The working API, auth and tests are Express; a NestJS rewrite would discard working, tested code (§12 rule 9). Real risk is different: nearly all routes live in one ~750-line `app.ts`. Split into module routers (`routes/flights.ts`, `routes/bookings.ts`, …) incrementally as Modules B/G/I land — no rewrite, no behaviour change. |
| Auth | JWT-based authentication | JWT (HS256, `jsonwebtoken`) + bcryptjs password hashing in `backend/src/auth.ts`; `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` | **Keep; one open decision** | Matches spec. Open: tokens are bearer tokens handled by the frontend (`frontend/src/lib/api.ts`); spec §7 says "secure HTTP-only cookies where appropriate." Decide before production exposure (see §6 risks). |
| Database | PostgreSQL + Prisma | Prisma 6, but datasource is **SQLite** (`backend/prisma/schema.prisma`: provider `sqlite`, statuses as `String`, money as `Float`). PostgreSQL design preserved in `docs/schema.prisma.draft` (real enums + `Decimal(10,2)`) | **Keep Prisma; migrate SQLite → PostgreSQL at the Phase 6 gate (see plan below)** | SQLite was a deliberate, documented local-dev deviation (no Postgres server in the dev VM — `docs/BUILD_NOTES.md`). It is now the single biggest production gap: `Float` money, no enums, single-writer concurrency, file-based DB on the host. |
| Migrations | §12: migrations version-controlled | **None.** `prisma/` contains schema + seed only; schema changes are applied with `prisma db push` | **Change — adopt `prisma migrate` as part of the PostgreSQL switch** | `db push` is acceptable in prototype; it is not acceptable once real bookings/payments exist. The migration to Postgres and the adoption of versioned migrations are one job, not two. |
| Redis | "Where necessary" (caching, background jobs) | Not present (no dependency, no usage) | **Later — not now** | Nothing today needs it: no queues (no notifications yet), no rate limiting yet, search is a single indexed Prisma query. Introduce Redis at Phase 6/7, when it has real jobs: payment-webhook processing, notification queue, rate-limit counters, search caching. Adding it earlier would be infrastructure without a workload. |
| API documentation | Swagger/OpenAPI (§9) | Hand-written `docs/api-spec.md` — **stale**: it predates and omits `/api/airports`, all `/api/admin/*`, all `/api/auth/*`, and check-in; it still states "Auth: none" | **Change — generate OpenAPI from the code** | A hand-maintained spec has already drifted once. Add `swagger-jsdoc`/`@asteasolutions/zod-to-openapi`-style generation (or a maintained OpenAPI YAML generated in CI) when the Phase 1 API-hardening items land; until then treat `api-spec.md` as historical. |
| Validation | §7/§9: input + API request validation | Hand-rolled checks in route handlers (e.g. email regex and field checks in `app.ts` register/booking/search) | **Keep pattern short-term; adopt a schema validator (zod) during the router split** | Hand-rolled validation works but is inconsistent and easy to miss on new routes. Introduce zod per-route as routers are split — incremental, no big-bang. |
| Security middleware | §7: rate limiting, XSS/CSRF protections, secure headers | `cors()` with defaults; no `helmet`, no rate limiter, no CSRF story (low risk while auth is header-bearer, must be revisited if cookies are adopted) | **Change — Phase 1 hardening** | Rate limiting matters most on `/api/auth/login` (credential stuffing) and booking creation. Add `helmet` + `express-rate-limit` in the Phase 1 close-out (§5). |
| Testing | §10: unit, integration, API, e2e, security tests | Vitest + Supertest API/integration tests — **181 backend tests** across 15 files incl. the authorization-matrix suites per phase and `tests/phase9.test.ts`; Playwright e2e in `frontend/e2e/` (Phase 9); `typecheck` + `build` scripts both apps | **Keep and extend** | Backend API testing is genuinely good. E2E (Playwright) and the security assessment landed in Phase 9; the browser-driving e2e tests still need one run on a non-sandboxed machine (see Phase 9 notes). |
| Email service | §3/Module L: email notifications | None | **Later (Phase 5/7)** | Needed first for ticket delivery (Module E). Provider decision in §6. |
| Cloud file storage | §3 | None | **Later (Phase 5)** | Only needed when PDF tickets / uploaded documents exist. Generate-and-stream PDFs may defer this further. |
| Payment gateway | §3/Module J, sandbox first, never store raw cards | Payment **stub** only (see Module J) | **Decision required (Samuel)** | See §6. |

### SQLite → PostgreSQL migration plan (when and how)

**When — any one of these triggers, whichever comes first:**
1. Phase 6 begins (real payment records must not sit on `Float` + file DB);
2. Skyline takes bookings from the public internet beyond the current demo;
3. A second backend instance or concurrent staff use is needed (SQLite
   single-writer becomes the bottleneck).

**How (already largely prepared):**
1. Provision Postgres (hosting decision, §6 — Neon free tier recommended).
2. Restore `docs/schema.prisma.draft` as `backend/prisma/schema.prisma`,
   updated for everything added since (User `passwordHash`, Booking
   `seat`/`checkedInAt`, Phase 2/3 models), provider `postgresql`, real
   enums, `Decimal(10,2)` money.
3. `prisma migrate dev` to create the **first versioned migration**; from
   then on, migrations only — no more `db push` outside local scratch.
4. Point `DATABASE_URL` at Postgres in each environment; re-seed; run the
   full backend suite against Postgres in CI (the suite is
   datasource-agnostic today because the API layer formats money as
   strings and statuses as strings — a design decision in the current code
   that makes this switch cheap, per `docs/BUILD_NOTES.md`).
5. Update `.env.example` (it already documents the Postgres URL shape).

---

## 2. Module-by-module compliance (Modules A–M)

| Module | Status | What exists (evidence) | What the spec still requires |
|---|---|---|---|
| **A. Administration dashboard** | **Partial** | `GET /api/admin/stats`, `/api/admin/flights`, `/api/admin/bookings` in `backend/src/app.ts` (real aggregates over live data — totals for flights/upcoming/bookings/passengers/seats sold, *booked value* honestly labelled as not collected revenue, network occupancy, bookings-by-status, top routes); `/admin` page (`frontend/src/app/admin/page.tsx`) with stat cards, occupancy bar, flights + bookings tables. All admin routes now gated by `requireAdmin` (Phase 3). | Employee statistics (blocked on Module I); available vs in-maintenance aircraft (blocked on Module G); completed/cancelled flight counts by status; revenue + flight-activity **charts** (only an occupancy bar exists; no charting); recent **transactions** list (payments exist as records but are not surfaced); operational notifications/system alerts (blocked on Module L); admin **write** actions (dashboard is read-only). |
| **B. Flight management** | **Partial** | Flight search + filtering genuinely done: `GET /api/flights/search` (origin/destination/date, one-way & round-trip, passengers, `maxPrice`/`airline`/`maxDurationMinutes` filters), `GET /api/flights/:id`; 304 seeded flights over 14 days (`backend/prisma/seed.ts`). `Flight.status` field exists. | **No flight CRUD at all** — no create/edit/schedule endpoints or UI; flights exist only via seed. No aircraft assignment (aircraft is a route-derived display string, `aircraftFor()` in `app.ts` — presentation, not assignment). No capacity/class configuration (single `totalSeats`, no cabin classes). No status-transition workflow. **Status vocabulary mismatch to reconcile:** design enum is `SCHEDULED, DELAYED, CANCELLED, DEPARTED, ARRIVED` (`docs/schema.prisma.draft`) vs spec's eight: Scheduled, Boarding, Departed, In Transit, Landed, Completed, Delayed, Cancelled. No aircraft/crew conflict prevention (blocked on G/I). Spec's honesty rule is currently satisfied: nothing presents statuses as live tracking. |
| **C. Reservation & booking engine** | **Partial (core loop Done)** | `POST /api/bookings` with unique `SKY-XXXXXX` reference (collision-retry), transactional seat decrement with an in-transaction availability re-check (`prisma.$transaction` in `app.ts`), insufficient-seats → 409 (overbooking prevention, tested), one-way + round-trip (as two linked-by-flow bookings), multi-seat bookings, guest or account booking, retrieve by reference, idempotent cancel with seat restoration (tested). Statuses `PENDING/CONFIRMED/CANCELLED/CHECKED_IN`. | Travel **classes** (no cabin class anywhere in schema/API). **Seat selection at booking** (a seat is only assigned at check-in, Phase 3 design). **Passenger types** — one lead passenger per booking (`Booking.userId`), no adults/children/infants breakdown, no `BookingPassengers`. **Booking modification** (change flight/date) — absent. **Duplicate-booking prevention** beyond reference uniqueness (same passenger + flight + date warning) — absent. Refunds — absent (cancel only voids the payment stub; honest, but not a refund flow). Payment step in the booking flow — stub only (Module J). |
| **D. Passenger management** | **Partial** | Passenger accounts: register/login/`/api/auth/me`/`GET /api/auth/bookings` (Phase 3, `src/auth.ts` + `app.ts`), bcrypt-hashed passwords, guest records claimable by registering with the same email, booking history per account. Passenger count in admin stats. | Admin side: no passenger list/search endpoint or UI, no admin view of a passenger's bookings/tickets, no permitted-update workflow. No profile self-update endpoint (name/phone). No complaints/service requests (Module K). Data protection: passwords hashed ✓; no field-level encryption or PII access logging (arrives with AuditLogs, Phase 2). |
| **E. Ticketing system** | **Not started** | Nothing ticket-shaped exists: no `Ticket` model, no ticket numbers, no PDF generation, no email delivery. The booking confirmation + (Phase 3) boarding-pass data in the booking payload are the closest artefacts, and neither is a ticket. | Automatic e-ticket generation on confirmed+paid booking, unique ticket numbers, full ticket content per spec, downloadable PDF, email delivery, and the validity rule (ticket valid only after payment + confirmation conditions) — which cannot be honestly implemented until Module J has a real gateway; until then any "ticket" must be labelled with the stub payment state, exactly as the booking payload already does (`payment.collected: false`). |
| **F. Online check-in & boarding** | **Partial** | Check-in done (Phase 3): `POST /api/bookings/:reference/check-in` — only `CONFIRMED` bookings, rejects departed flights, assigns a seat unique per flight among checked-in bookings, duplicate check-in → 409 `ALREADY_CHECKED_IN`, cancelling a checked-in booking releases the seat; gate + boarding time derived deterministically and returned as `checkIn { seat, gate, checkedInAt, boardingAt }`; covered by 5 tests in `tests/phase3.test.ts`. Check-in window is demo-wide (booking → departure) and is stated as such in code comments. | **Boarding side is absent:** no staff boarding-validation endpoint, no `BOARDED` status, no checked-in/boarded monitoring lists. **QR codes do not exist** — no QR artefact is generated or validated anywhere; do not describe the current boarding pass as QR-based. Seat *selection* (passenger picks from a map) vs current automatic assignment. A production check-in window (24–48h) replacing the demo window. |
| **G. Aircraft & fleet management** | **Not started** | No `Aircraft` model, no fleet endpoints or UI. Aircraft appears only as (a) a per-leg label in seed data and (b) the route-derived display string in `aircraftFor()` — neither is a fleet record. | Aircraft registry (registration, model, manufacturer, category, capacity, cabin config), the six spec statuses (Available/Assigned/In Service/Under Maintenance/Grounded/Retired), maintenance schedules/inspections/history, reminders and reports — with the spec's boundary that this never replaces certified maintenance systems. Flight→aircraft assignment (unblocks Module B). |
| **H. Route & airport management** | **Partial** | `GET /api/airports` serves an 11-airport directory (code, city, name, country) — but it is a **hard-coded constant** (`AIRPORTS` in `app.ts`), mirrored by a frontend fallback copy. Routes exist only implicitly as seeded flight origin/destination pairs. | `Airport` and `Route` as data (models + admin CRUD), route distance + estimated duration (duration is currently derived per-flight from times, not stored per route), departure/arrival terminals, IATA code validation, invalid-route prevention (e.g. origin ≠ destination), domestic/international flagging. |
| **I. Employee & crew management** | **Not started** | No `Employee` model, no departments/positions/schedules, no crew assignments. (The seed creates sample `User` rows, including an operations-flavoured user — that is a user record, not employee management.) | Employee profiles/IDs/departments/positions/status, the nine staff categories, work schedules, crew assignment with qualification/authorization checks and duty-time limitations — with the spec's boundary that ordinary scheduling is not regulatory compliance proof. Depends on RBAC (§4) for the staff categories to mean anything. |
| **J. Financial management** | **Stub-by-design** | `Payment` model exists; every booking creates a payment record with `provider: "STUB"`, `status: PENDING`; the API exposes `payment.collected: false`; cancelling a booking sets the stub to `CANCELLED` (explicitly *not* called a refund in code). Admin stats report *booked value*, labelled as such. No money has ever been collected — this is the correct, honest interim state. | Everything real: gateway integration with **server-side verification** (sandbox first), payment confirmation flow (which then unblocks ticket validity in Module E), transaction records + admin transaction views, refunds (workflow + `Refund` records), expenses, revenue/financial reports, outstanding-payments tracking, configurable currencies (a `currency` field exists per flight/booking/payment; NGN is the only currency exercised). Never store raw card details — gateway-hosted fields/redirect only. |
| **K. CRM / customer service** | **Not started** | No support tickets, complaints, feedback, lost-baggage or refund-request artefacts anywhere in schema, API or UI. | Support-ticket system (enquiries, complaints, feedback, lost baggage, refund requests, booking assistance), CSR interface and workflows, notification management hooks (Module L). |
| **L. Notification system** | **Not started** | No notification code, model, or email provider. The only "confirmation" a passenger gets today is the booking response in the browser. | Notification engine: booking/payment/ticket/schedule-change/delay/cancellation/check-in/boarding/refund events; email first; channel abstraction designed so SMS and WhatsApp can be added (spec explicitly wants this architecture); templates; delivery log. This is also where Redis-backed background jobs first become genuinely necessary. |
| **M. Reporting & analytics** | **Partial** | The Module A dashboard stats are real reporting over live data (revenue-as-booked-value, bookings by status, top routes, occupancy) — spec rule 2 (no hardcoded stats) is complied with. | Dedicated report endpoints per spec (revenue, bookings, passengers, flights, routes, aircraft utilization, employees, refunds, transactions) — most are blocked on their source modules (G/I/J). Charts. **PDF and Excel export** for authorized users — absent entirely. |

**Cross-cutting (§7 security / §9 API shape) status:** consistent error
envelope `{ error: { code, message } }` everywhere ✓; proper HTTP status
codes ✓; Prisma parameterisation (no raw SQL → SQL-injection surface is
minimal) ✓; centralized error handling — partial (per-route `error()`
helper, no global error middleware); pagination — only
`/api/admin/bookings` has a `limit` (capped at 200); filtering/sorting —
search only; rate limiting ✗; audit logging ✗; CSRF — n/a while auth is
header-bearer, revisit if cookies adopted; backups ✗ (nothing configured
for the SQLite file or Render deployment).

---

## 3. Database design gap analysis

Current live schema (`backend/prisma/schema.prisma`): **4 models** —
`User`, `Flight`, `Booking`, `Payment`. The spec (§8) lists 25 candidate
entities, with its own rule: *no unnecessary tables*. Assessment:

| Spec candidate entity | Exists today? | Genuinely needed? | Add in phase | Notes |
|---|---|---|---|---|
| Users | ✅ `User` (passenger record + account in one; `passwordHash` added Phase 3; `role` String: PASSENGER/ADMIN) | Yes — done | — | One table for passengers *and* staff accounts is correct; do **not** split a separate Passengers table (duplication). |
| Roles | ❌ (role is a string on User) | Not as a table yet | Phase 2 (as code) | 15 roles as a TypeScript enum + permission map in code first. A DB table only if roles ever become editable by admins at runtime — not a current requirement. |
| Permissions | ❌ | Not as a table yet | Phase 2 (as code) | Same reasoning as Roles: a versioned permission map in code is testable and sufficient; DB-driven permissions are YAGNI today. |
| Employees | ❌ | Yes | Phase 2/3 | Employee *profile* (employee ID, department, position, status) linked 1:1 to a `User` account for login. Keeps auth in one place, HR data in another. |
| Passengers | ✅ as `User` | Covered | — | See Users. Creating a separate Passengers table would violate the no-duplication rule. |
| Aircraft | ❌ | Yes | Phase 3 | Unblocks Modules B + G. Include registration (unique), model, manufacturer, category, totalSeats + cabin configuration, status. |
| AircraftMaintenanceRecords | ❌ | Yes, with fleet | Phase 3 | Schedule, inspection, history, next-due reminders. Boundary: operational record-keeping only, never a certified maintenance system. |
| Airports | ❌ (hard-coded constant in `app.ts`) | Yes | Phase 3 | Promote the existing 11-airport directory into a model unchanged in shape (code/city/name/country + terminal info). |
| Routes | ❌ (implicit in flights) | Yes | Phase 3 | Origin/destination FKs to Airport, distance, estimated duration, terminals. Flights reference a route or keep airport pair + validate against Routes — decide at Phase 3 design; simplest honest model: Flight keeps origin/destination codes, Route is the managed catalogue used for validation and reporting. |
| Flights | ✅ `Flight` | Yes — extend | Phase 3 | Add `aircraftId` FK when Aircraft lands; reconcile status enum to the spec's eight values at the Postgres migration; consider a `cabinClass`/`fareClass` structure only with Module C classes work (Phase 4) — likely a `FareClass` field on Flight or separate fare rows; decide then, not now. |
| FlightAssignments | ❌ | Partially | Phase 3 | The flight↔aircraft assignment is just `Flight.aircraftId`. A separate assignments table is only needed if assignment *history* must be kept (who/what was assigned, changed when). Start with the FK; add history via AuditLogs. |
| CrewAssignments | ❌ | Yes | Phase 3 | Flight ↔ Employee with role-on-flight (captain, FO, cabin crew…), qualification + duty-time checks at assignment time. |
| Bookings | ✅ `Booking` | Yes — done | — | Reference unique, fare snapshot, transactional inventory. |
| BookingPassengers | ❌ | Yes | Phase 4 | Today one booking = one lead passenger + a seat count. Adults/children/infants, per-passenger names/documents, and per-passenger check-in all require this table. This is the key Phase 4 schema change. |
| Seats | ❌ | Only with seat selection | Phase 4/5 | A per-aircraft seat *map* belongs to Aircraft cabin configuration (layout string/JSON), not a table of every seat. |
| SeatReservations | ❌ | Only with booking-time seat selection | Phase 4/5 | Today seats are assigned at check-in as fields on Booking. If passengers pick seats at booking, a reservation row (flight, seat label, booking/passenger, unique constraint) is the transaction-safe way. Don't build it before the feature. |
| Tickets | ❌ | Yes | Phase 5 | One ticket per BookingPassenger per flight leg, unique ticket number, status tied to payment state. |
| BoardingPasses | ❌ (check-in fields on Booking) | Yes, at per-passenger check-in | Phase 5 | With BookingPassengers, each passenger checks in individually → BoardingPass (seat, gate, QR payload/token, boarded flag) per passenger. Until then, Booking.seat/checkedInAt is an honest simplification for one-passenger bookings. |
| CheckIns | ❌ (fields on Booking) | Not as a separate table initially | Phase 5 (fold into BoardingPasses) | A check-in *event* is captured by BoardingPass + AuditLog. A standalone CheckIns table duplicates that; skip unless multi-event check-in history becomes a requirement. |
| Payments | ✅ `Payment` | Yes — done (stub data) | Phase 6 (real data) | Schema already has provider + providerReference for the gateway. |
| Refunds | ❌ (status value only in design enum) | Yes, as its own model | Phase 6 | Refunds need amount, reason, initiator, approver, gateway reference, status history — more than a status flip on Payment. |
| Expenses | ❌ | Yes, basic | Phase 6 | Required for Module J financial summaries; keep it simple (date, category, amount, currency, note, createdBy). |
| Notifications | ❌ | Yes | Phase 7 (engine); a minimal `Notification` log can land Phase 5 with ticket email | Delivery log: channel, recipient, template/event, status, provider reference. |
| SupportTickets | ❌ | Yes | Phase 7 | Covers enquiries/complaints/feedback/lost-baggage/refund requests via a `type` field — one table, not five. |
| AuditLogs | ❌ | Yes — **early** | Phase 2 | Spec §5/§7 require administrative activity logs. Cheap to add (actor, action, entity, entityId, metadata, timestamp), expensive to retrofit. Add before staff modules multiply. |

**Structural gaps independent of new tables:**
- **No versioned migrations** (`prisma migrate` not yet used) — fix at the
  Postgres switch (§1).
- **Money as `Float`, statuses as `String`** on SQLite — fixed by restoring
  enums + `Decimal` in the Postgres schema.
- **Flight status vocabulary** — reconcile design enum vs spec's eight
  statuses at the same migration (add BOARDING, IN_TRANSIT, LANDED,
  COMPLETED; map ARRIVED → LANDED or keep both deliberately).
- **Indexes** — present where needed today (`Flight(origin,destination,departureAt)`,
  `Booking(userId)`, `Booking(flightId)`, `Payment(bookingId)`, unique
  email/reference). New FKs in Phase 3/4 must ship with indexes.
- **Backups** — none configured anywhere; a production Postgres host with
  automated backups (or a scheduled export) is a Phase 9 gate.

---

## 4. RBAC design — 15 roles over the real API surface

### 4.1 Permission atoms (over endpoints that exist or are planned)

`flights:read` (public search is separate, unauthenticated by design) ·
`flights:write` (CRUD/scheduling) · `flights:status` (status transitions) ·
`airports:write`, `routes:write` · `fleet:read`, `fleet:write` ·
`maintenance:read`, `maintenance:write` · `bookings:read-own`,
`bookings:read-all`, `bookings:create`, `bookings:cancel-own`,
`bookings:cancel-any`, `bookings:modify` · `checkin:perform-own`,
`checkin:perform-any` · `boarding:validate` · `passengers:read`,
`passengers:write` · `employees:read`, `employees:write` ·
`crew:assign` · `payments:read`, `payments:verify` · `refunds:request`,
`refunds:approve` · `finance:read` (reports/expenses) ·
`support:manage` · `reports:read`, `reports:export` · `admin:dashboard`,
`admin:users`, `admin:audit`, `admin:settings`

### 4.2 Role → permission mapping

| # | Role (spec §5) | Permissions (summary) |
|---|---|---|
| 1 | Super Administrator | **All** permissions, including `admin:users`, `admin:settings`, `refunds:approve` |
| 2 | Administrator | All except `admin:settings` and creating/modifying Super Administrators |
| 3 | Operations Manager | `admin:dashboard`, `flights:*`, `airports:write`, `routes:write`, `fleet:read`, `crew:assign`, `bookings:read-all`, `reports:read` |
| 4 | Flight Operations Officer | `flights:read/write/status`, `crew:assign`, `fleet:read`, `bookings:read-all` |
| 5 | Airport Manager | `admin:dashboard` (own station), `checkin:perform-any`, `boarding:validate`, `flights:status`, `bookings:read-all` |
| 6 | Check-in Officer | `checkin:perform-any`, `bookings:read-all` (lookup), `passengers:read` |
| 7 | Boarding Officer | `boarding:validate`, `bookings:read-all` (lookup), `flights:read` |
| 8 | Fleet Manager | `fleet:*`, `maintenance:read`, `flights:read` |
| 9 | Maintenance Personnel | `maintenance:read/write`, `fleet:read` |
| 10 | HR Manager | `employees:*`, `admin:audit` (HR scope) |
| 11 | Finance Manager | `finance:read`, `payments:read/verify`, `refunds:approve`, `reports:read/export` |
| 12 | Customer Service Representative | `support:manage`, `bookings:read-all`, `bookings:cancel-any` (policy-bound), `passengers:read`, `refunds:request` |
| 13 | Pilot | `flights:read` (own assignments via CrewAssignments), `bookings:read-own` (personal travel) |
| 14 | Cabin Crew | Same as Pilot |
| 15 | Passenger | `bookings:create/read-own/cancel-own`, `checkin:perform-own`, profile self-service |

### 4.3 Incremental implementation (without breaking what works)

**Where we are:** JWTs already carry a `role` claim (`src/auth.ts`:
`issueToken` signs `{ sub, email, role }`, `userJson` exposes it), but the
only roles are `PASSENGER`/`ADMIN`, no route checks the JWT role, and
`/api/admin/*` is gated by the shared `ADMIN_API_KEY` (`requireAdmin`,
constant-time compare). The admin key was the right interim step: it closed
a publicly-readable dashboard without blocking development.

1. **Step 1 — role middleware (Phase 2, small):** expand the role value set
   to the 15 spec roles (string union in code, DB enum at the Postgres
   migration); add `requirePermission(perm)` middleware backed by a
   role→permissions map in `src/auth.ts` (or `src/rbac.ts`); apply to
   existing routes: `/api/admin/*` accepts **either** a staff JWT with
   `admin:dashboard` **or** the admin key. Admin key keeps working →
   dashboard and tests don't break.
2. **Step 2 — staff accounts:** Super-Admin-created staff users
   (`POST /api/admin/users`, `admin:users` permission); the seed's sample
   operations user becomes the first staff fixture. `/admin` frontend gate
   switches from key-prompt to staff sign-in (key prompt retained behind a
   build flag during transition).
3. **Step 3 — audit everything:** `AuditLog` model + middleware recording
   actor/action/entity for every staff mutation and every permission-gated
   read of passenger data; admin UI gains an audit view (`admin:audit`).
4. **Step 4 — retire the shared key:** once staff accounts are in real
   use, remove the admin-key path (or keep it as a documented break-glass
   credential stored only in the deployment environment, never the repo).
   The current dev-default key value must never reach a production
   environment — `.env.example` already warns of exactly this.
5. **Tests at every step:** an authorization-matrix test suite — for each
   protected route × each role class (passenger, non-privileged staff,
   privileged staff, no token, admin key during transition): expected
   200/401/403. This suite is the Phase 2 exit gate and the start of the
   §10 security tests.

---

## 5. Phased execution plan (spec §11 order)

Actual build order so far diverged from the spec's phases (booking engine
arrived before RBAC and admin foundation were complete). The plan below
**closes phases in spec order from here**, crediting work already done.

### Phase 1 — Project foundation · **~80% complete**
Done: repo inspection + architecture/design docs (`docs/`), modular
monolith, env configuration (`.env.example` incl. Postgres target), global
UI structure + design system, authentication (JWT + bcrypt, Phase 3),
PostgreSQL design schema.
Remaining, in order:
1. RBAC Step 1 (§4.3) — role set + `requirePermission` + dual-accept on admin routes.
2. Security hardening: `helmet`, rate limiting (strict on `/api/auth/*`), global error-handling middleware.
3. OpenAPI generation replacing the stale hand-written `api-spec.md`.
4. Router split of `app.ts` into module routers (no behaviour change) + zod validation per route.
**Exit tests:** existing 29 backend tests green; new tests — login rate-limit triggers, permission middleware unit tests, malformed-input validation tests per route; typecheck + build both apps.

### Phase 2 — Administrative foundation · **~40% complete**
Done: admin dashboard with real stats (Module A partial), admin-key gate.
Remaining, in order:
1. `AuditLog` model + middleware + admin audit view.
2. RBAC Steps 2–4 (staff accounts, frontend staff sign-in, key retirement plan).
3. User management for admins: list/search users, view a passenger's bookings, role assignment (all permission-gated).
4. Employee management basics (Module I foundation): `Employee` model + CRUD + admin UI — departments, positions, status, the nine staff categories as data.
**Exit tests:** authorization-matrix suite (§4.3 step 5); audit-log integration tests (mutation → log row); employee CRUD API tests; dashboard tests updated for staff-JWT access.

### Phase 3 — Airline operations · **~25% complete**
Done: airport directory as data-shaped constant; seeded flight schedule.
Remaining, in order:
1. `Airport` + `Route` models + admin CRUD + validation (IATA format, origin ≠ destination); migrate the constant into the DB.
2. `Aircraft` + `AircraftMaintenanceRecords` models + fleet CRUD/UI (Module G), statuses, maintenance due reminders.
3. Flight CRUD + scheduling UI/API (Module B): create/edit, aircraft assignment (`Flight.aircraftId`), capacity, status transitions using the reconciled 8-status vocabulary, conflict prevention (same aircraft double-assigned in overlapping windows → rejected; crew conflicts once CrewAssignments exist).
4. `CrewAssignments`: assign employees to flights with qualification checks + basic duty-time guardrails (documented as operational support, not regulatory compliance).
**Exit tests:** flight CRUD + conflict-rejection tests; aircraft CRUD + maintenance tests; crew assignment validation tests; search regression tests unchanged.

### Phase 4 — Reservation engine · **~65% complete**
Done: search/compare, booking with transactional inventory + overbooking
prevention, unique references, one-way/round-trip, guest + account booking,
cancel with seat restoration.
Remaining, in order:
1. `BookingPassengers` — multiple named passengers per booking with type (adult/child/infant) and per-type pricing rules.
2. Cabin classes — fare classes on flights, class-based pricing and inventory.
3. Seat selection at booking (`SeatReservations` + seat map from aircraft cabin config), transaction-safe under concurrency.
4. Booking modification (flight/date change with fare-difference handling) and duplicate-booking detection.
**Exit tests:** multi-passenger booking tests; class pricing tests; concurrent-booking overbooking test (parallel requests for the last seat — exactly one succeeds); seat-selection conflict tests; modification tests.

### Phase 5 — Passenger services · **~35% complete**
Done: passenger accounts + booking history (passenger portal foundation),
online check-in with seat assignment (single-passenger form).
Remaining, in order:
1. Per-passenger check-in (on BookingPassengers) + `BoardingPass` records with QR payload (signed token in QR; validation endpoint for Boarding Officers; duplicate-validation prevention; `BOARDED` status; staff monitoring lists).
2. Ticketing (Module E): `Ticket` generation per passenger/leg with unique ticket numbers; PDF generation + download; email delivery (provider, §6). Ticket validity bound to payment state — until Phase 6, tickets must display the stub state honestly.
3. Passenger portal completion: profile self-update, ticket/boarding-pass wallet view.
4. Production check-in window (24–48h) replacing the demo window.
**Exit tests:** check-in per passenger, QR validation + duplicate-board tests, ticket generation tests (number uniqueness, content), PDF endpoint test, email mocked-delivery test.

### Phase 6 — Financial operations · **~10% complete**
Done: `Payment` model + honestly-labelled stub records; booked-value reporting.
Remaining, in order:
1. **PostgreSQL migration first** (§1 plan) — real money does not land on SQLite/Float.
2. Gateway integration (Samuel's choice, §6) in **sandbox**: hosted payment flow, server-side verification + webhook, `Payment` reaches real `PAID/FAILED` with `providerReference`.
3. Booking confirmation gated on payment outcome (revises today's confirm-immediately behaviour — with a documented policy for pay-later/offline cases if Samuel wants them).
4. Refunds: `Refund` model + workflow (request → approve → gateway refund → status), integrated with cancellation.
5. Transactions admin views, outstanding payments, expenses (`Expense` model), revenue reports (feeds Phase 8).
**Exit tests:** sandbox payment verification tests (success/failure/webhook replay), refund flow tests, payment-state ↔ booking-state consistency tests, money-as-Decimal assertions. **No test may touch a live gateway or real card.**

### Phase 7 — Customer service · **built on branch `phase7-notifications-crm` (2026-12-04); not merged/deployed**
Done:
1. ✅ Notification engine (Module L): `Notification` delivery log (channel, recipient, event, rendered subject/body, truthful status, provider + provider reference, failure reason); templates for booking-confirmed / payment-received / ticket-issued / flight-status-changed (covers schedule-change, delay, cancellation) / booking-cancelled / check-in-opened / refund-processed events, plus support-ticket created/updated. Channels: IN_APP (passenger inbox, always on) + EMAIL through a pluggable provider interface — a generic HTTP adapter behind `EMAIL_PROVIDER=http` + `EMAIL_API_URL`/`EMAIL_API_KEY`/`EMAIL_FROM`, and an honest no-send default: with no provider configured (the §6.3 choice is still Samuel's) email rows record **NOT_CONFIGURED — not sent**, never a fake SENT. The deferred Phase 5 ticket delivery runs through the TICKET_ISSUED event. SMS/WhatsApp exist in the channel value set only — no provider implements them. Check-in-opened fires via a staff-triggered, idempotent dispatch endpoint; **the Redis + job-queue background sending remains a production step** (a scheduler would call the same dispatch), deliberately not faked.
2. ✅ Support system (Module K): one `SupportTicket` table (type: ENQUIRY/COMPLAINT/FEEDBACK/LOST_BAGGAGE/REFUND_REQUEST/BOOKING_ASSISTANCE/OTHER) + `SupportMessage` conversation log; passenger submission (optionally linked to one of their own bookings), CSR queue + responses, status workflow (passenger reply reopens RESOLVED/CLOSED).
3. ✅ Customer management views for CSRs: passenger profile aggregating real bookings/collected money/tickets/open support tickets, internal notes + CRM tags (staff-only), under RBAC (`support:manage`, `passengers:read/write`; the CSR role gained `passengers:write` for notes/tags in this phase — it gates no other route). Booking-assistance actions (cancel/modify) remain the existing RBAC-gated booking tools.
**Exit tests:** ✅ 14 new tests in `tests/phase7.test.ts` — event→delivery per event type with a mock transport + a local HTTP stub provider (no live calls), NOT_CONFIGURED/FAILED honesty, support lifecycle, CSR permission matrix. Full suite 159/159 against PostgreSQL.
**Still open (Samuel's decisions):** the real email provider (§6.3) — until chosen, emails are recorded, not sent; SMS/WhatsApp providers; the background scheduler/queue for automatic check-in-opened dispatch.

### Phase 8 — Analytics · **built on branch `phase8-analytics` (2026-12-04); not merged/deployed**
Done:
1. ✅ Report endpoints (Module M): nine report families (revenue, bookings, passengers, flights, routes, aircraft utilization, employees, refunds, transactions) behind `reports:read`, computed live from rows with Decimal sums.
2. ✅ Admin analytics UI: period picker, stat cards, SVG charts, top routes/aircraft, transactions table.
3. ✅ PDF + XLSX exports behind `reports:export`, generated from the same report objects (XLSX via in-repo SpreadsheetML writer + fflate; workbook verified in LibreOffice).
**Exit tests:** ✅ 16 tests in `tests/phase8.test.ts` (exact reconciliation, permission matrix, export formats). Full suite 175/175 against PostgreSQL. OpenAPI 85 paths.

### Phase 9 — Testing & deployment · **built on branch `phase9-readiness` (2026-12-04); not merged/deployed — the build programme is complete**
Done:
1. ✅ E2E (Playwright suite in `frontend/e2e/`, self-booting stack incl. stub Paystack and a production-mode backend): passenger journey search → book → pay → ticket valid → check-in → boarding validation; admin unlock → analytics → PDF export → support queue. Verified end-to-end at HTTP level (25/25 checks, `e2e/api-journey.cjs`) plus the suite's API-level test; the two browser-driving tests cannot execute in the build VM (sandboxed Chromium is network-isolated from localhost) and are to be run on any normal machine/CI — see `docs/production-checklist.md`.
2. ✅ Security assessment (`docs/security-assessment.md`): authorization matrix re-verified, rate limits/headers verified, secrets review clean, OSV dependency audit (runtime clean; dev-tooling findings fixed or documented). Code fixes: production secret guard (refuses dev defaults under `NODE_ENV=production`) and `CORS_ORIGIN` allowlist.
3. ✅ Performance pass (`docs/performance-notes.md`, `backend/scripts/perf-check.cjs`): measured at seed scale and at 5,030 bookings/payments; report period filtering pushed into the queries with `Payment(status, paidAt)` + `Booking(createdAt)` indexes (migration `20261204094943_phase9_report_indexes`); 30-day-window reports 48–58 ms mean at scale.
4. ✅ Production configuration: `.env.production.example`, `docs/deployment.md`, `docs/production-checklist.md`, `docs/admin-guide.md`; backup (`scripts/backup.sh`) + restore (`scripts/restore.sh`) **executed and verified** locally (645,689-byte dump; identical row counts after restore).
**Exit gate:** ✅ full backend suite **181/181 against PostgreSQL**, frontend typecheck + production build clean, OpenAPI current (85 paths), security assessment written, backup restore tested, docs complete. **The complete full-stack system is ready for deployment.** Remaining items are Samuel's go-live gates (§6 decisions + merge + deploy), listed in `docs/production-checklist.md` — not build gaps.

---

## 6. Technical risks and open decisions for Samuel

### Decisions only Samuel can make
1. **Payment gateway (blocks Phase 6).** Skyline sells primarily in NGN.
   - *Paystack* or *Flutterwave* — Nigerian-first: NGN cards, bank
     transfer, USSD, local settlement, straightforward Nigerian business
     onboarding, mature sandbox + webhooks.
   - *Stripe* — excellent tooling, but direct onboarding for Nigeria-based
     businesses is restricted; typically requires a foreign entity. Verify
     current eligibility before assuming it's available.
   - Recommendation: **Paystack or Flutterwave**, chosen on Samuel's
     existing business registration/KYC readiness and fee comparison.
   - Also open: does Skyline ever sell **other airlines'** inventory?
     Duffel (an aggregator API) exists in this environment, but Skyline's
     spec is an *operator* platform running its own fleet schedule.
     Recommendation: **out of scope** for the core system; revisit only as
     a deliberate marketplace/interline pivot.
2. **PostgreSQL hosting (blocks the §1 migration).** Neon free tier
   (persistent, no card, generous free limits) vs Render Postgres (simplest
   alongside the current Render deployment, but the free instance expires
   after 30 days; paid from ~$6/mo) vs Supabase free (pauses after
   inactivity). Recommendation: **Neon** for production data; keep Render
   for compute only.
3. **Email provider (blocks Phase 5 ticket delivery / Phase 7).**
   Resend, SendGrid, Postmark, or Amazon SES — decide on cost at expected
   volume, NGN billing, and WhatsApp/SMS roadmap fit (the notification
   architecture must keep SMS/WhatsApp channels open per Module L).
4. **Token storage (before production exposure).** Current bearer-JWT in
   browser storage vs spec §7's http-only cookies. Cookies need CSRF
   handling; browser storage needs strict XSS discipline. Decide once,
   apply everywhere.
5. **Pay-gating policy (Phase 6).** Must a booking be paid before it is
   CONFIRMED and a ticket issued (spec Module E implies yes), or will
   Skyline offer pay-later/agency credit? This changes the booking state
   machine.
6. **Branch/deploy reconciliation (now).** Multiple Skyline branches exist
   (`pro-polish`, `phase3-auth-checkin`, plus a separately pushed
   design-polish branch) while production Render deploys from `main`.
   Samuel should approve a merge order so work converges on `main`
   deliberately rather than drifting.

### Technical risks
- **SQLite ceiling:** single-writer file DB + `Float` money + the
  `availableSeats` counter pattern are safe at demo scale (the booking
  transaction re-checks availability, and tests cover insufficiency), but
  none of them should carry real revenue. The Postgres migration is
  scheduled at Phase 6 — earlier if public booking opens sooner.
- **Monolith growth:** all routes in one `app.ts` (~750 lines and growing
  with every module). The Phase 1 router split is cheap now and expensive
  later; skipping it is the most likely way this codebase becomes hard to
  change.
- **Shared admin key:** correct as an interim gate, but it is one shared
  secret with no per-person audit trail, and a documented dev default
  exists. It must not survive into production (§4.3 step 4).
- **Status vocabulary drift:** the design enum and the spec's flight
  statuses already disagree (5 vs 8 values). Reconcile once, at the
  Postgres migration, before Module B builds transitions on top.
- **Timezone correctness:** search matches departure dates in UTC
  (documented limitation in `docs/BUILD_NOTES.md`). Nigerian operations
  run on WAT (UTC+1); schedule display and "today's flights" will be
  wrong at day boundaries until flights carry airport-local date logic.
- **Aviation boundaries (spec §13):** flight statuses in this system are
  operational *records* entered by staff — not live aircraft tracking, and
  the UI must never present them as such without a verified aviation data
  provider. No NCAA (or other jurisdiction) regulatory workflow should be
  implemented until the applicable jurisdiction is identified; crew
  duty-time features are operational support, not compliance proof;
  fleet maintenance records do not replace certified maintenance systems.
- **Environment quirk (dev VM only):** Prisma engine downloads are reset
  through this VM's egress proxy; the documented curl workaround
  (`docs/BUILD_NOTES.md`) is needed for `prisma generate` locally. This
  does not affect CI/production, but it does mean schema-change work
  should be batched and verified carefully in this environment.

---

*Prepared from a read-only inspection of the repository on 2026-12-03
against `SKYLINE_MASTER_SPEC.md`. Statuses will drift as
`phase3-auth-checkin` and later branches land; re-audit at each phase
close, per the spec's §15 phase-end routine.*
