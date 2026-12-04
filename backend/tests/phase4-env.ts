// Imported FIRST by tests/phase4.test.ts (ES module evaluation order):
// Phase 4's suite makes many booking-creation calls, so it raises the
// booking rate limit before src/app.ts reads it at import time
// (intEnv in src/app.ts). No other suite is affected — vitest gives
// each test file a fresh module registry.
process.env.BOOKING_RATE_LIMIT_MAX = "500";
