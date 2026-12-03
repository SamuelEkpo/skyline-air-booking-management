# SKYLINE AIR MANAGEMENT SYSTEM — MASTER SPECIFICATION

Provided by Samuel on 2026-12-03 (via WhatsApp) as the governing specification
for the Skyline Air project. Repository:
`skyline-air-booking-management` (GitHub: SamuelEkpo/skyline-air-booking-management).
This file lives outside the repo until the current phase branch lands, then it
will be committed to `docs/`.

## 1. Role and responsibility
Elite team (architects, full-stack developers, UI/UX, DB engineers, security,
QA) responsible for the full lifecycle of a serious commercial aviation
technology product — not a basic demo: scalable, secure, maintainable,
production-ready.

## 2. Project objective
Centralized platform for Skyline Air operations: administration, flight
scheduling/operations, aircraft/fleet, passengers, reservations/bookings,
ticket issuance, online check-in, boarding, baggage, employees/crew, routes,
airports, payments, finance, CRM, operational reporting, management analytics.
Different interfaces/permissions for administrators, employees, operational
personnel and passengers.

## 3. System architecture
Modular architecture. Inspect the existing environment/repo first; preserve
functional existing implementations; avoid unnecessary dependencies.
Recommended stack if from scratch — Frontend: Next.js, React, TypeScript,
Bootstrap 5, responsive CSS, reusable components. Backend: Node.js, NestJS or
Express + TypeScript, REST, JWT auth. Database: PostgreSQL, Prisma ORM, proper
relational design. Plus Redis (caching/background jobs where necessary),
cloud file storage, email notifications, payment gateway integration,
automated testing. Must support future expansion.

## 4. Core modules
- A. Administration dashboard: total/scheduled/active/completed/cancelled
  flights, passengers, bookings, confirmed/pending reservations, revenue,
  outstanding payments, available/maintenance aircraft, employee stats;
  interactive analytics, revenue + flight charts, recent transactions,
  recent bookings, notifications, alerts.
- B. Flight management: CRUD + scheduling, aircraft/airport assignment,
  dates/times, flight numbers, capacity, classes, status monitoring.
  Statuses: Scheduled, Boarding, Departed, In Transit, Landed, Completed,
  Delayed, Cancelled. Search/filtering. Prevent aircraft/crew scheduling
  conflicts. Operational statuses must NOT be presented as real-time
  aircraft tracking unless connected to a verified aviation data provider.
- C. Reservation/booking engine: search, compare, classes, seat selection,
  passenger info, review, payment, confirmation; unique booking reference;
  one-way/return, multiple passengers, adults/children/infants, modification,
  cancellation, refunds. Prevent duplicates and overbooking;
  transaction-safe seat inventory.
- D. Passenger management: admin views/search, booking history, tickets,
  travel records, permitted updates, complaints, service requests. Passenger
  personal accounts. Protect sensitive data (access controls, encryption).
- E. Ticketing: automatic e-ticket generation, unique ticket numbers,
  passenger/flight/seat/class details, booking reference, payment + ticket
  status. Downloadable PDF tickets; email delivery. Tickets valid only
  after payment + confirmation conditions are satisfied.
- F. Online check-in & boarding: passenger check-in (retrieve, verify,
  seat select/confirm, boarding pass); airport personnel: passenger search,
  reference verification, boarding-pass validation, boarding status,
  checked-in/boarded monitoring. QR-based validation; prevent duplicate
  boarding validations.
- G. Aircraft/fleet: registration, model, manufacturer, category, capacity,
  cabin config, availability, status (Available, Assigned, In Service,
  Under Maintenance, Grounded, Retired), maintenance schedules, inspections,
  history, reminders, reports. Must not replace certified maintenance
  records/safety systems.
- H. Routes & airports: airports (codes, locations, countries, cities),
  routes, distances, durations, terminals; domestic + international;
  validate codes, prevent invalid routes.
- I. Employees & crew: profiles, IDs, departments, positions, status,
  contact, schedules, responsibilities. Categories: pilots, cabin crew,
  ground ops, customer service, flight ops, finance, HR, administrators,
  maintenance. Crew assignments account for qualifications, authorization
  and duty-time limitations. Ordinary scheduling is NOT proof of aviation
  regulatory compliance.
- J. Financial management: booking payments, ticket revenue, payment
  verification, refunds, transactions, revenue reports, expenses,
  summaries, outstanding payments. Configurable currencies. Gateway
  integration with secure server-side verification. Sandbox credentials
  during development. Never store raw card details.
- K. CRM: enquiries, complaints, support tickets, feedback, lost baggage
  reports, refund requests, booking assistance, notification management;
  CSR interface.
- L. Notifications: booking, payment, ticket issuance, schedule changes,
  delays, cancellations, check-in reminders, boarding announcements,
  refund updates. Email initially; architecture must support SMS and
  WhatsApp later.
- M. Reporting & analytics: revenue, bookings, passengers, flights, routes,
  aircraft utilization, employees, refunds, payment transactions. Export
  PDF and Excel for authorized users.

