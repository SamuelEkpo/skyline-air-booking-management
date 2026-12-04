# Skyline Air — Deployment Guide (Phase 9)

How to deploy the complete Skyline Air system (backend API + frontend)
to a production host. Written against the current codebase; the
reference host is **Render** (the demo already runs there), but the
backend is a plain Node process and the frontend a plain Next.js app —
any host that runs Node 20+ and can reach a PostgreSQL database works.

> **Status (2026-12-04):** the phase branches (phase1…phase9) HAVE
> been merged to `main` and `main` has been pushed to GitHub; the
> full backend suite passes on the merged tree (181/181, PostgreSQL)
> and the frontend typecheck + production build are clean. Nothing
> in this guide has been executed against a production environment
> yet — deployment itself remains Samuel's go-live step — see
> `docs/production-checklist.md` for the gates.

## 1. Architecture at deploy time

| Piece | What it is | Needs |
|---|---|---|
| Backend | Express + TypeScript, compiled with `tsc` (`backend/dist`) | Node 20+, `DATABASE_URL`, secrets (below) |
| Frontend | Next.js 15 production build | `NEXT_PUBLIC_API_URL` pointing at the backend's public URL |
| Database | PostgreSQL 14+ with Prisma migrations in `backend/prisma/migrations` | Automated backups (host feature or `backend/scripts/backup.sh` on a schedule) |
| Payments | Flutterwave (adapter activates only when `FLUTTERWAVE_SECRET_KEY` is set; Paystack adapter dormant) | Webhook URL + secret hash registered in the Flutterwave dashboard |
| Email | HTTP provider adapter (activates only when `EMAIL_PROVIDER=http` + API settings) | Provider account (decision open, roadmap §6.3) |

## 2. Backend (Render web service)

1. Create a Web Service from this repo, root directory `backend`.
2. Build command: `npm install && npx prisma generate && npm run build`
3. Start command: `npx prisma migrate deploy && node dist/server.js`
   (`migrate deploy` applies the versioned migrations — never
   `db push` or `migrate reset` in production.)
4. Environment variables — set every name in
   `backend/.env.production.example`. In particular:
   - `NODE_ENV=production`
   - `DATABASE_URL` — the production PostgreSQL connection string.
   - `JWT_SECRET`, `ADMIN_API_KEY` — fresh random values
     (`openssl rand -hex 32`). **The server refuses to start** if
     these are unset or still the documented development defaults.
   - `CORS_ORIGIN` — the frontend's public origin (comma-separated
     if several). Without it CORS stays permissive (demo behaviour).
   - `FLUTTERWAVE_SECRET_KEY` + `FLUTTERWAVE_WEBHOOK_SECRET` —
     test keys first (see checklist). `FLUTTERWAVE_REDIRECT_URL`
     points at the frontend booking-manage page.
5. Health check path: `/health`.
6. First boot seeds nothing. To load the reference network (airports,
   routes, aircraft, sample schedule) run the seed once against the
   production database from a trusted shell:
   `DATABASE_URL=… npx tsx prisma/seed.ts` — or skip it and create
   operational data through the admin dashboard.

## 3. Frontend (Render static/web service)

1. Create a Web Service, root directory `frontend`.
2. Build command: `npm install && npm run build`
3. Start command: `npm run start`
4. Environment: `NEXT_PUBLIC_API_URL=https://<your-backend-host>`
   (no trailing slash). It is baked into the build — changing it
   requires a rebuild.

## 4. Flutterwave wiring (after the sandbox sign-off)

Flutterwave is Skyline's active payment provider per Samuel's
decision of 2026-12-04 (the Paystack adapter remains in the
codebase, dormant — select it with `PAYMENT_PROVIDER`).

1. In the Flutterwave dashboard, set the webhook URL to
   `https://skyline-air-backend.onrender.com/api/payments/webhook/flutterwave`
   and set a webhook secret hash; put the same value in the
   backend's `FLUTTERWAVE_WEBHOOK_SECRET` (webhooks are
   authenticated by comparing the `verif-hash` header to it).
2. Set `FLUTTERWAVE_SECRET_KEY` on the backend to the **live** key
   and redeploy.
3. Smoke-test with a small real transaction, then verify in the
   admin Finance view that the payment shows as PAID and the ticket
   as valid for travel. (The go-live sequence, including the sandbox
   run with the test key, is in `docs/production-checklist.md`.)

## 5. Backups

- If the Postgres host provides automated backups, enable them and
  note the retention in the checklist.
- Otherwise schedule `backend/scripts/backup.sh` (pg_dump custom
  format) and copy dumps off-host.
- **Restore-test** into a scratch database with
  `backend/scripts/restore.sh` before go-live and after any dump
  format change. This procedure was executed and verified locally in
  Phase 9 (see `docs/production-checklist.md`).

## 6. Testing the deployment

- Backend: `GET /health` → `{"status":"ok",…}`.
- Full local verification suites (run before every deploy):
  - Backend API suite: `cd backend && npm test` (PostgreSQL test DB).
  - Browser e2e: `cd frontend && npm run test:e2e` (boots the whole
    stack incl. a stub Paystack gateway; see `frontend/e2e/run.sh`).
- API documentation for the deployed service: `/api/docs`
  (OpenAPI JSON at `/openapi.json`).

## 7. Rollback

Redeploy the previous commit on both services. Database migrations
are additive in Phases 6–9; a code rollback does not require a
database rollback. If a migration itself must be reverted, restore
the pre-deploy backup into a scratch database first and rehearse
before touching production data.
