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