## 5. Roles and RBAC
Backend-enforced RBAC with 15 roles: Super Administrator, Administrator,
Operations Manager, Flight Operations Officer, Airport Manager, Check-in
Officer, Boarding Officer, Fleet Manager, Maintenance Personnel, HR
Manager, Finance Manager, Customer Service Representative, Pilot, Cabin
Crew, Passenger. Clearly defined permissions per role; administrative
activity (audit) logs.

## 6. UI/UX
Enterprise-grade aviation software look: navy blue, sky blue, white, light
grey; professional typography; clean dashboards; consistent spacing; modern
navigation; professional tables; interactive charts; elegant modals; clear
status indicators. Responsive: desktop, laptop, tablet, mobile. Separate
layouts: public website, admin dashboard, operations dashboard, employee
portal, passenger portal. Avoid generic templates/unfinished Bootstrap
styling.

## 7. Security
Secure authentication, password hashing, RBAC authorization, input + API
validation, rate limiting, secure sessions, CSRF where applicable, XSS and
SQL-injection prevention, secure file uploads, audit logging, env-var
protection, proper error handling, DB backups. HTTP-only cookies where
appropriate. Never expose passwords, tokens, secrets or sensitive passenger
data in frontend responses or logs.

## 8. Database design
Normalized relational schema. Candidate entities: Users, Roles,
Permissions, Employees, Passengers, Aircraft, AircraftMaintenanceRecords,
Airports, Routes, Flights, FlightAssignments, CrewAssignments, Bookings,
BookingPassengers, Seats, SeatReservations, Tickets, BoardingPasses,
CheckIns, Payments, Refunds, Expenses, Notifications, SupportTickets,
AuditLogs. Proper FKs, indexes, constraints; no unnecessary duplication;
transactions for booking/payment/seat operations.

## 9. API development
Structured, documented APIs organized by module: /api/auth, /api/admin,
/api/flights, /api/bookings, /api/passengers, /api/tickets, /api/check-in,
/api/boarding, /api/aircraft, /api/airports, /api/routes, /api/employees,
/api/crew, /api/payments, /api/refunds, /api/reports, /api/notifications,
/api/support. Consistent responses, validation, auth + authorization
middleware, pagination, filtering, sorting, proper HTTP status codes,
centralized error handling. Document with Swagger/OpenAPI.

## 10. Testing and QA
A feature is not complete because its interface exists. Cover: auth,
authorization, flight creation/scheduling, booking, seat allocation,
overbooking prevention, payment verification, ticket generation, check-in,
boarding validation, refunds, employee management, fleet management,
financial reports. Unit, integration, API, e2e and security tests. Resolve
errors before production deployment.

## 11. Development roadmap (phases, in order)
1. Project foundation: repo inspection, architecture, DB planning, env
   config, authentication, RBAC, global UI structure.
2. Administrative foundation: admin dashboard, user management, employee
   management, permissions, audit logs.
3. Airline operations: airports, routes, aircraft, flight scheduling,
   flight assignments, crew assignments.
4. Reservation engine: search, booking, passenger registration, seat
   selection, booking confirmation.
5. Passenger services: ticket generation, passenger portal, online
   check-in, boarding passes, QR validation.
6. Financial operations: payment integration, transactions, refunds,
   revenue reporting.
7. Customer service: support tickets, complaints, notifications, customer
   management.
8. Analytics: management dashboards, operational reports, financial
   analytics, exports.
9. Testing & deployment: comprehensive testing, security assessment,
   performance optimization, production configuration, deployment docs.

## 12. Development rules
1. Never implement fake functionality and present it as complete.
2. Never use hardcoded dashboard statistics as real operational data.
3. Never expose sensitive information.
4. Never bypass backend authorization.
5. Never create unnecessary database tables.
6. Never duplicate existing functionality.
7. Never ignore TypeScript or runtime errors.
8. Never leave critical workflows unfinished.
9. Never compromise existing working features.
10. Never mark untested features as production-ready.
Reusable components, clean code, modular backend, organized frontend,
version-controlled migrations, env-var configuration, documentation
throughout.

## 13. Aviation boundaries
This is an airline business/operational management system — NOT flight
control, ATC, or a certified safety-critical system. Do not invent aviation
regulatory requirements; identify the applicable jurisdiction before
implementing regulatory workflows. Design for human authorization,
verification and auditability. Do not claim regulatory certification or
compliance without independent verification.

## 14. Expected deliverables
Complete source (frontend + backend), DB schema + migrations, auth +
authorization, functional admin dashboard, employee portal, passenger
portal, flight management, booking engine, ticketing, check-in/boarding,
fleet management, financial management, reporting/analytics, API docs,
testing docs, env config guide, deployment docs, administrator user guide.

## 15. Execution instructions
Analyze the existing environment first; do not generate hundreds of files
immediately. First produce: project architecture, system module breakdown,
database design, technology stack assessment, development roadmap,
identified technical risks. Then implement systematically, one phase at a
time. At the end of each phase: summarize completed functionality, identify
outstanding tasks, run relevant tests, fix errors, verify integration,
update documentation. Do not stop after creating the dashboard.

## Success criterion
Skyline Air can use the platform as its centralized digital management
environment for administration, reservations, flight operations,
passengers, employees, financial operations and customer services. Build
for reliability, security, scalability and long-term commercial use.
