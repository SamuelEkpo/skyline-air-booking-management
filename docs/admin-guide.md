# Skyline Air — Administrator User Guide (Phase 9)

For the people who run Skyline Air day to day. Everything described
here exists in the product today; where a capability depends on a
go-live decision (payments, email), the guide says so plainly.

## 1. Signing in

- **Passengers** register/sign in at `/account` (email + password).
  Their bookings, tickets, inbox and support tickets live there.
- **Staff** work in the **Operations dashboard** at `/admin`:
  - Sign in with your **staff email + password** — no API key needed.
    Staff accounts (created in the dashboard, §3) carry one of the 15
    roles; what a signed-in staff member sees is limited by their
    role's permissions — sections they may not use are hidden, and the
    API refuses them regardless of the UI. A passenger account cannot
    open the console. The header shows who is signed in; **Sign out**
    clears the session.
  - The shared **admin integration key** remains as a secondary,
    collapsed option on the sign-in screen ("Use an integration key
    instead"), kept only for the browser tab. It is the break-glass /
    integration credential set by the system owner — treat it like a
    password; never share it in chat or email.

### First administrator (one-time setup)

The very first Super Administrator is created from environment
variables on the **backend** service (e.g. Render → backend service →
Environment), never from code:

| Variable | Meaning |
|---|---|
| `INITIAL_ADMIN_EMAIL` | Email for the first administrator (use lower case; sign in with exactly this address) |
| `INITIAL_ADMIN_PASSWORD` | Their password, at least 12 characters. Stored only as a bcrypt hash; never logged |
| `INITIAL_ADMIN_FIRST_NAME` / `INITIAL_ADMIN_LAST_NAME` | Optional display name for a newly created account (defaults "Skyline Administrator") |
| `INITIAL_ADMIN_RESET_PASSWORD` | Optional. Only when `true` does a restart replace an **existing** account's password with `INITIAL_ADMIN_PASSWORD` |

Set `INITIAL_ADMIN_EMAIL` + `INITIAL_ADMIN_PASSWORD`, restart/redeploy
the backend, then sign in at `/admin` with that email and password.
On start the backend creates the account (or promotes the existing
account with that email) to Super Administrator and logs the outcome
without the password. An existing account's password is **not**
changed unless `INITIAL_ADMIN_RESET_PASSWORD=true` — that is also the
recovery path if the administrator password is ever lost (set the
variables again with the reset flag, restart, sign in). While the
variables stay set, every restart re-asserts the Super Administrator
role for that email, so **remove `INITIAL_ADMIN_EMAIL` and
`INITIAL_ADMIN_PASSWORD` after the first successful sign-in** and
create any further staff accounts from the dashboard (§3).
- Roles (spec §5): Super Administrator, Administrator, Operations
  Manager, Flight Operations Officer, Airport Manager, Check-in
  Officer, Boarding Officer, Fleet Manager, Maintenance Personnel,
  HR Manager, Finance Manager, Customer Service Representative,
  Pilot, Cabin Crew, Passenger.

## 2. Operations console (`/admin`)

The console has a dark sidebar (a scrollable strip on mobile) with a
bookmarkable sub-route per module. Every route asks for staff sign-in
first if the browser does not hold a staff session yet (the
integration key, if used instead, is kept only for the browser tab),
so moving between sections never re-asks.

| Route | What is there |
|---|---|
| `/admin` | Overview — operations strip, KPI cards, network health (load-factor gauge, bookings by day, top routes, bookings-by-status donut), alerts, fleet and crew summaries |
| `/admin/flights` | Schedule table (occupancy, status) + flight creation, status transitions, crew assignment |
| `/admin/fleet` | Aircraft registry + maintenance records |
| `/admin/network` | Airports & routes |
| `/admin/bookings` | Latest reservations with truthful payment state |
| `/admin/passengers` | Passengers, their bookings, CRM profiles |
| `/admin/finance` | Finance summary, revenue by route, payment ledger, refunds, expenses |
| `/admin/reports` | Analytics charts/tables + PDF/Excel exports |
| `/admin/staff` | Staff accounts and roles |
| `/admin/support` | Support queue + notification delivery log |
| `/admin/audit` | Audit log |

- **KPI cards and charts are computed from the live database** on
  every load — there are no sample or hard-coded numbers. *Booked
  value* is the value of bookings, **not** collected revenue;
  collected revenue lives in Finance (§6) and Analytics (§7). Card
  payments run in **Flutterwave TEST mode** (or the stub provider
  where configured), so test payments are never revenue.
- **Tables** (flights, bookings, staff, passengers, support,
  notifications, audit, airports, routes, fleet, ledger, refunds,
  expenses, transactions) have client-side **search, status filter
  and pagination** over the rows loaded from the API; the counts
  shown say how many rows are loaded.
- **Permission gating is unchanged**: a section your credential may
  not read shows an honest "not available to this credential" notice
  on its route instead of data, and the API refuses the underlying
  requests regardless of the UI.
- Flight statuses are operational records entered by staff — they
  are **not** live aircraft tracking.

## 3. Staff & employees

- **Staff / employees** section (needs `employees:read`; editing
  needs `employees:write`): create staff accounts (name, email,
  employee ID, department, category, role), reset passwords, change
  roles/status.
- Only a **Super Administrator** (or the admin key) can create or
  modify another Super Administrator.
- Every create/update is written to the **audit log** (§8).

## 4. Flight operations

Managed from the dashboard's operations sections (needs
`flights:write` / related permissions):

