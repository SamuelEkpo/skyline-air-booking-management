# Skyline Air — Core API Specification (MVP)

Status: Living document, updated 2026-12-04 to reflect the implemented
API (MVP slice + Phase 3 accounts/check-in + Phase 1 hardening + Phase 2
RBAC/audit). The original MVP proposal text is preserved where it still
matches the code. Per `SPEC_ROADMAP.md`, this hand-written spec is to be
replaced by generated OpenAPI in a later Phase 1 item; until then this
file is the accurate reference.
Date: 2026-12-03 (original), 2026-12-04 (this revision)
Scope: The implemented backend in `backend/src/app.ts`. Models and enums
are as in `database-design.md`. Booking reference format everywhere:
`SKY-XXXXXX` (prefix `SKY-` + 6 uppercase alphanumeric characters, e.g.
`SKY-7K2QX9`).

## Conventions

- Base path: `/api` for business endpoints; `GET /health` sits outside it.
- Format: JSON requests and responses, UTF-8.
- IDs in URLs are internal UUIDs, except bookings, which are addressed by
  their public booking reference.
- Times are ISO 8601 UTC strings (e.g. `2026-12-10T08:30:00.000Z`).
- Money is returned as a string decimal plus a `currency` code (e.g.
  `"45000.00"`, `"NGN"` is an example only — currency comes from the flight
  record), never as a float.
- Errors use one shape everywhere:

```json
{ "error": { "code": "FLIGHT_NOT_FOUND", "message": "No flight exists with that id." } }
```

- **Auth (implemented).** Passenger accounts use JWT bearer tokens
  (`Authorization: Bearer <token>`, issued by register/login — §8).
  Public endpoints (health, airports, flight search/details, guest
  booking, booking retrieve/cancel by reference, check-in by reference)
  need no token; a guest booking's passenger identity is the record
  matched by email (FR-P2), and a booking made with a token is linked to
  that account. Account endpoints (`/api/auth/me`,
  `/api/auth/bookings`) require a token (`401 AUTH_REQUIRED` /
  `401 INVALID_TOKEN`).
- **Admin authorization.** Every `/api/admin/*` route accepts EITHER the
  shared admin API key (`x-admin-key` header, `ADMIN_API_KEY` env) OR a
  staff JWT whose role holds the route's permission (15-role RBAC in
  `backend/src/rbac.ts`). No credentials → `401 ADMIN_KEY_REQUIRED`;
  a signed-in role without the permission → `403 PERMISSION_DENIED`.
  Route permissions: stats/flights/bookings → `admin:dashboard`;
  passengers → `passengers:read`; audit-logs → `admin:audit`.
- **Rate limiting.** `POST /api/auth/login`: 20 requests / 15 min / IP
  (env `AUTH_LOGIN_RATE_LIMIT_MAX`). `POST /api/bookings`: 30 / 15 min /
  IP (env `BOOKING_RATE_LIMIT_MAX`). Exceeding a limit returns
  `429 { "error": { "code": "RATE_LIMITED", ... } }`. Secure headers are
  set on all responses via helmet.

## Endpoints

### 1. Health

`GET /health`

Response `200`:

```json
{ "status": "ok", "service": "skyline-air-backend" }
```

### 2. Search flights

`GET /api/flights/search`

Query parameters:

