# Skyline Air — API Specification

**The API contract now lives in code.** As of the Phase 2 completion
(2026-12-04), the authoritative specification is the OpenAPI 3.0 document
built in `backend/src/openapi.ts` and served by the running backend:

- `GET /openapi.json` — the machine-readable OpenAPI document (import it
  into Swagger UI, Redoc, Postman, or any OpenAPI tooling).
- `GET /api/docs` — a small landing page linking the JSON document and
  listing every operation.

This replaces the previous hand-written endpoint-by-endpoint spec, which
had already drifted from the code once (see `SPEC_ROADMAP.md` §1). When
a route is added or changed in `backend/src/app.ts`, update the route
table in `backend/src/openapi.ts` in the same commit —
`backend/tests/openapi.test.ts` pins the full route inventory so a route
cannot silently go undocumented.

## Conventions (unchanged)

- Base path: `/api` for business endpoints; `GET /health`,
  `GET /openapi.json` and `GET /api/docs` sit outside it.
- Format: JSON requests and responses, UTF-8.
- IDs in URLs are internal UUIDs, except bookings, which are addressed
  by their public booking reference (`SKY-XXXXXX`), and employees, whose
  records are addressed by Employee record id (the public staff
  identifier is `EMP-XXXXXX`).
- Times are ISO 8601 UTC strings. Money is returned as a string decimal
  plus a `currency` code, never as a float.
- Errors use one shape everywhere:
  `{ "error": { "code": "...", "message": "..." } }`.

## Auth and admin authorization

- Passenger accounts use JWT bearer tokens (`Authorization: Bearer
  <token>`, issued by `POST /api/auth/register` / `POST /api/auth/login`).
- Staff accounts sign in through the same `POST /api/auth/login`; the
  JWT carries the account's role and the 15-role RBAC map in
  `backend/src/rbac.ts` enforces it. There is no separate staff login.
- Every `/api/admin/*` route accepts EITHER the shared admin API key
  (`x-admin-key` header, `ADMIN_API_KEY` env) OR a staff JWT whose role
  holds the route's permission. No credentials →
  `401 ADMIN_KEY_REQUIRED`; a signed-in role without the permission →
  `403 PERMISSION_DENIED`. Route permissions: stats/flights/bookings →
  `admin:dashboard`; passengers → `passengers:read`; audit-logs →
  `admin:audit`; employees read → `employees:read`; employees
  create/update → `employees:write`.
- Staff-account policy: only a Super Administrator (or the break-glass
  admin key) may create a Super Administrator account or modify an
  existing one (`403 SUPER_ADMIN_GRANT_DENIED` otherwise).
- Rate limiting: `POST /api/auth/login` 20 / 15 min / IP (env
  `AUTH_LOGIN_RATE_LIMIT_MAX`); `POST /api/bookings` 30 / 15 min / IP
  (env `BOOKING_RATE_LIMIT_MAX`). Secure headers via helmet.

## Payments honesty note

Payments remain a **stub**: every booking creates a payment record with
`collected: false`; no provider is integrated and no money moves. The
OpenAPI document states this on the booking endpoints, and nothing in
the API presents stub data as collected revenue.
