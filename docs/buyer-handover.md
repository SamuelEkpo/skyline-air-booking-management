# Skyline Air — Buyer Handover Guide

This document is the transfer pack for the Skyline Air Booking and
Management Platform. It describes what the system is, where it runs,
every configuration value it needs (names and purposes only — no
secret values appear anywhere in this guide), which third-party
accounts the business depends on, how a buyer sets the system up from
scratch, how to rotate every secret after transfer, and the honest
limitations of the current deployment.

> **What Skyline Air is — and is not.** Skyline Air is an airline
> business/operations management system: reservations, ticketing,
> check-in/boarding, fleet, crew, finance, CRM, notifications and
> reporting. It is **not** a certified aviation safety system, not
> flight control, and it makes no regulatory-compliance claims.
> Operational flight statuses are the airline's own data; the system
> does not present them as real-time aircraft tracking (no external
> aviation data feed is connected — see *Known limitations*).

---

## 1. System overview

| Layer | Technology | Notes |
|---|---|---|
| Frontend | Next.js (React + TypeScript) | Public site, passenger account area, staff/admin dashboard |
| Backend | Node.js + Express + TypeScript | REST API, documented at `/openapi.json` |
| Database | PostgreSQL via Prisma ORM | Schema + seed in `backend/prisma/` |
| Payments | Flutterwave (active) | Server-side verification + signed webhooks; Paystack code present but dormant |
| Email | Resend | Via the backend's notification engine (see §4) |
| Social login | Google OAuth (live) | Facebook/Microsoft code present, unconfigured (see §8) |

**Modules** (per the governing specification): administration
dashboard, flight management, reservation/booking engine with
transaction-safe seat inventory, passenger management, e-ticketing
with PDF tickets, online check-in and QR boarding validation,
aircraft/fleet, routes & airports, employees & crew, financial
management (payments, refunds, revenue), CRM/support tickets,
event-driven notifications, and reporting/analytics with PDF/Excel
export. Access control is backend-enforced RBAC across 15 roles,
with an audit log of administrative activity.

**Repository layout**

```
backend/    Express API, Prisma schema/migrations/seed, Vitest suite
frontend/   Next.js app (public site, /search, /booking, /destinations,
            /help, /about, /account, /manage, /admin + module sub-routes)
database/   Database design notes
docs/       Specification, API spec, deployment + admin guides, this file
```

## 2. Live deployment (current)

| Piece | URL |
|---|---|
| Public site + passenger/admin apps | https://skyline-air-frontend.onrender.com |
| API | https://skyline-air-backend.onrender.com |
| API health check | `GET https://skyline-air-backend.onrender.com/health` → `{"status":"ok"}` |
| API documentation | `GET https://skyline-air-backend.onrender.com/openapi.json` |

Both services run on **Render** (free tier — see §7 for the
operational consequences). The database is a **Neon** PostgreSQL
project. A buyer may keep this topology or redeploy elsewhere; §5 is
the from-scratch setup.

## 3. Environment variables — complete checklist (values-free)

Set these on the **backend** service unless marked *frontend*. "Req."
= required for the system to run correctly in production.

### Core

| Variable | Req. | Purpose |
|---|---|---|
| `DATABASE_URL` | ✅ | PostgreSQL connection string (Neon). The only way the backend reaches its data. |
| `JWT_SECRET` | ✅ | Signs passenger session tokens. Production refuses a weak/default value. |
| `ADMIN_API_KEY` | ✅ | Staff/admin gate key, sent as the `x-admin-key` header. Treat like a root password. |
| `NODE_ENV` | ✅ | Set to `production` (enables the production secret guard and strict CORS behaviour). |
| `PORT` | — | HTTP port; Render supplies it. Defaults to 4000 locally. |
| `CORS_ORIGIN` | ✅ | The exact frontend origin allowed to call the API (the frontend URL above). |
| `FRONTEND_URL` | ✅ | Public frontend base URL — OAuth callbacks and payment returns land here. |
| `PUBLIC_API_URL` | — | The backend's own public URL when it differs from the host's view; Render's `RENDER_EXTERNAL_URL` is used automatically when this is unset. |

### Payments — Flutterwave (active provider)

