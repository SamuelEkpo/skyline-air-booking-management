import { defineConfig } from "vitest/config";

// All test files share the single seeded test database prepared by the
// `pretest` script, and each file's beforeEach resets bookings/users —
// running files in parallel makes them wipe and decrement each other's
// data mid-test. Run files sequentially against the prepared test
// database (previously the app under test silently fell back to the
// .env dev database).
//
// Phase 6: the test database is PostgreSQL. Its URL comes from
// TEST_DATABASE_URL (falling back to DATABASE_URL, then to a local
// default) — it must name a DISPOSABLE database: pretest resets it.
const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://postgres@localhost:5432/skyline_test";

export default defineConfig({
  test: {
    fileParallelism: false,
    env: {
      DATABASE_URL: testDatabaseUrl,
    },
  },
});
