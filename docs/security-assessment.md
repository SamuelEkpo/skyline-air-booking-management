# Skyline Air — Security Assessment (Phase 9)

Spec §7 / §10 assessment of the complete system, performed in the
Phase 9 worktree against PostgreSQL. Method: the existing
authorization-matrix and security test suites, targeted code review,
a repository secrets scan, and a dependency audit against the OSV
database. Findings are stated with their evidence; residual items
are listed honestly at the end rather than smoothed over.

## 1. Authentication & authorization

- Passwords: bcrypt (cost 10) hashes only; plaintext is never stored
  or logged (an employee password-reset test asserts the new password
  works, the old one does not, and neither appears in the audit log).
- Sessions: JWT (HS256, 7-day TTL) signed with `JWT_SECRET`;
  invalid/expired tokens are rejected with 401 even on
  optional-auth routes.
- RBAC: 15 spec roles with a code-defined permission map
  (`backend/src/rbac.ts`), enforced in backend middleware on every
  admin route — never by UI hiding alone. The authorization matrix
  is test-covered per phase (rbac, employees, phase3ops, phase5,
  phase6 finance, phase7 support/CRM, phase8 reports/exports suites):
  no credential → 401, wrong-permission role → 403, permitted role →
  200. Super Administrator accounts can only be created/modified by
  a Super Administrator or the break-glass admin key.
- Admin key: constant-time comparison (`timingSafeEqual`), accepted
  only via the `x-admin-key` header, and every use is attributable
  in the audit log as actor `admin-key`.
- Audit logging: staff mutations, permission-gated reads of
  passenger data, payment mismatches, boarding validations and
  support actions write `AuditLog` rows (actor, role, action,
  entity, metadata).

## 2. Phase 9 hardening added by this assessment

1. **Production secret guard** — the documented development defaults
   for `JWT_SECRET` / `ADMIN_API_KEY` are public (they are printed
   in the docs), so a production deploy that forgot to set real
   values would have been forgeable. `assertProductionSecrets()`
   (src/auth.ts, called from src/server.ts) now **refuses to start**
   when `NODE_ENV=production` and either secret is unset, still the
   dev default, or (JWT) shorter than 32 characters. Covered by
   `backend/tests/phase9.test.ts` (5 tests). The e2e stack boots in
   production mode with real test secrets on every run, proving the
   guard passes for a correctly configured deployment.
2. **CORS allowlist** — CORS was permissive (`*`) in all
   environments. When `CORS_ORIGIN` is set, only the listed origins
   receive `Access-Control-Allow-Origin` (src/app.ts); production
   must set it (checklist). Unset keeps the previous behaviour the
   demo/tests rely on. Covered by `tests/phase9.test.ts`.
3. **Type-safety fix** — `tests/phase8.test.ts`'s binary download
   parser needed a cast against the installed @types/superagent;
   backend `tsc` is clean again (no behaviour change).

## 3. Input validation, injection, headers, rate limiting

- SQL injection: Prisma parameterised queries throughout; a scan
  for `$queryRaw` / `$executeRaw` in `backend/src` and
  `backend/prisma` finds **zero** uses.
- Validation: per-route checks on every write (email format,
  password length, IATA codes, enum membership, fare/passenger
  rules), with PostgreSQL enums as a second line of defence
  (an invalid role value is rejected by the database — tested).
- Money: `Decimal(10,2)` end-to-end; a test proves three
  ₦33,333.33 payments total exactly ₦99,999.99.
- Headers: helmet on all responses (verified: `nosniff`,
  frame-options present, `x-powered-by` absent).
- Rate limiting: login 20/15 min/IP and booking creation 30/15
  min/IP by default (env-tunable), returning the standard 429
  envelope — both verified by `tests/security.test.ts`.