| Variable | Req. | Purpose |
|---|---|---|
| `FLUTTERWAVE_SECRET_KEY` | ✅ | Server-side Flutterwave API key. **Test** key (`FLWSECK_TEST-…`) in the current deployment; a **live** key only after account activation (§6). |
| `FLUTTERWAVE_WEBHOOK_SECRET` | ✅ | The webhook secret hash configured in the Flutterwave dashboard; the backend verifies the `verif-hash` header of every webhook against it. The two must match exactly. |
| `FLUTTERWAVE_REDIRECT_URL` | ✅ | Where customers land after checkout: `<frontend>/manage`. |
| `FLUTTERWAVE_API_BASE_URL` | — | API base override (tests/stubs only; leave unset in production). |
| `PAYMENT_PROVIDER` | — | Optional explicit provider override (`FLUTTERWAVE` / `PAYSTACK` / `STUB`). Unset = automatic: Flutterwave when its key is present. |

### Payments — Paystack (dormant)

| Variable | Req. | Purpose |
|---|---|---|
| `PAYSTACK_SECRET_KEY` | — | Only used if `PAYMENT_PROVIDER=PAYSTACK` is deliberately selected. Not set in the current deployment. |
| `PAYSTACK_API_BASE_URL` | — | Override for tests; leave unset in production. |

### Email — Resend

| Variable | Req. | Purpose |
|---|---|---|
| `EMAIL_PROVIDER` | ✅* | Set to `resend` to enable real email. Unset = emails are recorded `NOT_CONFIGURED` and **not sent** (in-app notifications still work). |
| `EMAIL_API_KEY` | ✅* | A Resend API key. Secret — set only in the host's env settings. |
| `EMAIL_FROM` | ✅* | Sender address. Start with `onboarding@resend.dev` (Resend's shared test sender — it can only deliver to the Resend account owner's own address). **To email arbitrary customers, verify your own domain in Resend and use an address on it.** |
| `EMAIL_API_URL` | — | Defaults to `https://api.resend.com/emails` for the `resend` provider; set only to override. (`EMAIL_PROVIDER=http` + this URL remains available for any other provider with the same JSON shape.) |

\* Required *for email delivery*; the rest of the system runs without them.

### Social login — OAuth (each provider independent; both values or neither)

| Variable | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google sign-in for passengers. **Configured and live.** |
| `FACEBOOK_CLIENT_ID` / `FACEBOOK_CLIENT_SECRET` | Facebook sign-in. Not configured (no app created). |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` | Microsoft sign-in. Not configured (needs an Azure directory — §8). |

Callback URLs to register in each provider console:
`https://<backend-host>/api/auth/oauth/{google|facebook|microsoft}/callback`

### Tuning (optional, defaults shown)

| Variable | Default | Purpose |
|---|---|---|
| `AUTH_LOGIN_RATE_LIMIT_MAX` | 20 | Login attempts per IP per 15 min. |
| `BOOKING_RATE_LIMIT_MAX` | 30 | Booking creations per IP per 15 min. |
| `CHECKIN_OPEN_HOURS_BEFORE_DEPARTURE` | 48 | When online check-in opens. |
| `CHECKIN_CLOSE_MINUTES_BEFORE_DEPARTURE` | 60 | When online check-in closes. |

### Frontend

| Variable | Req. | Purpose |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | ✅ | The backend's public URL, baked into the frontend at build time. Changing it requires a frontend rebuild/redeploy. |

## 4. How payments and email actually behave (no surprises)

- A booking's payment starts `PENDING`. It becomes `PAID` **only**
  through verified provider evidence: Flutterwave's signed webhook,
  or the backend asking Flutterwave directly (`verify_by_reference`)
  — which the customer's return page triggers automatically after
  checkout. A browser redirect alone never marks anything paid.
- Tickets are issued on booking but are **valid for travel only once
  payment is collected**; the ticket and the customer's messages say
  so until then.
- Every notification event writes a delivery record. Email rows read
  `SENT` only when the provider accepted the message,
  `NOT_CONFIGURED` when no provider is set, and `FAILED` with the
  provider's reason otherwise. Nothing is ever silently "sent".

## 5. Buyer setup guide (from scratch)

1. **Get the code.** Transfer/clone this GitHub repository. All
   configuration is env-based; there are no secrets in the repo.
2. **Create a PostgreSQL database** (Neon, or any Postgres 14+).
   Keep its connection string for `DATABASE_URL`.