- **Airports & routes** — add/edit airports (IATA codes are
  validated) and routes (origin ≠ destination, distance, duration,
  terminals, domestic/international).
- **Fleet** — aircraft registry (registration, model, capacity,
  cabin configuration, status: Available / Assigned / In Service /
  Under Maintenance / Grounded / Retired) and maintenance records
  with due dates and overdue flags. These records support operations;
  they do **not** replace certified maintenance systems.
- **Flights** — create/edit flights, assign aircraft (the system
  rejects overlapping assignments of the same aircraft), set status
  (Scheduled, Boarding, Departed, In Transit, Landed, Completed,
  Delayed, Cancelled).
- **Crew** — assign employees to flights by role on flight.
  Qualification, active-status and a duty-hours guardrail are
  enforced; the guardrail is internal policy support, not a
  regulatory compliance certificate.

## 5. Bookings, passengers, check-in & boarding

- **Passengers** section (needs `passengers:read`): search
  passengers, open a **CRM profile** (booking history, money
  collected, tickets, open support cases, staff notes/tags), and view
  a passenger's bookings. These reads are audit-logged.
- **Passenger self-service** (`/manage`, `/account`): retrieve a
  booking by reference, modify flight/class (fare difference shown —
  it is charged/refunded only once payments are live), cancel
  (a paid booking automatically raises a refund request), pay, check
  in per traveller, download PDF e-tickets and boarding passes.
- **Check-in window**: opens 48 hours before departure, closes 60
  minutes before. Each traveller gets their own boarding pass with a
  **signed QR code**.
- **Boarding validation** (gate staff; `boarding:validate`): scan
  the QR (or key in ticket number + booking reference) via
  `POST /api/admin/boarding/validate`. A pass validates exactly
  once — a second scan is refused (`ALREADY_BOARDED`); void or
  forged passes are refused. Every outcome is audit-logged. (There
  is no separate staff UI for this yet; gate tooling calls the API.)

## 6. Finance

- **Finance** section (needs `finance:read`): payment ledger,
  revenue by route/flight/day/month, expenses, outstanding payments
  (bookings whose payment is not PAID), and the active payment
  provider's name.
- **Payments** run through Paystack when configured (Samuel's
  decision). Until the Paystack account/keys exist, the provider is
  the **stub**: payments stay PENDING, no money is collected, and
  tickets state they are not valid for travel. Never tell a customer
  a stub payment was taken.
- **Refunds** (needs `refunds:approve` to approve): request →
  approve → provider executes. Partial refunds are supported; the
  refundable remainder is enforced by the server.
- Raw card details are never stored — Paystack hosts the card entry.

## 7. Analytics & exports

- **Analytics & reports** (needs `reports:read`): revenue, bookings,
  passengers, flights, routes, aircraft utilization, employees,
  refunds and transactions reports, with date-range and other
  filters, plus charts fed by the same numbers.
- **Exports** (needs `reports:export`): every report downloads as
  **PDF** or **Excel**, generated from the same computed figures as
  the on-screen report.

## 8. Support, notifications, audit

- **Support queue** (needs `support:manage`): passenger tickets
  (enquiries, complaints, feedback, lost baggage, refund requests),
  with a conversation thread and Open → In progress → Resolved →
  Closed workflow. A passenger reply reopens a resolved ticket.
- **Notification delivery log**: every notification event (booking
  confirmed, ticket issued, payment received, cancellation, flight
  status change, check-in opened, refund, support) with its delivery
  state per channel. `NOT_CONFIGURED` means no email provider is set
  yet — the email was **not** sent; in-app inbox delivery is
  separate and works today.
- **Audit log** (needs `admin:audit`): who did what, when — staff
  account changes, permission-gated reads of passenger data, payment
  mismatches, boarding validations, and more.

## 9. API access

- Interactive API documentation: `/api/docs` on the backend host
  (OpenAPI JSON at `/openapi.json`).
- Staff API access uses either a staff account's JWT (sent as
  `Authorization: Bearer <token>` from sign-in) or the admin key
  (`x-admin-key` header).

## 10. If something goes wrong

- Dashboard locked out: there is no self-service password reset. The
  system owner recovers access with the `INITIAL_ADMIN_*` environment
  variables (§1, "First administrator") or the integration key.
- Payments look stuck PENDING: check the Finance view — if the
  provider reads STUB, no gateway is configured (go-live gate, see
  `docs/production-checklist.md`); if PAYSTACK, use the booking's
  "check status" action and confirm the webhook URL in the Paystack
  dashboard.
- Data questions: the audit log (§8) is the first place to look —
  it records the actor, action and entity for staff operations.
