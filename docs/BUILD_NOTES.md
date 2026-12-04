# Skyline Air — Build Notes (Phase 2)

Status: Local build, 2026-12-03. **Nothing has been pushed to GitHub.**
Samuel reviews this locally first.

## What was built

Phase 1 design documents (in this `docs/` folder):

- `mvp-scope.md` — MVP = flight search + booking end-to-end only.
- `functional-requirements.md` — MVP functional requirements (FR-… IDs).
- `database-design.md` + `schema.prisma.draft` — core models (User, Flight,
  Booking, Payment-modelled-only), enums, booking reference format
  `SKY-XXXXXX`.
- `api-spec.md` — REST sketch: search, flight details, create/get/cancel
  booking, `/health`.

Phase 2 scaffold + first thin slice, following the README's proposed
folder structure:

```text
backend/    Node + Express + TypeScript, Prisma, Vitest + Supertest
  prisma/schema.prisma   real schema (SQLite local-dev version, see below)
  prisma/seed.ts         6 clearly-sample flights (dates relative to run day)
  src/app.ts             /health, flight search, flight by id,
                         create booking, get booking by reference, cancel
  src/server.ts          entrypoint (PORT, default 4000)
  tests/booking.test.ts  search + booking + cancellation tests
frontend/   Next.js (App Router) + React + TypeScript
  src/app/page.tsx       search form -> results -> booking form -> reference
database/   (README's proposed folder) — the live schema currently lives in
            backend/prisma/ for Prisma defaults; this remains the intended
            home for schema/seed organisation as the project grows.
docs/       design docs + this file
```

## The SQLite deviation (important)

There is **no PostgreSQL server available in this development VM**, so to
make the slice actually run and be testable here, the local Prisma schema
(`backend/prisma/schema.prisma`) uses **SQLite**:

- datasource provider `sqlite`, `DATABASE_URL="file:./dev.db"`;
- Prisma's SQLite connector has no enums or Decimal, so enum fields are
  `String` with the design values/defaults, and money fields are `Float`.

The **production target remains PostgreSQL per the README**, and the
canonical design schema with enums + `Decimal` is preserved in
`docs/schema.prisma.draft`. Switching back = point `DATABASE_URL` at
Postgres, restore that schema as `prisma/schema.prisma`, and run
`prisma db push` / migrate. No application code changes are needed: the API
layer already formats money as strings and treats statuses as strings.

## How to run it

Backend (terminal 1):

```bash
cd backend
cp .env.example .env
npm install
npx prisma generate
npx prisma db push        # creates dev.db from the schema
npm run seed              # loads the sample flights
npm run dev               # http://localhost:4000  (or: npm run build && npm start)
```

Frontend (terminal 2):

```bash
cd frontend
cp .env.example .env.local
npm install
npm run dev               # http://localhost:3000
```

Tests and checks (backend):

```bash
cd backend
npm test                  # pretest resets+seeds a separate test.db, then Vitest
npm run typecheck
npm run build
```

Frontend checks: `npm run typecheck` and `npm run build` in `frontend/`.

## Verified results (run in this VM, 2026-12-03)

- Backend tests: **9 passed, 0 failed** (Vitest + Supertest:
  health, search ×3, booking create/get/404/cancel/idempotent-cancel/
  insufficient-seats).
- Backend typecheck: clean. Backend build (`tsc`): succeeds.
- Frontend typecheck: clean. Frontend build (`next build`): succeeds —
  home route prerendered (1.53 kB, 104 kB first load).
- Curl-verified live flow against the seeded backend:

```text
GET  /health                                  -> { "status": "ok", "service": "skyline-air-backend" }
GET  /api/flights/search?origin=LOS&destination=ABV&date=2026-12-10
     -> SA100, SA102, SA400, ... with fares and availability
POST /api/bookings  { flightId: SA100, seats: 2, passenger{...} }
     -> 201, reference "SKY-0S9UB0", status CONFIRMED,
        totalAmount "90000.00" NGN, availableSeats 120 -> 118
GET  /api/bookings/SKY-0S9UB0                 -> the same booking
POST /api/bookings/SKY-0S9UB0/cancel          -> status CANCELLED
GET  /api/flights/<SA100 id>                  -> availableSeats back to 120
```

## Environment limitation encountered (Prisma engines, this VM only)

In this VM, `npm install` for the backend failed repeatedly in the
`@prisma/engines` postinstall: its Node-based engine download was reset
(ECONNRESET) through the VM's egress proxy, while the same files download
fine with curl. Workaround used here:

1. `npm install --ignore-scripts` in `backend/`.
2. Download `libquery_engine.so.node.gz` and `schema-engine.gz` for the
   installed engines version (from `node_modules/@prisma/engines-version`)
   and platform `debian-openssl-3.0.x` from `binaries.prisma.sh` with curl,
   unpack them into `node_modules/@prisma/engines/` as
   `libquery_engine-debian-openssl-3.0.x.so.node` and
   `schema-engine-debian-openssl-3.0.x` (chmod +x the latter).
3. Run Prisma commands with:
   `PRISMA_QUERY_ENGINE_LIBRARY=<abs path to the libquery engine file>` and
   `PRISMA_SCHEMA_ENGINE_BINARY=<abs path to the schema-engine file>`
   (needed for `prisma generate`, `prisma db push`, and the `pretest`
   script in this VM).

This is an environment quirk, not a project defect: on a normal dev
machine / CI, plain `npm install` fetches the engines itself and none of
this is needed. `node_modules/` is gitignored, so none of it is committed.

## Scope kept tight (per plan)

No payments (Payment model exists in the schema only), no authentication
(passenger identity = record matched by email; auth is the noted next
step), no admin dashboard, no flight-management UI/API, no notifications.

## Known limitations of this slice

- Search dates are matched in UTC on the flight's departure timestamp;
  timezone-correct "local departure date" handling is future work.
