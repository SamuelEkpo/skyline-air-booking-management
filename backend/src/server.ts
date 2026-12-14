import { app } from "./app";
import { assertProductionSecrets } from "./auth";
import { ensureInitialAdmin } from "./initial-admin";

// Phase 9: refuse to boot a production process on the documented
// development secrets (see src/auth.ts). No-op outside production.
assertProductionSecrets();

const port = Number(process.env.PORT ?? 4000);

// Initial administrator bootstrap (src/initial-admin.ts): when
// INITIAL_ADMIN_EMAIL / INITIAL_ADMIN_PASSWORD are set, create-or-
// promote that account to SUPER_ADMINISTRATOR before accepting traffic
// so the first /admin sign-in works immediately after deploy. A
// bootstrap failure is logged, never fatal — the site still starts.
void (async () => {
  try {
    await ensureInitialAdmin();
  } catch (err) {
    console.error(
      "Initial admin bootstrap failed:",
      err instanceof Error ? err.message : err,
    );
  }
  app.listen(port, () => {
    console.log(`Skyline Air backend listening on http://localhost:${port}`);
  });
})();
