import { app } from "./app";
import { assertProductionSecrets } from "./auth";

// Phase 9: refuse to boot a production process on the documented
// development secrets (see src/auth.ts). No-op outside production.
assertProductionSecrets();

const port = Number(process.env.PORT ?? 4000);

app.listen(port, () => {
  console.log(`Skyline Air backend listening on http://localhost:${port}`);
});
