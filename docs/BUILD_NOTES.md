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
