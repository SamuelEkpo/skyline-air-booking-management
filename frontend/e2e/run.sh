#!/usr/bin/env bash
# Phase 9 e2e runner: boots the full stack against a disposable
# database and runs the Playwright journeys in e2e/journeys.spec.ts.
#
#   stub Paystack gateway  http://127.0.0.1:4500  (e2e/stub-paystack.cjs)
#   backend (production mode, test secrets)  http://127.0.0.1:4100
#   frontend (production build)              http://127.0.0.1:3100
#
# Requirements: a reachable PostgreSQL (the e2e database is created if
# psql is available), backend/frontend dependencies installed, and a
# Chromium for Playwright (see playwright.config.ts).
set -euo pipefail
cd "$(dirname "$0")/.."
BACKEND_DIR="../backend"

export E2E_API_URL="${E2E_API_URL:-http://127.0.0.1:4100}"
export E2E_BASE_URL="${E2E_BASE_URL:-http://127.0.0.1:3100}"
export E2E_DATABASE_URL="${E2E_DATABASE_URL:-postgresql://postgres@127.0.0.1:5433/skyline_e2e}"
export E2E_ADMIN_URL="${E2E_ADMIN_URL:-postgresql://postgres@127.0.0.1:5433/postgres}"
export E2E_ADMIN_KEY="${E2E_ADMIN_KEY:-e2e-admin-key-for-local-testing-only-42}"
E2E_JWT_SECRET="e2e-jwt-secret-for-local-testing-only-0123456789abcdef"

# 1. Disposable e2e database: create (if psql is at hand), migrate, seed.
DBNAME="${E2E_DATABASE_URL##*/}"
DBNAME="${DBNAME%%\?*}"
if command -v psql >/dev/null 2>&1; then
  psql "$E2E_ADMIN_URL" -tc "SELECT 1 FROM pg_database WHERE datname = '$DBNAME'" \
    | grep -q 1 || psql "$E2E_ADMIN_URL" -c "CREATE DATABASE \"$DBNAME\""
fi
(
  cd "$BACKEND_DIR"
  DATABASE_URL="$E2E_DATABASE_URL" npx prisma migrate reset --force --skip-generate --skip-seed
  DATABASE_URL="$E2E_DATABASE_URL" npx tsx prisma/seed.ts
)

PIDS=()
cleanup() { kill "${PIDS[@]}" 2>/dev/null || true; }
trap cleanup EXIT

# 2. Stub Paystack gateway.
node e2e/stub-paystack.cjs &
PIDS+=($!)

# 3. Backend in production mode with real (test-only) secrets — this
#    also exercises the Phase 9 production secret guard and the
#    CORS_ORIGIN allowlist on every run.
(
  cd "$BACKEND_DIR"
  exec env NODE_ENV=production PORT=4100 \
  DATABASE_URL="$E2E_DATABASE_URL" \
  JWT_SECRET="$E2E_JWT_SECRET" \
  ADMIN_API_KEY="$E2E_ADMIN_KEY" \
  CORS_ORIGIN="$E2E_BASE_URL" \
  PAYSTACK_SECRET_KEY=sk_test_e2e_stub \
  PAYSTACK_API_BASE_URL=http://127.0.0.1:4500 \
  AUTH_LOGIN_RATE_LIMIT_MAX=300 BOOKING_RATE_LIMIT_MAX=300 \
  ./node_modules/.bin/tsx src/server.ts
) &
PIDS+=($!)
for _ in $(seq 1 60); do curl -sf "$E2E_API_URL/health" >/dev/null 2>&1 && break; sleep 1; done
curl -sf "$E2E_API_URL/health" >/dev/null

# 4. Frontend production build + start.
NEXT_PUBLIC_API_URL="$E2E_API_URL" npm run build >/dev/null
./node_modules/.bin/next start -p 3100 &
PIDS+=($!)
for _ in $(seq 1 60); do curl -sf "$E2E_BASE_URL" >/dev/null 2>&1 && break; sleep 1; done
curl -sf "$E2E_BASE_URL" >/dev/null

# 5. HTTP-level journey (the same calls the UI makes, in order) —
#    runs in every environment, including ones whose browser cannot
#    reach a local stack.
node e2e/api-journey.cjs

# 6. Browser journeys (Playwright + Chromium).
npx playwright test
