import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { assertProductionSecrets } from "../src/auth";

// Phase 9 — production hardening (spec §7, roadmap §5 Phase 9 item 2):
//  1. The server refuses to boot in production on the documented
//     development JWT_SECRET / ADMIN_API_KEY fallbacks.
//  2. CORS_ORIGIN, when set, restricts cross-origin access to the
//     allowlist (unset keeps the permissive demo default).

const ENV_KEYS = ["NODE_ENV", "JWT_SECRET", "ADMIN_API_KEY", "CORS_ORIGIN"] as const;
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.resetModules();
});

describe("production secret guard", () => {
  it("is a no-op outside production, even with no secrets set", () => {
    process.env.NODE_ENV = "test";
    delete process.env.JWT_SECRET;
    delete process.env.ADMIN_API_KEY;
    expect(() => assertProductionSecrets()).not.toThrow();
  });

  it("throws in production when the secrets are unset (dev fallbacks)", () => {
    process.env.NODE_ENV = "production";
    delete process.env.JWT_SECRET;
    delete process.env.ADMIN_API_KEY;
    expect(() => assertProductionSecrets()).toThrow(/Refusing to start in production/);
  });

  it("throws in production when a secret is still the documented dev default", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "skyline-dev-jwt-secret-change-me";
    process.env.ADMIN_API_KEY = "a-real-random-admin-key-for-production";
    expect(() => assertProductionSecrets()).toThrow(/JWT_SECRET/);
  });

  it("throws in production for a too-short JWT_SECRET", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "short";
    process.env.ADMIN_API_KEY = "a-real-random-admin-key-for-production";
    expect(() => assertProductionSecrets()).toThrow(/shorter than 32/);
  });

  it("passes in production with real, long secrets", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "x".repeat(48);
    process.env.ADMIN_API_KEY = "y".repeat(32);
    expect(() => assertProductionSecrets()).not.toThrow();
  });
});

describe("CORS_ORIGIN allowlist", () => {
  it("reflects only allowlisted origins when CORS_ORIGIN is set", async () => {
    process.env.CORS_ORIGIN = "https://app.skyline.example";
    vi.resetModules();
    const { app } = await import("../src/app");

    const allowed = await request(app)
      .get("/api/airports")
      .set("Origin", "https://app.skyline.example");
    expect(allowed.status).toBe(200);
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://app.skyline.example");

    const denied = await request(app)
      .get("/api/airports")
      .set("Origin", "https://evil.example");
    expect(denied.status).toBe(200); // same-origin-style request still served
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