3. **Backend deploy** (Render, or any Node host):
   - Root/build: `backend/`, build `npm install && npm run build`,
     start `npm start` (see `docs/deployment.md` for the exact
     production configuration used today).
   - Set the backend env vars from §3.
   - Apply the schema and seed reference data:
     `npx prisma migrate deploy` (or `db push` for a fresh demo),
     then `npx prisma db seed` — this loads airports, routes,
     flights and demo accounts. **Demo/seed accounts are for
     evaluation only: set real staff passwords (or delete the demo
     users) before carrying real passengers.** Staff access is
     additionally gated by `ADMIN_API_KEY`.
4. **Frontend deploy:** set `NEXT_PUBLIC_API_URL` to the backend URL,
   build and deploy `frontend/`.
5. **Flutterwave:** create your own Flutterwave account (or receive
   the transferred one — §6). In **test mode** first: generate the
   test secret key, set the webhook URL to
   `https://<backend-host>/api/payments/webhook/flutterwave` with a
   secret hash, and put the same hash in `FLUTTERWAVE_WEBHOOK_SECRET`.
   Run a test-card booking end to end and confirm the booking flips
   to `PAID`. Only then complete Flutterwave's account activation
   (KYC) and swap in live keys.
6. **Resend:** create an account, create an API key, set the three
   `EMAIL_*` values (§3). Send yourself a booking confirmation via
   `onboarding@resend.dev` first; then verify your sending domain in
   Resend and switch `EMAIL_FROM` to it before emailing customers.
7. **Google sign-in (optional):** create a Google Cloud project +
   OAuth client with the callback URL from §3 and set the two env
   vars; the button appears automatically once configured.
8. **Smoke-test the whole journey:** search → book → pay (test card)
   → ticket shows valid → check in → boarding pass → scan/validate.
   The backend test suite (§9) covers each step automatically.

## 6. Accounts & services to transfer or recreate

| Service | What it holds | Transfer path |
|---|---|---|
| **GitHub repository** | All source code, docs, history | Transfer repo ownership to the buyer's GitHub account/org, or add them as owner and remove the seller. |
| **Render** (2 services) | Frontend + backend hosting, env vars | Transfer the services/workspace, or the buyer redeploys from the repo with §5 and the DNS/URLs move. **Env values must be re-entered or exported securely at handover — they are the secrets.** |
| **Neon** | The production PostgreSQL database (all bookings, users, payments) | Transfer the project to the buyer's Neon org, or dump/restore into the buyer's database (`backend/scripts/backup.sh` / `restore.sh`). |
| **Google Cloud project** | The Google OAuth client behind "Continue with Google" | Transfer project ownership, or the buyer creates their own OAuth client and swaps the two env vars (5-minute job). |
| **Flutterwave account** | Payment processing; currently in **test mode** | Business accounts are tied to the registered business/KYC. Usually the buyer creates **their own** Flutterwave account and swaps `FLUTTERWAVE_*` env values; if the account itself is part of the sale, complete Flutterwave's ownership-change process with their support. **Account activation (KYC) is still pending** — live payments require it, whoever owns the account. |
| **Resend account** | Email sending + API key | Buyer creates their own account and API key; swap the `EMAIL_*` env values. Verify the sending domain under the buyer's account. |

**Immediately after transfer, rotate every secret (§7).** Until
rotation is done, the seller technically retains access to anything
whose credential didn't change.

## 7. Secret rotation checklist (do all of these at handover)

1. `JWT_SECRET` — set a new random value. (Logs out every passenger
   session; harmless.)
2. `ADMIN_API_KEY` — set a new random value; give it only to the
   buyer's staff admins.
