# Skyline Air — Performance Notes (Phase 9)

Measured locally in the Phase 9 worktree: backend (production build,
`node dist/src/server.js`) against PostgreSQL 16 on the same VM,
seed data (304 flights, 11 airports) plus, for the scale runs, a
bulk load of 5,000 synthetic bookings + 5,000 payments spread over
90 days (5,030 bookings / 5,030 payments total). Tool:
`backend/scripts/perf-check.cjs` (kept in the repo; re-runnable).
Numbers are from this shared VM (1.5 vCPU) — treat them as
order-of-magnitude evidence, not production guarantees.

## Seed scale (~30 bookings)

| Measurement | Result |
|---|---|
| GET /health | mean 3.7 ms, p95 10.5 |
| GET /api/airports | mean 5.2 ms, p95 14.1 |
| GET /api/flights/search | mean 6.3 ms, p95 7.3 |
| GET /api/admin/stats | mean 27 ms, p95 45.9 |
| Reports (revenue / bookings / transactions) | mean 4.5–8.1 ms |
| POST /api/bookings (sequential) | mean 57 ms, p95 88 |
| Search ×20 parallel | 20/20 ok, 98 ms wall |
| Bookings ×10 parallel, same flight | 10/10 ok, 568 ms wall — the seat transaction serialises on the flight row, so per-request latency grows under same-flight contention; correctness (no oversell) is the design intent |

## Scale run (5,030 bookings / 5,030 payments) — before optimisation

The report builders loaded full history and filtered the period in
memory. All-time reports: revenue mean 163 ms, bookings 224 ms,
transactions 368 ms (p95 522), finance summary 214 ms, admin stats
61 ms.

## Optimisation applied

1. **Period push-down** (`src/reports.ts`): the period window is now
   expressed as a Prisma date filter (`periodDateFilter`, identical
   semantics to the in-memory `inPeriod`) in the revenue, bookings,
   flights, routes and transactions builders, following the idiom
   the passengers report already used. The Phase 8 report suite
   (16 tests) passes unchanged.
2. **Indexes** (migration `20261204094943_phase9_report_indexes`):
   `Payment(status, paidAt)` and `Booking(createdAt)` support the
   pushed-down windows.

## Scale run — after optimisation

| Measurement | All-time | 30-day window |
|---|---|---|
| Reports revenue | mean 99 ms | mean 48 ms |
| Reports bookings | mean 152 ms | mean 50 ms |
| Reports transactions | mean 213 ms | mean 58 ms |
| Finance summary | mean 126 ms | — |
| Admin stats | mean 46 ms | — |

Full perf-check at scale: reads 3–5 ms mean; search mean 5.4 ms;
sequential booking POST mean 41 ms; 20 parallel searches 41 ms wall;
10 parallel same-flight bookings 324 ms wall, all correct.

## Assessment

No endpoint is a bottleneck at this scale for the single-instance
deployment in `docs/deployment.md`. The admin UI always sends a
bounded period, which is the fast path above. Known scaling notes,
honestly stated:

- All-time (unbounded) reports still aggregate in memory after the
  fetch; at ~100k+ payments they will take seconds. The next step
  when volume justifies it is SQL-side aggregation (groupBy /
  aggregate) per report — the response shapes are pinned by the
  Phase 8 tests, so this is a safe refactor to schedule, not a
  redesign.
- Booking creation latency under heavy same-flight contention is
  bounded by the seat transaction's row lock — correct-by-design
  (prevents oversell); different flights do not contend.
