import { defineConfig } from "@playwright/test";
import { existsSync } from "fs";

// Phase 9 e2e (spec §10, roadmap §5 Phase 9 item 1). Run via
// `npm run test:e2e`, which boots the whole stack first (stub Paystack
// gateway, backend, frontend — see e2e/run.sh).
//
// Chromium: in the development VM, browser downloads are blocked by
// policy, so the sandbox image's Chromium is used when present
// (PLAYWRIGHT_CHROMIUM_PATH overrides). Anywhere else, Playwright's
// own downloaded Chromium is used (`npx playwright install chromium`).
const sandboxChromium = "/opt/hatch/bin/hatch-chromium-sandbox";
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_PATH ?? (existsSync(sandboxChromium) ? sandboxChromium : undefined);

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    launchOptions: {
      executablePath,
      args: ["--no-sandbox"],
    },
  },
});