3. `DATABASE_URL` — rotate the database password in Neon (or the
   buyer's new database makes this moot) and update the env var.
4. Flutterwave — in the (buyer's) dashboard: regenerate the API
   secret key, set a **new webhook secret hash**, and update
   `FLUTTERWAVE_SECRET_KEY` + `FLUTTERWAVE_WEBHOOK_SECRET` to match.
5. Resend — revoke the old API key, create a new one, update
   `EMAIL_API_KEY`.
6. Google OAuth — rotate the client secret in Google Cloud (or the
   buyer's own client replaces it); update `GOOGLE_CLIENT_SECRET`.
7. Staff accounts — set new passwords for every staff/operations
   account, and delete demo/seed users.
8. Hosting — change the Render account/workspace owner and remove
   the seller's access; same for Neon and GitHub.

## 8. Known limitations (stated plainly)

- **Microsoft login** is fully coded but **unconfigured**: it needs
  an Azure directory + app registration, which requires an Azure
  account (signup asks for a card for identity verification). Set
  `MICROSOFT_CLIENT_ID/SECRET` afterwards and the button appears.
  See `docs/social-login-setup.md`.
- **Facebook login** is coded but unconfigured — no Facebook app
  exists. Same setup doc.
- **Email to customers** needs the Resend key set (§3) **and** a
  verified sending domain; `onboarding@resend.dev` only reaches the
  account owner's own inbox. Until then, email records honestly read
  `NOT_CONFIGURED`.
- **Flutterwave is in test mode.** No real money has been processed.
  Live mode requires completing Flutterwave's account activation
  (business KYC) and swapping the test keys for live keys.
- **No external flight-data feed** (e.g. FlightAware) is connected.
  The departures/arrivals board runs on Skyline's own operational
  data and is labelled as such. Connecting a provider is future
  work, not a configuration toggle.
- **Free-tier hosting sleeps.** On Render's free tier the backend
  spins down when idle (first request can take ~30–60s) and Neon
  free compute also idles. Fine for demos and evaluation; move both
  to paid tiers before carrying real customers (§9 note).
- **Booking latency:** a booking creation makes several sequential
  database round trips by design (inventory checks → transaction →
  confirmation). The 2026-12-05 round-up parallelised the independent
  pre-transaction reads and the post-booking notifications; against a
  remote pooled database a booking still takes a few seconds.
- **SMS/WhatsApp notifications** are not implemented — the
  notification engine supports email + in-app today; the channel
  model leaves room to add them.

## 9. Testing & demo guidance

- **Backend suite:** `cd backend && npm test` — Vitest against a
  disposable PostgreSQL test database (221 tests at handover: auth,
  RBAC, booking/seat-inventory integrity incl. transaction-failure
  containment, payments incl. Flutterwave webhook/verify, ticketing,
  check-in/boarding, notifications incl. the Resend contract,
  reports, security). All must pass before any deploy.
- **Frontend gates:** `cd frontend && npx tsc --noEmit && npm run build`.
- **Demo data:** the seed loads 11 airports (LOS, ABV, PHC, KAN, ENU,
  ACC, LHR, DXB, JFK, ATL, JNB) and scheduled flights between them —
  enough to demo search → book → pay → check-in immediately.
- **Test payments:** use Flutterwave's published test card in test
  mode; a paid test booking (reference `SKY-U0PFXP`, ₦52,000) already
  exists in the production database as end-to-end proof.
- **Before real customers:** paid Render tier (no sleep), paid/awake
  Neon compute, Flutterwave live activation, verified email domain,
  and §7 rotation completed.

### Suggested buyer demo script (≈10 minutes, honest throughout)

1. **Homepage (`/`)** — photo hero, booking widget, live departures
   board and network stats from the API. Say plainly: showcase
   imagery is generated artwork, not operational photography.
2. **Search (`/search`)** — pick a seeded route (e.g. LOS → ABV);
   filters, fare-class cards and totals are real API data.
3. **Booking (`/booking/…`)** — passengers → visual seat map →
   baggage/extras → payment. **Payments are Flutterwave TEST mode**:
   use Flutterwave's published test card, say so out loud, and show
   the confirmation with e-ticket/boarding-pass visual. No real money
   moves in the demo.
4. **Manage (`/manage`)** — retrieve the booking by reference + name;
   check-in window and boarding pass behave per the real rules.
5. **Account (`/account`)** — passenger sign-in, trips, inbox,
   support ticket.
6. **Admin console (`/admin`, staff sign-in in the footer)** — unlock
   with the admin key, then walk the sidebar: Overview KPIs and
   charts (all computed live; booked value ≠ collected revenue),
   Flights (create/status/crew), Fleet, Airports & routes, Bookings,
   Passengers/CRM, Finance (ledger shows TEST/stub payments as not
   collected), Reports (download a real PDF export), Staff, Support,
   Audit log. Tables search/filter/page over the loaded rows.
7. **Close on the honest limits** (§8): free-tier cold starts,
   TEST payments, email domain verification, and the go-live list
   above. Nothing in the demo needs a claim the system cannot back.

## 10. Further documentation

- `docs/deployment.md` — the production deployment configuration.
- `docs/production-checklist.md` — go-live checklist.
- `docs/admin-guide.md` — staff/admin operations.
- `docs/api-spec.md` + `/openapi.json` — the API contract.
- `docs/social-login-setup.md` — OAuth provider setup, step by step.
- `docs/security-assessment.md` — the Phase 9 security review.
- `docs/SKYLINE_MASTER_SPEC.md` — the governing product specification.