- Payments: no raw card data ever touches the server (gateway-hosted
  checkout); webhook signatures are HMAC-SHA512, constant-time
  compared, verified **before** any state change; amount/currency
  mismatches apply nothing and are audit-logged; verify/webhook
  replays are idempotent no-ops (all tested in phase6 suite).
- Boarding: QR payloads are signed; forged payloads are rejected,
  void tickets are refused, and a pass validates exactly once
  (tested phase5 + Phase 9 journeys).

## 4. Secrets review

- Repository scan of all tracked files: the only `.env*` files are
  `.env.example` templates; `.env` is git-ignored; no live-key
  patterns (`sk_live`, cloud keys) anywhere. The development
  defaults for `JWT_SECRET` / `ADMIN_API_KEY` remain in code as
  fallbacks — now neutralised for production by the guard in §2.1 —
  and are flagged in `.env.example`, `.env.production.example` and
  the production checklist.
- Test fixtures use clearly fake credentials and a local stub
  gateway; no test touches a live gateway or a real key.

## 5. Dependency audit

`npm audit` is blocked in this environment (the managed registry
returns 403 policy_denied for the audit endpoint), so dependencies
were audited against the **OSV** database (api.osv.dev) from the
lockfiles — 293 backend + 60 frontend packages.

Initial result: 21 known vulnerabilities, **all in build/test
tooling — none in any runtime dependency** (express, jsonwebtoken,
bcryptjs, @prisma/client, pdfkit, qrcode, helmet were all clean):

| Finding | Where | Action |
|---|---|---|
| Vitest UI server arbitrary file read/execute (critical, GHSA-5xrq-8626-4rwp) + 8 Vite advisories + esbuild dev-server advisory | backend dev (vitest 2.1.9 chain) | **Fixed**: vitest upgraded 2.1.9 → 3.2.7; full suite re-verified green |
| PostCSS XSS via unescaped `</style>` + 3 more (GHSA-qx2v-qp2m-jg93 et al.) | frontend (postcss 8.4.31 via next) | **Fixed**: npm `overrides` pins postcss ^8.5.10 (installed 8.5.34); frontend re-audit clean; build re-verified |
| @vitest/mocker path traversal (2), tinypool prototype pollution (2) | backend dev (vitest 3.2.7 chain) | Residual — fixed upstream only in vitest 4.x; a vitest 4 install was attempted and failed in this environment's npm (arborist error, tree rolled back). Dev-only: the mocker flaw needs the Vitest **UI server**, which this project never runs; tinypool options come from our own test config, not untrusted input. Re-attempt the vitest 4 upgrade in CI. |
| effect ReDoS, deepmerge-ts stack exhaustion | backend dev, via `@prisma/config` (Prisma CLI) | Residual — pinned by Prisma 6.x upstream; CLI/build-time only, not in the server runtime path. Re-check on the next Prisma upgrade. |

Post-fix audit: frontend **0** findings; backend **7** findings,
all dev-tooling residuals above.

## 6. Residual items & open decisions (not code defects)

1. **Token storage** (roadmap §6.4): passenger JWTs in browser
   storage vs http-only cookies (+CSRF). Samuel's decision before
   public exposure; XSS discipline is the compensating control today
   (React escaping, no `dangerouslySetInnerHTML` in the frontend —
   verified by scan in this assessment).
2. **Shared admin key**: still present as the documented break-glass
   path (roadmap §4.3 step 4 retires it once staff accounts are in
   real use). It is per-environment, never in the repo, and its use
   is audit-logged.
3. **Rate limiting is per-process memory**: correct for the
   single-instance deployment in the guide; a multi-instance
   deployment needs a shared store (e.g. Redis) — noted in the
   deployment guide's scaling path.
4. **CSRF**: not applicable to the current header-bearer token
   model (no ambient cookie authority); must be added if decision
   (1) moves tokens into cookies.
5. **Email provider** undecided (roadmap §6.3): until configured,
   notification emails are recorded NOT_CONFIGURED — an honesty
   feature, not a vulnerability.
