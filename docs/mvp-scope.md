# Skyline Air — MVP Scope (Phase 1)

Status: Proposal for Samuel's review — Phase 1 design document, not yet built.
Date: 2026-12-03
Source: Narrowed from the feature list and roadmap in `README.md`.

## MVP goal

Prove the one loop a passenger actually cares about, end to end:

**Search for a flight → view the flight → create a booking → receive a unique
booking reference → retrieve or cancel that booking by reference.**

Nothing else is required for the MVP to be considered done.

## In the MVP

| Area (per README) | MVP slice |
|---|---|
| Flight Search and Discovery | Search by departure (origin), destination and travel date; one-way and round-trip search queries; display available flights; compare schedules and fares; filter by price, airline, duration and availability — using seeded flight data only. |
| Reservation Management | Create a reservation for one flight; generate a unique booking reference (`SKY-XXXXXX`, see `database-design.md`); view a booking by reference; track reservation status (`PENDING`, `CONFIRMED`, `CANCELLED`); cancel a booking. |
| Passenger Management (minimal) | Capture the booking passenger's name, email and phone as a passenger record at booking time. No account, login or profile editing in the MVP (see Out, below). |
| Backend / API | The core REST endpoints in `api-spec.md`, plus `GET /health`. |
| Data | The core models in `database-design.md` / `schema.prisma.draft`: `User` (passenger record), `Flight`, `Booking`, `Payment` (modelled only). |

## Explicitly OUT of the MVP

- **Payments beyond a stub / test-mode note.** `Payment` is designed in the
  database now so the model does not have to change later, but no payment
  gateway is integrated, no money is taken, and no payment verification,
  receipts or transaction history are built in the MVP. A booking can be
  `CONFIRMED` without a payment in the MVP; that must change before any
  real-world use.
- **Refunds.** No refund workflow (it depends on real payments). Cancelling a
  booking in the MVP only changes its status to `CANCELLED` and releases its
  seats.
- **Modifying reservations.** The README lists modifying eligible
  reservations; the MVP supports create / view / cancel only.
- **Passenger registration and authentication.** No sign-up, login, password,
  session or token auth, passenger profiles, or booking-history dashboard.
  Auth is a later addition (see `api-spec.md`).
- **Administration beyond minimal.** No admin dashboard, no admin
  authentication, no role-based access control, no reporting, no payment
  oversight. Flights enter the system as seed data, not through an admin UI.
  The `User.role` field is modelled now (default `PASSENGER`) so RBAC can be
  added without a redesign.
- **Flight operations beyond the data model.** No flight creation/management
  UI or API, no schedule management, no aircraft management. `Flight.status`
  exists in the model; nothing in the MVP changes it after seeding.
- **Notifications beyond a placeholder.** No booking confirmation, payment,
  flight-status or reminder notifications are sent. The booking reference
  shown at creation time is the only confirmation in the MVP. A notification
  module is a named placeholder in the modular monolith, nothing more.
- **Everything in the README's "Future Expansion" list** (multiple airlines
  as a managed feature, loyalty, seat selection, online check-in, boarding
  passes, baggage, multi-currency, analytics, mobile app, partner
  integrations) — long-term possibilities, not MVP work.
- Seat selection, seat maps and per-seat pricing (the MVP books a number of
  seats on a flight, not specific seats).

## Later phases, in order (following the README roadmap)

1. **Phase 2 — Project Foundation:** scaffold Next.js frontend, Express +
   TypeScript backend, PostgreSQL + Prisma from `schema.prisma.draft`,
   `.env.example`, `GET /health` running.
2. **Phase 3/4 — MVP build:** flight search and booking flow end-to-end
   (frontend + backend), with seed flights.
3. **Auth + passenger accounts:** registration/login (session or token —
   undecided in the README, see open questions), profiles, booking history.
4. **Admin dashboard + flight operations:** flight management, reservation
   and passenger management, RBAC, reporting.
5. **Payments (README Phase 5):** select a gateway, integrate in test mode
   first, payment verification, confirmation/receipts, then cancellation +
   refund workflows and transaction integrity testing.
6. **Notifications:** booking/payment confirmations, flight status updates,
   reminders.
7. **Testing & security hardening (README Phase 6), then deployment
   (README Phase 7).** Basic tests for the booking flow should accompany
   step 2–3, not wait until here; the phase refers to the full testing and
   security pass.

## MVP done criteria

- A user can search seeded flights by origin, destination and date and see
  matching, available flights with fares.
- A user can book seats on one flight and immediately receives a unique
  `SKY-XXXXXX` booking reference.
- The same booking can be retrieved by reference and cancelled; after
  cancellation its status is `CANCELLED` and its seats are available again.
- Booking a flight with insufficient available seats is rejected.
- The API behaves as specified in `api-spec.md` and the data matches
  `database-design.md`.
