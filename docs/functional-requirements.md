# Skyline Air — Functional Requirements (MVP Slice)

Status: Proposal for Samuel's review — Phase 1 design document.
Date: 2026-12-03
Scope: Only the MVP defined in `mvp-scope.md` (flight search + booking
end-to-end). Every requirement below is derived from a feature the README
already lists; nothing new has been invented. Requirement IDs are for later
traceability into tests.

## 1. Flight search (README: "Flight Search and Discovery")

- **FR-S1** The system shall let a user search flights by departure location
  (origin), destination, and travel date.
- **FR-S2** The system shall support one-way and round-trip search. A
  round-trip search returns matching outbound flights for the departure date
  and matching return flights (origin/destination swapped) for the return
  date. Each flight is booked separately in the MVP (see FR-B1).
- **FR-S3** The system shall display the available flights matching a search:
  flight number, airline, origin, destination, departure and arrival times,
  duration, fare and seat availability.
- **FR-S4** The system shall let a user compare flight schedules and fares
  across the results of one search (results are returned together, with fare
  and times for each flight).
- **FR-S5** The system shall let a user filter search results by price,
  airline, duration, and availability.
- **FR-S6** A flight with no available seats for the requested number of
  passengers shall not be presented as bookable (it may be shown only if
  clearly marked unavailable — MVP default: excluded when filtering by
  availability).

## 2. Flight details (supports README: "Display available flights")

- **FR-F1** The system shall return the full details of a single flight by
  its ID: flight number, airline, origin, destination, departure/arrival
  times, duration, fare, currency, total capacity, available seats and
  flight status.

## 3. Reservations / bookings (README: "Reservation Management")

- **FR-B1** The system shall let a user create a reservation (booking) for
  one flight, for one or more passengers (seats), providing the lead
  passenger's first name, last name, email and phone.
- **FR-B2** On creating a booking, the system shall generate a unique booking
  reference in the format `SKY-XXXXXX` (the prefix `SKY-` followed by 6
  uppercase alphanumeric characters, e.g. `SKY-7K2QX9`). References are
  never reused.
- **FR-B3** Creating a booking shall decrement the flight's available seats
  by the number of seats booked, and shall be rejected if the flight has
  fewer available seats than requested, or if the flight is `CANCELLED`.
- **FR-B4** A new booking starts in status `PENDING` and is immediately
  treated as held; in the MVP (no payments) it transitions to `CONFIRMED`
  on successful creation. Statuses are `PENDING`, `CONFIRMED`, `CANCELLED`
  (see `database-design.md`).
- **FR-B5** The system shall record the booking's total fare at creation
  time (fare per seat × seats, in the flight's currency), so later fare
  changes do not alter existing bookings.
- **FR-B6** The system shall let a user view booking information by booking
  reference: reference, status, flight details, lead passenger name and
  contact email, seats, total fare and currency, and creation date.
- **FR-B7** The system shall let a user cancel a booking by booking
  reference. Cancellation sets the status to `CANCELLED` and releases the
  booked seats back to the flight's available seats. Cancelling an already
  `CANCELLED` booking has no further effect and reports the booking as
  already cancelled.
- **FR-B8** The system shall track reservation status over time — every
  booking always has exactly one current status from FR-B4.
- **Out of MVP (README items deferred):** modifying eligible reservations;
  refunds on cancellation (no payments exist yet); booking history under a
  passenger account (requires auth, a later phase).

## 4. Passenger records (README: "Passenger Management", MVP-minimal)

- **FR-P1** The system shall store the passenger details associated with a
  reservation (first name, last name, email, phone) as a passenger record
  linked to the booking.
- **FR-P2** If a booking is created with an email that already has a
  passenger record, the system reuses that record rather than creating a
  duplicate (match on email).
- **Out of MVP (deferred):** passenger registration and authentication,
  profile management/editing, travel information beyond the contact fields
  above, and a passenger-facing booking history view.

## 5. Payments (README: "Payment Management", modelled only)

- **FR-PAY1 (design only)** The data model shall be able to record a payment
  against a booking: amount, currency, status and provider reference (see
  `Payment` in `database-design.md`).
- **Out of MVP (deferred, in full):** secure payment processing, payment
  status tracking in any live workflow, booking payment verification,
  refund management, transaction history, and payment confirmations and
  receipts. The README notes the gateway "will be selected during
  implementation" — that selection is a later-phase decision.

## 6. System

- **FR-H1** The backend shall expose `GET /health` reporting whether the
  service is up (see `api-spec.md`).
- **FR-H2** All MVP endpoints, request/response shapes and status codes
  shall behave as specified in `api-spec.md`.

## Non-goals restated

Admin dashboard and RBAC, flight operations management, notifications,
auth, payments and refunds are README features deliberately deferred per
`mvp-scope.md`. They appear above only where the MVP must not design them
away (data model fields, module boundaries).
