# Skyline Air — Core API Specification (MVP)

Status: Proposal for Samuel's review — Phase 1 design document.
Date: 2026-12-03
Scope: Only the MVP slice in `mvp-scope.md`. Models and enums are as in
`database-design.md`. Booking reference format everywhere: `SKY-XXXXXX`
(prefix `SKY-` + 6 uppercase alphanumeric characters, e.g. `SKY-7K2QX9`).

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

- **Auth: none in the MVP.** There is no registration, login, session or
  token in these endpoints, per `mvp-scope.md`. Passenger identity at
  booking time is the passenger record matched by email (FR-P2). Auth is a
  later addition per the plan; when it lands, booking creation/retrieval
  will require the booking's owner (or an admin), and this spec must be
  revised then. These endpoints must not be exposed publicly in production
  before that.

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

## Explicitly not in the MVP API

No auth endpoints, no passenger profile/history endpoints, no booking
modification, no payment endpoints, no admin or flight-management
endpoints, and no notification endpoints. All are later phases per
`mvp-scope.md`, and the README's Swagger/OpenAPI documentation is to be
generated from this spec when the backend is scaffolded in Phase 2.