| Param | Required | Notes |
|---|---|---|
| `origin` | yes | Departure location code, e.g. `LOS`. |
| `destination` | yes | Destination location code, e.g. `ABV`. |
| `date` | yes | Departure date, `YYYY-MM-DD` (the flight's local departure date). |
| `passengers` | no, default `1` | Positive integer; used for the availability filter. |
| `tripType` | no, default `ONE_WAY` | `ONE_WAY` or `ROUND_TRIP`. |
| `returnDate` | required if `tripType=ROUND_TRIP` | `YYYY-MM-DD`. |
| `maxPrice` | no | Filter (FR-S5): maximum fare per seat. |
| `airline` | no | Filter (FR-S5). |
| `maxDurationMinutes` | no | Filter (FR-S5). |

Response `200` (one-way):

```json
{
  "outbound": [ { "flight": "see Flight object below" } ],
  "return": []
}
```

For `ROUND_TRIP`, `return` contains flights for `returnDate` with origin
and destination swapped. Only flights with `availableSeats >= passengers`
and status other than `CANCELLED` are returned as bookable results.

Flight object (used in search results and flight details):

```json
{
  "id": "uuid",
  "flightNumber": "SA100",
  "airline": "Skyline Air",
  "origin": "LOS",
  "destination": "ABV",
  "departureAt": "2026-12-10T08:30:00.000Z",
  "arrivalAt": "2026-12-10T09:40:00.000Z",
  "durationMinutes": 70,
  "price": "45000.00",
  "currency": "NGN",
  "totalSeats": 120,
  "availableSeats": 118,
  "status": "SCHEDULED"
}
```

Errors: `400 INVALID_SEARCH_PARAMS` (missing/invalid origin, destination,
date, or `returnDate` for a round trip).

### 3. Flight details

`GET /api/flights/:id`

Response `200`: one Flight object (shape above).
Errors: `404 FLIGHT_NOT_FOUND`.

### 4. Create booking

`POST /api/bookings`

Request:

```json
{
  "flightId": "uuid",
  "seats": 2,
  "passenger": {
    "firstName": "Ada",
    "lastName": "Example",
    "email": "ada@example.com",
    "phone": "+2340000000000"
  }
}
```

`phone` is optional; all other fields are required; `seats` must be a
positive integer. The passenger record is created, or reused if the email
already exists (FR-P2).

Response `201`: the Booking object:

```json
{
  "reference": "SKY-7K2QX9",
  "status": "CONFIRMED",
  "seats": 2,
  "totalAmount": "90000.00",
  "currency": "NGN",
  "passenger": { "firstName": "Ada", "lastName": "Example", "email": "ada@example.com" },
  "flight": { "flight object": "see above" },
  "createdAt": "2026-12-03T20:00:00.000Z"
}
```

Side effects: the flight's `availableSeats` decreases by `seats`; the
booking is stored `PENDING` and returned `CONFIRMED` on successful creation
(MVP has no payment step — see FR-B4).

Errors:
- `400 VALIDATION_ERROR` — missing/invalid fields.
- `404 FLIGHT_NOT_FOUND`.
- `409 FLIGHT_NOT_BOOKABLE` — flight is `CANCELLED`.
- `409 INSUFFICIENT_SEATS` — fewer than `seats` available.

### 5. Get booking by reference

`GET /api/bookings/:reference` — e.g. `GET /api/bookings/SKY-7K2QX9`

Response `200`: the Booking object (shape above).
Errors: `404 BOOKING_NOT_FOUND`.

### 6. Cancel booking

`POST /api/bookings/:reference/cancel` — no request body.

Response `200`: the Booking object with `"status": "CANCELLED"`.
Side effects: the booked seats are released back to the flight's
`availableSeats`. Cancelling an already-cancelled booking returns `200`
with the booking unchanged (idempotent, FR-B7) — it does not release seats
a second time.
Errors: `404 BOOKING_NOT_FOUND`.
No refund is issued: payments and refunds are a later phase (see
`mvp-scope.md`).

### 7. Airports directory

`GET /api/airports` — public. Response `200`:
`{ "airports": [{ "code", "city", "name", "country" }] }` for the served
network (currently a code constant; promotion to a database model is a
Phase 3 roadmap item).

### 8. Passenger accounts

- `POST /api/auth/register` — body `{ firstName, lastName, email,
  password (min 8 chars), phone? }`. Response `201 { token, user }`.
  Registering with the email of an earlier guest booking claims that
  record and its bookings. Errors: `400 VALIDATION_ERROR`,
  `409 EMAIL_TAKEN`. Passwords are stored only as bcrypt hashes.
- `POST /api/auth/login` — body `{ email, password }`. Response
  `200 { token, user }`. Errors: `400 VALIDATION_ERROR`,
  `401 INVALID_CREDENTIALS` (one generic message — it never reveals
  whether the email or the password failed), `429 RATE_LIMITED`.
- `GET /api/auth/me` — requires a token. Response `200 { user }`.
- `GET /api/auth/bookings` — requires a token. Response
  `200 { bookings: [Booking] }` for the signed-in account only.

The `user` object is `{ id, firstName, lastName, email, role }`; it never
contains the password hash. Roles are the 15 spec roles (`src/rbac.ts`);
passenger accounts are created with role `PASSENGER`.

### 9. Online check-in

`POST /api/bookings/:reference/check-in` — no body. Only `CONFIRMED`
bookings on flights that have not departed. Response `200`: the Booking
object with `status: "CHECKED_IN"` and a `checkIn` object
`{ seat, gate, checkedInAt, boardingAt }` (the Booking object in §4 also
carries `checkIn`, `null` until check-in, and a `payment` object for the
payment stub: `{ status, provider: "STUB", amount, currency,
collected: false }` — no money is collected in this build). Errors:
`404 BOOKING_NOT_FOUND`, `409 ALREADY_CHECKED_IN`,
`409 NOT_CHECKABLE`, `409 FLIGHT_DEPARTED`, `409 NO_SEATS_AVAILABLE`.
Cancelling a checked-in booking (§6) also cancels its check-in and
releases the assigned seat.

### 10. Admin endpoints

All require admin authorization (see Conventions). All are read-only in
this build.

- `GET /api/admin/stats` (`admin:dashboard`) — network totals (flights,
  upcoming flights, bookings, passengers, seats sold, booked value —
  labelled booked value, not collected revenue), occupancy, bookings by
  status, top routes. Real aggregates over live data; nothing hardcoded.
- `GET /api/admin/flights` (`admin:dashboard`) — all flights with
  bookings count, seats sold and occupancy percent.
- `GET /api/admin/bookings` (`admin:dashboard`) — recent bookings,
  `?limit=` (default 50, max 200).
- `GET /api/admin/passengers` (`passengers:read`) — passenger list with
  bookings count, `hasAccount` flag and `createdAt`; `?q=` searches
  first/last name and email; `?limit=` as above. Never returns password
  hashes. **This read is written to the audit log.**
- `GET /api/admin/audit-logs` (`admin:audit`) — audit entries, newest
  first, `?limit=` as above: `{ id, actor, actorRole, action, entity,
  entityId, metadata, createdAt }`. Actor is a user id, or `"admin-key"`
  when the shared key was used.

### 11. Audit logging

Administrative actions are recorded in the `AuditLog` table (actor,
actorRole, action, entity, entityId, JSON metadata, timestamp). In this
build, permission-gated reads of passenger data (`passengers.list`) are
recorded; staff mutations will be recorded as they are introduced.

## Explicitly not in the API yet

No booking modification, no payment endpoints (payments are a labelled
stub record only), no flight-management write endpoints, no employee
management, and no notification endpoints. All are later phases per
`SPEC_ROADMAP.md`. Swagger/OpenAPI generation remains a Phase 1 roadmap
item; this document is maintained by hand until then.