- `availableSeats` is a stored counter updated in a transaction with the
  booking — adequate for the MVP, revisit under real concurrency.
- Sample flights use NGN fares and Nigerian airport codes (LOS, ABV, PHC,
  KAN) as sample data only.
- The frontend has no booking lookup/cancel page yet; view/cancel is
  available via the API (docs/api-spec.md).

---

## Pro-polish pass (2026-12-03, branch `pro-polish` — not pushed/deployed)

Frontend + backend taken from the MVP slice to a professional,
airline-grade product surface:

- **Frontend redesign** (`frontend/src/`): new design system in
  `globals.css` (navy/sky/gold palette, CSS-only animations — hero
  gradient + flying plane, entrance fades, hover lifts, shimmer
  skeletons, animated confirmation), shared `lib/api.ts`, sticky header
  with nav and footer. Home page: hero + trip-type/passenger search with
  airport dropdowns and swap, flight cards with route timeline, price and
  seat badges, round-trip booking (two bookings), passenger details with
  price summary and an explicit demo-payment notice, animated
  confirmation with booking reference(s). New `/manage` page (retrieve +
  cancel with confirm step) and `/admin` operations dashboard (stat
  cards, network occupancy bar, bookings-by-status, busiest flights,
  flights table with per-flight occupancy, latest bookings table).
- **Backend additions** (`backend/src/app.ts`): `GET /api/airports`
  (served-airport directory), `GET /api/admin/stats`,
  `GET /api/admin/flights`, `GET /api/admin/bookings`. Bookings now create
  a **payment stub** record (`provider: "STUB"`, `status: PENDING`,
  `collected: false` in the API response) which is set to `CANCELLED`
  when the booking is cancelled — no payment provider is integrated and
  no money is collected. Flight responses include a derived `aircraft`
  type (route-based; the schema has no aircraft column in this build).
  Admin endpoints are read-only and unauthenticated, as before — they
  must sit behind real admin auth before public production exposure
  (docs/api-spec.md).
- **Seed** (`backend/prisma/seed.ts`): 304 sample flights over 14 days —
  Nigerian domestic network (LOS/ABV/PHC/KAN/ENU), Accra regional, and
  London/Dubai/New York/Atlanta/Johannesburg long-haul, with varied
  aircraft, seat counts and fares — plus 8 sample passengers, an ops
  admin user and 10 sample bookings (CONFIRMED/PENDING/CANCELLED) so the
  dashboard shows a living system.
- **Tests**: 15 passing (9 original + 6 new in `tests/admin.test.ts`).
  A `backend/vitest.config.ts` now pins tests to the prepared `test.db`
  and runs test files sequentially — the two test files share one SQLite
  database and each file's `beforeEach` resets bookings/users, so
  parallel files corrupted each other's data (and, before this, the app
  under test silently fell back to the `.env` dev database).
- Verified locally end-to-end with curl: search → book (SKY- ref,
  payment stub PENDING) → retrieve → cancel (seats restored, stub
  CANCELLED), plus all admin endpoints; production frontend build passes
  and all three routes serve 200.

---

## Phase 3 (2026-12-03, branch `phase3-auth-checkin` — not pushed/deployed)

Accounts, admin security, and online check-in, following the Phase 2
patterns (single-file `src/app.ts` API + new `src/auth.ts`, shared
`frontend/src/lib/api.ts` client).

### What was added

- **Passenger accounts** (`backend/src/auth.ts`, routes in `app.ts`):
  `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`,
  `GET /api/auth/bookings` ("My bookings"). Passwords are bcrypt-hashed
  (`bcryptjs`, cost 10) — only the hash is stored, in the new
  `User.passwordHash` column (nullable: guest passenger records have
  none). Sessions are JWTs (HS256, `jsonwebtoken`, 7-day expiry) sent as
  `Authorization: Bearer <token>`. Registering with the email of an
  existing guest passenger record **claims** it — the account inherits
  that record's earlier guest bookings. Booking creation accepts an
  optional bearer token: signed-in bookings link to the account (the
  passenger block may be omitted); guest booking by reference works
  exactly as before. Frontend: new `/account` page (register/sign-in,
  My bookings list with per-booking manage/check-in links), nav gains
  "My trips", and the shared API client attaches the stored token
  (localStorage) automatically.
- **Admin protection**: every `/api/admin/*` route now requires the
  admin API key in the `x-admin-key` header (`requireAdmin`, constant-time
  comparison) — 401 `ADMIN_KEY_REQUIRED` without/with a wrong key. The
  frontend `/admin` page is gated: no key → locked panel asking for the
  key; the key is kept in **sessionStorage only** and sent as the header;
  a rejected key clears it and returns to the locked state; a Lock button
  forgets it. This is a shared operations key, not per-admin accounts.
