import { defineConfig } from "vitest/config";

// All test files share the single seeded test database prepared by the
// `pretest` script, and each file's beforeEach resets bookings/users —
// running files in parallel makes them wipe and decrement each other's
// data mid-test. Run files sequentially against the prepared test.db
// (previously the app under test silently fell back to the .env dev.db).
export default defineConfig({
  test: {
    fileParallelism: false,
    env: {
      DATABASE_URL: "file:./test.db",
    },
  },
});
