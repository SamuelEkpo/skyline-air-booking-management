# Skyline Air — Production Checklist (Phase 9)

Everything that must be true before Skyline Air takes real bookings.
Items are split into **build state** (verified by Edith in Phase 9 —
evidence in `docs/security-assessment.md` and
`docs/performance-notes.md`) and **go-live gates** (decisions/actions
only Samuel can take). Nothing here is pre-ticked on Samuel's behalf.

## Build state — verified in Phase 9

- [x] Full backend suite green against PostgreSQL: **181/181 tests,
      15 files** (Phase 9 run; details in `docs/BUILD_NOTES.md`).
- [x] End-to-end journeys verified against the running stack
      (production-mode backend + built frontend + stub Paystack):
      the HTTP-level journey (`frontend/e2e/api-journey.cjs`, the
      exact calls the UI makes) passes **25/25 checks** — search →
      book → pay → ticket valid → check-in → boarding validation
      (second scan refused) → support ticket in the admin queue →
      revenue PDF export → admin API 401/403 gates. The Playwright
      browser suite (`frontend/e2e/journeys.spec.ts`) encodes the
      same journeys for a real browser and its API-level test
      passes; the two browser-driving tests could not execute in
      the build VM because its sandboxed Chromium is
      network-isolated from localhost (ERR_CONNECTION_REFUSED on
      page.goto, host curl succeeds) — run `npm run test:e2e` once
      on any normal machine/CI to execute them. This is an
      environment limitation, not a product failure, and it is the
      one item on this list verified by proxy rather than directly.
- [x] Frontend typecheck + production build clean; backend `tsc` clean.
- [x] OpenAPI document current (generated from code; `/openapi.json`).
- [x] Production secret guard: the server refuses to boot with
      `NODE_ENV=production` on the documented development
      `JWT_SECRET` / `ADMIN_API_KEY` defaults.
- [x] Dependency audit performed (OSV; `npm audit` is blocked by this
      environment's registry policy). Runtime dependencies clean;
      remaining findings are dev-tooling only — see
      `docs/security-assessment.md`.
- [x] Backup + restore **executed and verified** locally (below).

## Backup & restore — local verification (Phase 9)

Procedure (repeat against the production database tooling at go-live):

```bash
# 1. Dump the seeded database
DATABASE_URL=<db-url> backend/scripts/backup.sh /tmp/skyline-backups
# 2. Create a scratch database and restore into it
TARGET_DATABASE_URL=<scratch-db-url> backend/scripts/restore.sh /tmp/skyline-backups/skyline-*.dump
# 3. Compare row counts on the core tables (Booking, Payment, Ticket,
#    Flight, User) between source and restored databases — must match.
```

Phase 9 measured result (2026-12-04, local PostgreSQL 16): dump of
the scale-test database (5,030 bookings / 5,030 payments) =
**645,689 bytes** custom-format; restore into a scratch database
reproduced identical row counts — Booking 5,030, Payment 5,030,
Ticket 20, Flight 304, User 29, PAID payments 5,000. Also recorded
in `docs/BUILD_NOTES.md` (Phase 9 section).

## Go-live gates — Samuel's decisions/actions

1. **Merge the phase branches to `main`** in order
   (phase1…phase9-readiness) and deploy from `main`
   (`docs/deployment.md`). **Merge DONE 2026-12-04** — fast-forward
   merge, pushed to GitHub, full suite green on the merged tree
   (181/181). Deployment itself is still pending.
2. **Production PostgreSQL hosting.** Recommendation (roadmap §6.2):
   Neon (persistent free tier, automated backups). Render Postgres
   and Supabase are workable alternatives. Provision it and set
   `DATABASE_URL` on the backend service.
3. **Paystack account + keys.** Create the Paystack business account,
   provide the **test** secret key through a secure channel, and run
   the sandbox pass: initialize → hosted checkout (test card) →
   webhook → ticket valid → refund. Only after the sandbox pass,
   swap in the live key and register the production webhook URL.
   Until then the system runs the honest stub: no money is collected
   and tickets state they are not valid for travel.
4. **Email provider** (roadmap §6.3): Resend / SendGrid / Postmark /
   SES. Until chosen, notification emails are recorded
   `NOT_CONFIGURED`; in-app notifications work today.
5. **Pay-gating policy** (roadmap §6.5): must a booking be PAID
   before it is CONFIRMED and its tickets valid (current behaviour:
   booking confirms immediately, tickets become valid only on
   verified payment), or is pay-later/agency credit offered? The
   current behaviour is the documented default; changing it is a
   policy decision, not a code gap.
6. **Token storage** (roadmap §6.4): passenger JWTs currently live in
   browser storage (localStorage). The spec's http-only-cookie
   alternative needs CSRF handling. Decide before public exposure;
   the admin key is already session-only and never baked into builds.
7. **Production secrets**: generate real `JWT_SECRET` /
   `ADMIN_API_KEY` in the host dashboard (the server refuses the
   documented dev defaults in production), set `CORS_ORIGIN` to the
   frontend origin, and store the admin key in a password manager —
   it is the break-glass credential for `/admin` until staff-account
   sign-in fully replaces it.
8. **Domain + HTTPS**: point the chosen domain at the services and
   confirm HTTPS is enforced by the host (the API sets HSTS via
   helmet when behind HTTPS).