- **Online check-in + boarding pass**: `POST /api/bookings/:reference/check-in`
  for CONFIRMED bookings. Demo window: **check-in is open any time from
  booking until departure** (stated in the UI; production would open
  24–48h before). Assigns one seat per booking (the named passenger),
  deterministic and unique per flight among checked-in bookings
  (reference-derived starting point in the cabin, walking forward past
  taken seats; format `14A` from the flight's seat capacity), sets status
  `CHECKED_IN` + `checkedInAt`, and derives a stable gate from the flight
  number. Duplicate check-in → 409 `ALREADY_CHECKED_IN`; cancelled/other
  statuses → 409 `NOT_CHECKABLE`; departed flight → 409 `FLIGHT_DEPARTED`.
  New `Booking.seat` / `Booking.checkedInAt` columns. The response (and
  GET booking) carries `checkIn: { seat, gate, checkedInAt, boardingAt }`
  (boarding = departure − 40 min). Frontend `/manage` gains a check-in
  button, and renders a boarding-pass card (passenger, flight, route,
  date, boarding/departure times, seat, gate, reference) with a QR-style
  visual generated locally as inline SVG from the reference+seat — it is
  decorative, **not a scannable IATA barcode**, and is labelled as
  generated locally in code comments.
  **Cancel rule (chosen, applied consistently):** cancelling a checked-in
  booking cancels the check-in in the same action — seat released,
  `seat`/`checkedInAt` cleared, seats returned, payment stub voided as
  before. There is no separate "undo check-in" step. The manage page
  says so in its cancel confirmation.
- **Schema changes**: `User.passwordHash String?`,
  `Booking.seat String?`, `Booking.checkedInAt DateTime?`, and
  `CHECKED_IN` as a new `Booking.status` string value (no enum migration
  needed on SQLite). In this sandbox `prisma generate` only succeeds
  with the local-engine env vars from the Phase 2 notes
  (`PRISMA_QUERY_ENGINE_LIBRARY` / `PRISMA_SCHEMA_ENGINE_BINARY` +
  `CHECKPOINT_DISABLE=1`); with those set it generates normally, and
  `prisma db push` works as before. On a normal machine/CI none of this
  is needed.
- **Admin stats fix**: booked value now counts CONFIRMED **and**
  CHECKED_IN bookings (check-in no longer makes booked value drop).

### Environment variables (new)

| Variable | Purpose | Development default (fallback when unset) |
|---|---|---|
| `JWT_SECRET` | Signs passenger session JWTs | `skyline-dev-jwt-secret-change-me` |
| `ADMIN_API_KEY` | Key required in `x-admin-key` for `/api/admin/*`; also what staff type into the `/admin` gate | `skyline-admin-dev-key` |

Both defaults are documented here and in `backend/.env.example` and are
**for local development only** — set real random values in any deployed
environment. On Render, set both on the backend service before deploying
this branch, or the public dev defaults would protect production.

### Tests & verification (this VM, 2026-12-03)

- Backend: **29 passed, 0 failed** — the 15 pre-existing tests (admin
  behaviour tests now send the admin key header) + 14 new in
  `tests/phase3.test.ts`: register/token/me, hash-only storage, duplicate
  email 409, login + wrong-password 401, `/me` without token 401,
  signed-in booking appears in My bookings (and not in another
  account's), guest-email claim, admin 401 without/wrong key and 200
  with key on all three endpoints, check-in success with seat+gate,
  duplicate check-in 409, distinct seats per flight, check-in rejected
  for cancelled/unknown bookings, cancel-after-check-in releasing the
  seat. Backend typecheck + `tsc` build clean.
- Frontend: typecheck clean; production build passes with routes
  `/`, `/manage`, `/account`, `/admin` — all four serve 200 from
  `next start`.
- Curl-verified against a freshly seeded throwaway database: register →
  login (wrong password 401) → `/api/auth/me` → book while signed in
  (`SKY-JN2YAV`) → appears in `/api/auth/bookings` → check-in
  (CHECKED_IN, seat 3A, gate A5) → duplicate check-in 409 → admin stats
  401 without key, 401 with wrong key, 200 with the dev key → a seeded
  guest booking (`SKY-DEMO01`) checked in by reference alone (seat 14C).

### Remaining limitations (Phase 3)

- No password reset / email verification; no per-admin accounts or
  roles (single shared admin key); JWTs are not revocable server-side.
- One seat is assigned per booking (the named passenger) even for
  multi-seat bookings — per-passenger seat selection is future work,
  as is a real seat map.
- Check-in window is demo-wide (booking → departure); a production
  window (e.g. opens 24h before) is a small change in the check-in route.
- The boarding-pass code visual is decorative, not a scannable barcode.
- Payments remain the Phase 2 stub; nothing about money changed.
- Before this branch is deployed: set real `JWT_SECRET` and
  `ADMIN_API_KEY` on the Render backend service.

## Phase 4 — Reservation engine completion (2026-12-04, branch `phase4-reservations`)

Implements roadmap §5 Phase 4 (Module C completion), in the roadmap's order:

1. **BookingPassengers** — every booking now records its named travellers
   (`BookingPassenger`: name, type ADULT/CHILD/INFANT, fare class, per-traveller
   fare snapshot, seat). The booker/contact remains `Booking.userId` (the lead).
   Bookings made through the legacy `{ flightId, seats, passenger }` shape keep
   working unchanged and record a single ADULT lead row carrying the whole fare —
   the legacy shape has no other traveller names and none are fabricated.
2. **Cabin/fare classes** — ECONOMY / PREMIUM_ECONOMY / BUSINESS / FIRST on
   flights and bookings. Class fares are multipliers of the flight's base fare;
   class seat allocations derive deterministically from `totalSeats` by the
   layout shares. Search, flight detail, booking and admin responses carry
   `fareClasses` (adult fare, capacity, remaining per class); class inventory
   is enforced transactionally (a cabin can sell out while the flight still
   has seats — `CLASS_UNAVAILABLE`).
3. **Seat selection at booking** — `GET /api/flights/:id/seats` returns the
   full seat map (every seat, its class zone, AVAILABLE/TAKEN) plus the fare
   policy verbatim. Picked seats become `SeatReservation` rows inside the
   booking transaction; the `@@unique([flightId, seat])` constraint is the
   concurrency guarantee (verified by a parallel-request test: exactly one
   of two racers for the last FIRST seat succeeds). Holds are released on
   cancellation and modification (rows deleted; history lives in the audit
   log). Check-in keeps booked seats, assigns unseated travellers inside
   their booked class, and mirrors the lead traveller's seat onto the
   booking for the boarding pass, as before.
4. **Booking modification** — `POST /api/bookings/:reference/modify` moves a
   CONFIRMED booking to another flight and/or class: old seats/holds are
   released, the new flight is decremented, travellers are re-priced, and
   the response carries the fare difference. Checked-in bookings cannot be
   modified (no undo-check-in exists; cancel and rebook). The change is
   audit-logged (`bookings.modify`).
5. **Duplicate-booking detection** — same booker (email) + same traveller
   name + same flight with an active booking → `409 DUPLICATE_BOOKING`
   naming the original reference; resubmitting with `allowDuplicate: true`
   books anyway (the UI offers this as an explicit "Book anyway" step).

### Fare policy (a commercial decision, in one place)

The master spec names classes and passenger types but sets **no**
percentages. The policy lives only in `backend/src/reservations.ts` and is
exposed verbatim by the seat-map endpoint: class multipliers ECONOMY 1 /
PREMIUM_ECONOMY 1.4 / BUSINESS 2.2 / FIRST 3.5; passenger types ADULT 1 /
CHILD 0.75 / INFANT 0.10 (infants occupy no seat; max one infant per adult);
cabin layout shares FIRST 4% / BUSINESS 12% / PREMIUM_ECONOMY 16% /
ECONOMY remainder, zones front to back. Per-traveller fares are rounded to
2dp and a booking's total is the sum of its travellers' fares.

### Payments

Unchanged and still a stub: every booking creates a `Payment` with
provider STUB and the API reports `collected: false`. A modification's fare
difference is recorded (and the stub amount updated) but no money is
charged or refunded. Real gateway integration is Phase 6.

### Tests & verification (this VM, 2026-12-04)

- Backend: **106 tests passing** (87 pre-Phase-4 + 19 new in
  `tests/phase4.test.ts`), including class pricing, multi-passenger type
  pricing, class sold-out, seat taken/wrong-cabin, the concurrent
  last-seat race, cancel/modify seat release, duplicate detection +
  override, modification re-pricing + audit row, and the OpenAPI
  inventory now pinning **36 paths** (added `/api/flights/{id}/seats`
  and `/api/bookings/{reference}/modify`).
- Backend `tsc` build, frontend typecheck and frontend production build
  all pass.
- Schema note: `BookingPassenger`/`SeatReservation` relations use
  `onDelete: Cascade` from their booking (travellers and holds belong to
  the booking); existing suites' cleanups also delete the new tables
  before bookings.

### Remaining Phase 4-adjacent limitations

- Per-passenger check-in and per-passenger boarding passes are Phase 5
  (check-in is still booking-level; the pass shows the lead seat).
- Tickets/PDF remain Phase 5; refunds remain Phase 6 (cancellation only
  voids the payment stub, as before).
- Round-trip bookings made from the home page pick seats on the outbound
  leg only; return-leg seats are assigned at check-in.

## Phase 6 — Financial operations (2026-12-04, branch `phase6-finance`)

Implements roadmap §5 Phase 6 in full: the PostgreSQL migration gate,
the provider-agnostic payment layer with the Paystack adapter,
refunds, and the Module J finance basics. **Not deployed, not merged
to main.** Nothing in this phase touches a live gateway, a live key,
or the production database.

### 1. PostgreSQL gate (roadmap §6.1)

- `backend/prisma/schema.prisma` now targets PostgreSQL
  (`provider = "postgresql"`). The SQLite file, its migrations and the
  hand-restored schema copy are gone; the Phase 6 schema is the single
  source of truth.
- Real enums replace free-text status/role strings: `UserRole` (the
  15 spec roles plus the legacy `ADMIN` alias), `FlightStatus` (8),
  `BookingStatus`, `PaymentStatus` (PENDING/PAID/FAILED/REFUNDED/
  CANCELLED), `TicketStatus`, `EmployeeStatus`, `EmployeeCategory`,
  `AircraftStatus`, `MaintenanceKind`, `CrewRoleOnFlight`,
  `PassengerType`, `FareClass`, and the new `RefundStatus`.
- Money is `Decimal @db.Decimal(10, 2)` everywhere (flight price,
  booking totals, per-passenger fares, ticket fares, payments,
  refunds, expenses). The API still serialises money as decimal
  strings; a test proves three ₦33,333.33 payments total exactly
  ₦99,999.99 in the finance summary (no float drift).
- One clean initial migration:
  `prisma/migrations/20261204081109_phase6_postgres_finance` (the
  timestamp is the migration tool's; the name is ours). Seed parity
  verified on PostgreSQL: 304 flights, 11 airports, 18 routes,
  18 aircraft, 8 passengers, 10 bookings.
- `AuditLog.metadata` deliberately stays a JSON-encoded text column
  (audit payloads are free-form; nothing queries inside them).
- **How PostgreSQL was stood up for verification in this VM** (no
  Docker, no system packages): portable PostgreSQL 16.4 binaries
  (Zonky embedded release) unpacked under the workspace, run as a
  dedicated unprivileged user on 127.0.0.1:5433 with databases
  `skyline_dev` / `skyline_test`. Tests select it via
  `TEST_DATABASE_URL`; the `pretest` script migrates + seeds the test
  database on every run. Any PostgreSQL 14+ works the same way.
- **Rollback / environment note:** `DATABASE_URL` (and
  `TEST_DATABASE_URL` for tests) is the only switch — the code has no
  database-specific branches beyond Prisma. Rolling back means
  checking out `phase5-ticketing` (SQLite) again; the PostgreSQL
  database is additive and nothing on Render was changed. Production
  Postgres hosting (roadmap §6.2, e.g. Neon) is Samuel's decision and
  has **not** been made or provisioned.

### 2. Payment layer (roadmap §5 Phase 6 items 2–3, §6.3)

- `backend/src/payments.ts`: a `PaymentProvider` interface
  (initialize / verify / refund / verifyWebhookSignature) with two
  implementations:
  - **STUB** — the default when no gateway is configured. It can
    never report a payment as PAID; `/pay` returns no checkout URL
    and an explicit "payments are not being collected" note.
  - **Paystack** — active only when `PAYSTACK_SECRET_KEY` is set
    (env-read lazily, so tests can toggle it). Implements
    initialize (minor units), verify (status mapping), refund, and
    webhook signature verification (HMAC-SHA512 over the raw body,
    constant-time compare) against `https://api.paystack.co`
    (`PAYSTACK_API_BASE_URL` overrides it — that is how the tests
    point it at a local stub gateway; no live call was made).
- Endpoints: `POST /api/bookings/:reference/pay` (starts/resumes
  checkout; a FAILED payment retries as a new payment row),
  `POST /api/bookings/:reference/pay/verify` (server-side verify —
  the client's word is never taken), `GET
  /api/bookings/:reference/payment`, and `POST
  /api/payments/webhook/paystack` (raw body, signature first,
  idempotent).
- `applyVerifiedPayment()` is the single funnel for PAID/FAILED
  transitions: duplicates are no-ops, and an amount/currency mismatch
  applies nothing and writes a `payments.mismatch` audit row. Tickets
  needed no changes — `validForTravel` derives from the payment
  state, so a verified payment flips tickets to valid automatically
  (tested).
- Booking confirmation is **not** gated on payment: roadmap §6.5 is
  still Samuel's open decision, so the Phase 1–5 confirm-immediately
  behaviour is unchanged.
- A PENDING payment created under the stub can still be paid after a
  gateway is configured (it adopts the active provider at initialize
  time); a payment that already has a provider reference always
  verifies/refunds through its own provider.

### 3. Refunds (roadmap §5 Phase 6 item 4)

- New `Refund` model and workflow: REQUESTED → approve executes
  through the provider → PROCESSED (payment flips to REFUNDED when
  fully covered), gateway-pending stays APPROVED until the
  `refund.processed`/`refund.failed` webhook settles it, REJECTED
  and FAILED are terminal records. Partial refunds are supported; the
  refundable remainder (payment − refunds in flight/processed) is
  enforced.
- Cancelling a PAID booking auto-creates a REQUESTED refund for the
  un-refunded remainder (`system:booking-cancelled`).
- Refusing honestly: a refund against an unpaid booking is a 409 —
  under the stub there is no collected money to return.
- Permissions reuse the existing Module J atoms (no new atoms — the
  RBAC matrix is pinned by tests): request = `refunds:request`
  (Customer Service), approve/reject = `refunds:approve` (Finance
  Manager), queue read = `finance:read`.

### 4. Finance basics (Module J)

- `GET /api/admin/payments` — the payment ledger (payments:read).
- `GET /api/admin/finance/summary` — per currency: collected revenue
  (payments that reached PAID, by the new `Payment.paidAt`), processed
  refunds, expenses, net, and outstanding unpaid payments on live
  bookings; plus which provider is active (finance:read).
- `GET /api/admin/finance/revenue?groupBy=route|flight|day|month` —
  collected revenue groupings (finance:read).
- `Expense` model + `GET/POST /api/admin/finance/expenses` — the
  roadmap's minimal expense scope (finance:read gates both; the
  Module J atom set has no finance:write — documented in the code).
- Admin UI: a self-gating Finance section on /admin (summary cards,
  revenue-by-route, ledger, refund queue with approve/reject, refund
  request and expense forms, and an honest banner naming the active
  provider). The passenger manage page shows the real payment state
  with Pay now / "I have paid — check status" actions, and ticket
  badges now distinguish "not paid yet" (gateway) from the stub.
- All figures are computed from the rows at request time — no stored
  aggregates, no hardcoded numbers (spec §12 rule 2).

### Tests & verification (this VM, 2026-12-04)

- Backend: **145 tests passing against PostgreSQL** (129 pre-existing
  + 16 new in `tests/phase6.test.ts`), including Decimal exactness,
  enum rejection, stub honesty, Paystack adapter unit tests with an
  injected fetch, and full initialize → verify/webhook → PAID →
  ticket-valid flows plus the refund lifecycle against a **local stub
  Paystack HTTP server** — no live Paystack call, no real key.
- Three pre-existing tests changed for the enum gate, with assertions
  preserved: two used invented role strings ("FINANCE_OFFICER",
  "REVENUE_ANALYST") as wrong-role probes — now real roles lacking
  the permission (FINANCE_MANAGER / PILOT); the rbac "unknown role"
  API probe now uses PILOT (a "WIZARD" user can no longer exist —
  the fail-closed unit assertions on `canonicalRole` are unchanged).
- OpenAPI inventory now pins **55 paths** (11 new: the 3 booking
  payment routes, the webhook, the ledger, summary, revenue,
  expenses ×2 methods, refunds ×2 + approve/reject).
- Backend `tsc`, frontend typecheck and frontend production build
  all pass.

### Gated on Samuel (go-live steps, NOT done here)

1. Create the Paystack account (dashboard.paystack.com) — Samuel.
2. Provide the **test** secret key (`sk_test_…`) through the secure
   route and set it as `PAYSTACK_SECRET_KEY` on the backend; register
   the webhook URL `https://<backend-host>/api/payments/webhook/paystack`
   in the Paystack dashboard.
3. Run the sandbox checklist end-to-end with a Paystack test card
   (initialize → hosted checkout → webhook + verify → refund).
4. Choose production PostgreSQL hosting (roadmap §6.2) and set the
   production `DATABASE_URL`; run `prisma migrate deploy`.
5. Decide roadmap §6.5 (pay-gating vs pay-later) before any public
   launch; go live with `sk_live_…` only after 1–4 check out.

## Phase 7 — Customer service: notification engine (Module L) + support/CRM (Module K)

Built 2026-12-04 on branch `phase7-notifications-crm` (from
`phase6-finance`). One migration
(`20261204083939_phase7_notifications_crm`) adds the `Notification`,
`SupportTicket`, `SupportMessage` and `PassengerNote` models, four
enums (NotificationChannel/Event/Status, SupportTicketType/Status)
and a `User.crmTags` column (JSON-encoded array — tags are staff
metadata; a tag table would be an unnecessary table, spec §12.5).

### 1. Notification engine (roadmap §5 Phase 7 item 1; `src/notifications.ts`)

- Event-driven: booking create (BOOKING_CONFIRMED + TICKET_ISSUED),
  verified payment inside `applyVerifiedPayment` (PAYMENT_RECEIVED —
  the same single funnel as the PAID state itself, so the
  notification can only follow a genuinely verified payment),
  booking cancel (BOOKING_CANCELLED), flight status transitions
  (FLIGHT_STATUS_CHANGED to every live booking's booker; the
  idempotent no-op path returns before notifying), refund settlement
  via approve + webhook (REFUND_PROCESSED), support events
  (SUPPORT_TICKET_CREATED / _UPDATED), and check-in-opened via a
  staff-triggered idempotent dispatch
  (`POST /api/admin/notifications/dispatch-check-in-opened`) that
  scans CONFIRMED bookings whose Phase 5 check-in window is OPEN and
  not yet notified. A production scheduler/queue would call the same
  dispatch function — the Redis/queue step is documented as open in
  the roadmap rather than faked.
- One `Notification` row per channel attempt. IN_APP rows are the
  passenger inbox (`GET /api/auth/notifications`,
  `PATCH /api/auth/notifications/:id/read`); EMAIL rows go through a
  pluggable `EmailProvider` interface selected by env, mirroring the
  payment layer: `HttpEmailProvider` (generic JSON send API —
  POST {from,to,subject,text} with a Bearer key; the mainstream
  providers' shape) when `EMAIL_PROVIDER=http` with
  `EMAIL_API_URL`/`EMAIL_API_KEY`/`EMAIL_FROM` set, otherwise the
  honest no-send default.
- **Honesty:** an email row is SENT only when the provider accepted
  the message (provider name + message id stored); NOT_CONFIGURED
  (with the reason spelled out) when no provider is configured —
  the state today, because the provider choice is Samuel's (§6.3);
  FAILED with the provider's error otherwise. `notify()` never
  throws, so notification problems can't break bookings/payments
  (same contract as `recordAudit`).
- The deferred Phase 5 ticket delivery is wired through the
  TICKET_ISSUED email (ticket numbers + PDF path + honest
  not-yet-valid wording while payment is uncollected): it activates
  the day a provider is configured, no further code needed.
- Staff read the full delivery log at `GET /api/admin/notifications`
  (support:manage; filter by channel/event/status; audit-logged).
- SMS/WhatsApp: enum values exist for the spec's channel
  abstraction; no provider implements them and no code creates such
  rows.

### 2. Support system (Module K; `src/support.ts` + routes in `src/app.ts`)

- One `SupportTicket` table (SUP-XXXXXX references) discriminated by
  `type` (ENQUIRY, COMPLAINT, FEEDBACK, LOST_BAGGAGE, REFUND_REQUEST,
  BOOKING_ASSISTANCE, OTHER) — the roadmap's "one table, not five" —
  with the conversation in `SupportMessage` rows (author role
  snapshotted). Optional booking linkage, validated as the
  passenger's OWN booking.
- Passenger surface (account JWT): create/list/view/reply under
  `/api/support/tickets…`. Staff surface (support:manage): queue,
  detail, status PATCH under `/api/admin/support/tickets…`.
  Workflow: OPEN → IN_PROGRESS (first staff reply) → RESOLVED →
  CLOSED; a passenger reply on RESOLVED/CLOSED reopens to OPEN.
  Staff replies and status changes notify the passenger
  (SUPPORT_TICKET_UPDATED). Non-owners get 404 (no existence leak).
- Frontend: passengers get an inbox + support section on /account
  (create, thread, reply); staff roles holding support:manage see
  the shared queue on /account too (replies are account-based, so
  that is where a CSR actually answers); the admin-key dashboard
  shows the queue, threads and status controls and says plainly
  that replies happen from the signed-in staff account.

### 3. CRM views (Modules D/K)

- `GET /api/admin/passengers/:id/profile` (passengers:read,
  audit-logged): bookings count + per-status counts, money actually
  collected (PAID payments grouped by currency), ticket count, open
  support tickets, recent bookings, recent support tickets — all
  aggregated from the real rows, nothing hardcoded.
- Internal notes (`PassengerNote`; GET passengers:read, POST
  passengers:write) and CRM tags (PATCH …/crm, passengers:write;
  ≤10 tags, normalised). Notes/tags are never exposed to passengers.
- RBAC change (deliberate, this phase): CUSTOMER_SERVICE_REPRESENTATIVE
  gained `passengers:write` — CRM notes/tags are core CSR work and
  the atom gates no other route. The rbac unit pins were checked:
  no denial pin covers that pair.
- Admin UI: CRM profile panel from the passengers table (stats,
  tags editor, notes, recent tickets), support queue section, and
  the notification delivery log with the dispatch button.

### Verification

- Backend suite **159/159 against PostgreSQL** (145 + 14 new in
  `tests/phase7.test.ts`: event→delivery per event type with a mock
  transport and a local HTTP stub provider — no live calls;
  NOT_CONFIGURED/FAILED truthfulness; inbox isolation; support
  lifecycle + reopen; CSR permission tests; CRM aggregation/notes/
  tags; refund-processed via a local stub gateway). Backend `tsc`,
  frontend typecheck and frontend production build all pass.
- OpenAPI inventory now pins **67 paths** (12 new).
- `.env.example` documents the EMAIL_* variables (empty values).

### Still open after Phase 7

1. **Email provider choice (§6.3) — Samuel.** Until then, emails
   are recorded NOT_CONFIGURED and not sent; in-app delivery works.
2. Background scheduler/queue for automatic check-in-opened
   dispatch (the endpoint + engine function are the workload it
   would run).
3. SMS/WhatsApp providers (channel abstraction is in place).

## Phase 8 — Analytics: report endpoints, charts, PDF/Excel export (Module M)

Built 2026-12-04 on branch `phase8-analytics` (from
`phase7-notifications-crm`). No schema change and no migration: Module
M is read-only aggregation over the rows Phases 2–7 already write.
No new environment variables.

### 1. Report endpoints (`backend/src/reports.ts`)

Nine report families, one route each under `/api/admin/reports/…`,
all behind `reports:read` (admin key, or a staff JWT whose role holds
it: Super Administrator, Administrator, Operations Manager, Finance
Manager) and all audit-logged (`reports.read`):

- `revenue` — collected money over time: payments that reached PAID
  (status PAID or REFUNDED) keyed on `paidAt`, minus PROCESSED refunds
  keyed on `processedAt`, bucketed by day or month per currency. The
  same collected-revenue definition as the Phase 6 finance summary.
- `bookings` — counts by status / fare class / traveller type, seats
  sold, daily series, cancellation rate, and **booked value** (summed
  `totalAmount` of non-cancelled bookings), labelled everywhere as
  booked, NOT collected.
- `passengers` — the PASSENGER-role register split into claimed
  accounts vs guest records, new registrations with a daily series,
  traveller mix, top passengers by bookings in the period.
- `flights` — flights departing in the period by status and airline,
  capacity, seats sold (`totalSeats − availableSeats`), occupancy,
  daily series.
- `routes` — per origin→destination: flights, non-cancelled bookings,
  seats sold, capacity, occupancy, catalogue distance/duration, and
  collected revenue per currency (payments on those flights'
  bookings).
- `aircraft-utilization` — per aircraft: assigned flights departing
  in the period, scheduled block minutes, seats sold/capacity,
  occupancy, open/overdue maintenance counts (current snapshot);
  fleet status mix and unassigned-flight count. Operational
  record-keeping only (§13) — the UI says so.
- `employees` — headcount by department/category/status plus crew
  assignments on flights departing in the period, by role on flight
  and top-assigned employees.
- `refunds` — counts and amounts by status, created-per-day series,
  amounts PROCESSED in the period, and the refund rate (processed ÷
  collected in the period) per currency.
- `transactions` — one ledger across payments (by `createdAt`),
  refunds (by `createdAt`) and expenses (by `date`) with signed
  amounts. Totals count only settled money: inflow = PAID/REFUNDED
  payments, outflow = PROCESSED refunds + expenses. PENDING payments
  and unprocessed refunds are listed but never counted as moved money.

Money is summed with Prisma.Decimal arithmetic (never JS floats) and
serialised as two-decimal strings, so report totals reconcile exactly
with the underlying rows — the test suite proves ₦33,333.33 × 3 =
₦99,999.99 through the revenue report, as Phase 6 proved it through
the finance summary. Filters: `from`/`to` on every report (same
semantics as the finance reports; a bare-date `to` covers its whole
day) plus per-report filters (status, origin/destination,
international, department, type, granularity, limit), each validated
against its enum — an invalid value is a 400, never a silent ignore.

### 2. Admin analytics UI (`frontend/src/app/admin/analytics.tsx`)

A self-gating section on `/admin` (hidden without `reports:read`)
with a period picker, stat cards (collected revenue, refunds, booking
count with booked value labelled "not collected", occupancy), two
hand-rolled SVG bar charts fed verbatim by the report series
(collected revenue over time; bookings over time — no chart library,
consistent with the custom-CSS design system), top-routes and
aircraft-utilization tables, a latest-transactions table with the
settled-money totals, and the refund rate. Nothing is hardcoded: an
empty period renders empty charts and "no rows", not placeholder
numbers.

### 3. Exports (`backend/src/reportExport.ts`, `backend/src/xlsx.ts`)

`GET /api/admin/reports/:report/export?format=pdf|xlsx` behind
`reports:export` (Super Administrator, Administrator, Finance
Manager; Operations Manager can read but gets a 403 here — pinned by
test), audit-logged as `reports.export`. Both formats render from
the SAME report object the JSON endpoint returns, via one table
extraction (`reportTables`), so an export cannot disagree with the
API. PDF via pdfkit (the Phase 5 stack). XLSX via a small in-repo
writer (`src/xlsx.ts`) that builds genuine SpreadsheetML workbooks
(one sheet per table, typed numeric cells) zipped with `fflate` —
an 8 kB library already in the tree via pdfkit's font stack, now
declared as a direct dependency in `package.json`/`package-lock.json`
(the only dependency change this phase; `exceljs` was rejected as
disproportionately heavy for flat report tables). The workbook was
verified by opening it in LibreOffice Calc and reading the values
back, and the test suite unzips the export and asserts the exact
Decimal total appears as a cell.

### Verification

- Backend suite **175/175 against PostgreSQL** (159 + 16 new in
  `tests/phase8.test.ts`: exact reconciliation for revenue, bookings,
  passengers, flights, routes, aircraft utilization, employees,
  refunds and the transactions ledger; the permission matrix —
  401/403/read-only vs export roles; PDF magic + content-type; XLSX
  zip structure with the reconciled total as a cell; 400s on invalid
  filters and formats). Backend `tsc`, frontend typecheck and
  frontend production build all pass.
- OpenAPI inventory now pins **85 paths** (18 new: 9 reports × JSON +
  export), each with a response schema.

### Still open after Phase 8

1. **Phase 9 only** (testing & deployment readiness): Playwright
   e2e, security assessment, performance pass, production
   configuration with tested backups, deployment documentation and
   the administrator user guide. Per Samuel's instruction he is
   notified when the complete system is ready for deployment — that
   point comes at the end of Phase 9, not here.
2. The pre-existing open decisions are unchanged and none blocks
   Phase 9's build work: Paystack account + test key (§6.1),
   production PostgreSQL hosting (§6.2), email provider (§6.3),
   token storage (§6.4), pay-gating policy (§6.5).

## Phase 9 — Testing & deployment readiness (2026-12-04, branch `phase9-readiness`)

The final phase of the roadmap (§5 Phase 9, spec §7/§10/§14): prove
the whole system end-to-end, assess security, measure performance,
and package production operations. No new product features; the
findings below include the defects fixed on the way.

### End-to-end testing (roadmap Phase 9 item 1)

- Playwright suite added (`frontend/e2e/journeys.spec.ts`,
  `@playwright/test` 1.65.2): passenger journey (search → book →
  pay via a local stub Paystack → ticket valid → per-passenger
  check-in → boarding pass QR → API boarding validation, second
  scan refused ALREADY_BOARDED), admin journey (unlock → analytics
  → revenue PDF download → support queue shows a passenger ticket),
  and an API security smoke test (admin stats 401 anonymous /
  403 passenger). `frontend/e2e/run.sh` (`npm run test:e2e`) boots
  the whole stack itself: dedicated e2e database (migrate-reset +
  seed), stub gateway on :4500, the backend in **production mode**
  with test-only secrets on :4100 (which also exercises the new
  production secret guard on every run), built frontend on :3100.
- **Environment limitation, stated plainly:** the build VM's
  sandboxed Chromium is network-isolated from localhost
  (page.goto → ERR_CONNECTION_REFUSED while host curl succeeds;
  Playwright's own Chromium download is egress-blocked), so the two
  browser-driving tests cannot execute in this VM. The identical
  journey is verified at HTTP level by `frontend/e2e/api-journey.cjs`
  (the exact calls the UI makes): **25/25 checks pass**, and the
  Playwright API-level test passes. The browser tests are expected
  to pass on any normal machine/CI — they were not weakened or
  skipped to make this environment look greener.
- Defect found by the journey work and fixed: none in product code —
  the single initial failure was a wrong status expectation in the
  journey script itself (per-passenger check-in returns 201).

### Security assessment (item 2) — docs/security-assessment.md

- Auth/RBAC re-verified against the permission matrix (existing
  per-phase suites), Prisma parameterisation throughout (zero raw
  SQL), helmet headers, login/booking rate limits, HMAC webhook
  verification, signed boarding QR payloads, secrets scan of all
  tracked files (no live keys; only `.env.example` templates).
- **Fix 1 — production secret guard:** `assertProductionSecrets()`
  (src/auth.ts, called from src/server.ts) refuses to boot in
  production when JWT_SECRET/ADMIN_API_KEY are unset, still the
  documented dev defaults, or the JWT secret is < 32 chars
  (`tests/phase9.test.ts`).
- **Fix 2 — CORS allowlist:** `CORS_ORIGIN` (comma-separated) is
  honoured when set; production must set it (checklist).
- **Dependency audit:** `npm audit` is blocked by this
  environment's registry policy (403), so the lockfiles were
  audited against OSV (353 packages). 21 initial findings, all in
  dev tooling, none in runtime dependencies. Fixed: vitest
  2.1.9 → 3.2.7 (incl. the critical Vitest UI-server GHSA) and a
  postcss override to ^8.5.10 (frontend re-audit clean). Residual:
  7 backend dev-only findings (@vitest/mocker, tinypool — fixed
  upstream only in vitest 4.x, whose install failed in this
  environment's npm and was rolled back; effect, deepmerge-ts via
  the Prisma CLI) — documented with reasoning in the assessment.
- Residual decisions recorded, not hidden: token storage (§6.4),
  shared break-glass admin key (roadmap §4.3 step 4), per-process
  rate limiting (single-instance assumption).

### Performance pass (item 3) — docs/performance-notes.md

- Measured with `backend/scripts/perf-check.cjs` against local
  PostgreSQL at seed scale and at 5,030 bookings / 5,030 payments.
  Reads 3–6 ms mean; sequential booking POST 41–57 ms; 20 parallel
  searches ≤ 98 ms wall; 10 parallel same-flight bookings all
  succeed with row-lock serialisation (no oversell by design).
- Bottleneck found and fixed: report builders loaded full history
  and filtered the period in memory (transactions report 368 ms
  mean at 5k rows). Period windows are now pushed into the Prisma
  queries (`periodDateFilter` in src/reports.ts) with supporting
  indexes `Payment(status, paidAt)` and `Booking(createdAt)`
  (migration `20261204094943_phase9_report_indexes`). 30-day-window
  reports after the fix: revenue 48 ms, bookings 50 ms,
  transactions 58 ms mean. Phase 8's report suite passes unchanged
  (16/16), pinning identical outputs.

### Production configuration (item 4)

- `backend/.env.production.example` (names + guidance only),
  `docs/deployment.md` (Render blueprint: build/start commands,
  migrate deploy, webhook registration, rollback),
  `docs/production-checklist.md`, `docs/admin-guide.md`.
- **Backup/restore tested, not just documented:** dump of the
  5,030-booking scale database via `backend/scripts/backup.sh` =
  645,689 bytes (custom format, integrity-listed); restore via
  `backend/scripts/restore.sh` into a scratch database reproduced
  identical row counts (Booking 5,030, Payment 5,030, Ticket 20,
  Flight 304, User 29, PAID payments 5,000).

### Verification

- Backend suite **181/181 against PostgreSQL** (175 + 6 new in
  `tests/phase9.test.ts`: production-guard and CORS-allowlist
  cases), via the canonical `npm test` (pretest prepares the test
  database). Backend `tsc` + production build clean; frontend
  typecheck + production build clean; OpenAPI inventory unchanged
  at 85 paths (no API surface change this phase).
- One procedural note for future runs: invoking `vitest` directly
  bypasses the `pretest` database preparation and can show
  misleading failures on a stale test DB — always use `npm test`.

### State at the end of Phase 9

The build programme in the roadmap is complete: Modules A–M are
implemented and test-verified, and the system is **ready for
deployment**. What remains is not build work but Samuel's go-live
gates, listed in `docs/production-checklist.md`: merge the phase
branches to `main` in order and deploy; choose production
PostgreSQL hosting (Neon recommended, §6.2); Paystack account +
test key + sandbox run (§6.1); email provider (§6.3); token-storage
decision (§6.4); pay-gating confirmation (§6.5); production secrets
+ CORS_ORIGIN + domain. Nothing has been merged or deployed.
