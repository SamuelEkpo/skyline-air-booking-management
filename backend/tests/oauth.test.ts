import "./oauth-env"; // must stay first: raises the auth rate limit before src/app loads
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from "vitest";
import request from "supertest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { app } from "../src/app";
import { prisma } from "../src/prisma";

// Social login — OAuth 2.0 authorization-code flow for Google,
// Facebook and Microsoft (Samuel's selection, 2026-12-05; no GitHub).
// Exercised against a LOCAL stub provider server: the token/profile
// endpoint overrides (OAUTH_<PROVIDER>_TOKEN_URL / _PROFILE_URL)
// point at it, so no live provider calls and no real credentials are
// involved. The stub keys profiles by the authorization `code`, the
// same trick the Flutterwave suite uses with its stub gateway.

const FRONTEND = "https://frontend.skyline.test";
const EXISTING = { firstName: "Tara", lastName: "Account", email: "tara@example.com", password: "password123" };
const STAFF_EMAIL = "ops.manager@skyline.test";

const OAUTH_ENV_KEYS = [
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
  "FACEBOOK_CLIENT_ID", "FACEBOOK_CLIENT_SECRET",
  "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET",
  "OAUTH_GOOGLE_TOKEN_URL", "OAUTH_GOOGLE_PROFILE_URL",
  "OAUTH_FACEBOOK_TOKEN_URL", "OAUTH_FACEBOOK_PROFILE_URL",
  "OAUTH_MICROSOFT_TOKEN_URL", "OAUTH_MICROSOFT_PROFILE_URL",
  "FRONTEND_URL", "PUBLIC_API_URL",
] as const;
const SAVED_ENV = { ...process.env };

function clearOAuthEnv() {
  for (const k of OAUTH_ENV_KEYS) delete process.env[k];
}

function configureProvider(id: "google" | "facebook" | "microsoft", stubBase: string) {
  const upper = id.toUpperCase();
  process.env[`${upper}_CLIENT_ID`] = `${id}-test-client-id`;
  process.env[`${upper}_CLIENT_SECRET`] = `${id}-test-client-secret`;
  process.env[`OAUTH_${upper}_TOKEN_URL`] = `${stubBase}/${id}/token`;
  process.env[`OAUTH_${upper}_PROFILE_URL`] = `${stubBase}/${id}/profile`;
}

// --- stub provider ----------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PROFILES: Record<string, any> = {
  "google:new": { email: "gina@example.com", given_name: "Gina", family_name: "Google", name: "Gina Google", email_verified: true },
  "google:existing": { email: EXISTING.email, given_name: "Tara", family_name: "Account", name: "Tara Account", email_verified: true },
  "google:unverified": { email: "una@example.com", given_name: "Una", family_name: "Verified", name: "Una Verified", email_verified: false },
  "google:staff": { email: STAFF_EMAIL, given_name: "Olivia", family_name: "Ops", name: "Olivia Ops", email_verified: true },
  "facebook:new": { id: "fb-1", first_name: "Fred", last_name: "Book", email: "fred@example.com" },
  "microsoft:new": { givenName: "Mia", surname: "Soft", displayName: "Mia Soft", mail: "mia@example.com", userPrincipalName: "mia@example.com" },
};

let stub: http.Server;
let stubBase: string;

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://stub.local");
    const [, provider, action] = url.pathname.split("/");
    res.setHeader("Content-Type", "application/json");
    if (action === "token" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const code = new URLSearchParams(body).get("code") ?? "";
        if (code === "bad-code") {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        res.end(JSON.stringify({ access_token: `tok:${provider}:${code}`, token_type: "Bearer" }));
      });
      return;
    }
    if (action === "profile" && req.method === "GET") {
      const auth = req.headers.authorization ?? "";
      const key = auth.replace(/^Bearer tok:/, "");
      const profile = PROFILES[key];
      if (!profile) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "invalid_token" }));
        return;
      }
      res.end(JSON.stringify(profile));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  stubBase = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

beforeEach(async () => {
  clearOAuthEnv();
  process.env.FRONTEND_URL = FRONTEND;
  // Full shared-DB cleanup (same order as the other suites): the seed
  // creates bookings and an employee that FK-reference users, so
  // deleting users alone only works if another suite ran first.
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  for (const k of OAUTH_ENV_KEYS) {
    if (SAVED_ENV[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED_ENV[k];
  }
});

// Run the /start leg and hand back the state the provider would return.
async function startFlow(provider: string): Promise<{ location: string; state: string }> {
  const res = await request(app).get(`/api/auth/oauth/${provider}/start`);
  expect(res.status).toBe(302);
  const location = res.headers.location as string;
  const state = new URL(location).searchParams.get("state");
  expect(state).toBeTruthy();
  return { location, state: state as string };
}

async function callback(provider: string, query: Record<string, string>) {
  return request(app).get(`/api/auth/oauth/${provider}/callback`).query(query);
}

function fragmentParams(location: string): URLSearchParams {
  return new URLSearchParams(location.split("#")[1] ?? "");
}

describe("GET /api/auth/providers", () => {
  it("lists only the providers whose credentials are configured", async () => {
    configureProvider("google", stubBase);
    configureProvider("facebook", stubBase);
    const res = await request(app).get("/api/auth/providers");
    expect(res.status).toBe(200);
    expect(res.body.providers).toEqual([
      { id: "google", label: "Google" },
      { id: "facebook", label: "Facebook" },
    ]);
  });

  it("is an honest empty list when nothing is configured", async () => {
    const res = await request(app).get("/api/auth/providers");
    expect(res.status).toBe(200);
    expect(res.body.providers).toEqual([]);
  });
});

describe("GET /api/auth/oauth/:provider/start", () => {
  it("redirects to Google with client, redirect URI, state and PKCE challenge", async () => {
    configureProvider("google", stubBase);
    const { location } = await startFlow("google");
    const url = new URL(location);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("google-test-client-id");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/auth\/oauth\/google\/callback$/);
    expect(url.searchParams.get("scope")).toContain("email");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
  });

  it("404s for a configured-elsewhere but unconfigured provider", async () => {
    configureProvider("google", stubBase);
    const res = await request(app).get("/api/auth/oauth/microsoft/start");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("OAUTH_NOT_CONFIGURED");
  });

  it("404s for an unknown provider (and never offers GitHub)", async () => {
    configureProvider("google", stubBase);
    for (const bogus of ["github", "twitter", "apple"]) {
      const res = await request(app).get(`/api/auth/oauth/${bogus}/start`);
      expect(res.status).toBe(404);
    }
  });
});

describe("GET /api/auth/oauth/:provider/callback", () => {
  it("creates a passenger account and redirects with a working session token", async () => {
    configureProvider("google", stubBase);
    const { state } = await startFlow("google");
    const res = await callback("google", { code: "new", state });
    expect(res.status).toBe(302);
    expect(res.headers.location.startsWith(`${FRONTEND}/account#token=`)).toBe(true);

    const token = fragmentParams(res.headers.location).get("token");
    expect(token).toBeTruthy();
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("gina@example.com");
    expect(me.body.user.firstName).toBe("Gina");
    expect(me.body.user.role).toBe("PASSENGER");

    // Social accounts have no password: password login must fail.
    const user = await prisma.user.findUnique({ where: { email: "gina@example.com" } });
    expect(user?.passwordHash).toBeNull();
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: "gina@example.com", password: "whatever123" });
    expect(login.status).toBe(401);
  });

  it("signs into the existing password account with the same email (no duplicate)", async () => {
    configureProvider("google", stubBase);
    const reg = await request(app).post("/api/auth/register").send(EXISTING);
    expect(reg.status).toBe(201);

    const { state } = await startFlow("google");
    const res = await callback("google", { code: "existing", state });
    expect(res.status).toBe(302);
    const token = fragmentParams(res.headers.location).get("token");
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(reg.body.user.id);

    // The password still works — the account was linked, not replaced.
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: EXISTING.email, password: EXISTING.password });
    expect(login.status).toBe(200);
    expect(await prisma.user.count({ where: { email: EXISTING.email } })).toBe(1);
  });

  it("rejects a tampered state and creates nothing", async () => {
    configureProvider("google", stubBase);
    const res = await callback("google", { code: "new", state: "not-a-real-state" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${FRONTEND}/account#auth_error=oauth_failed`);
    expect(await prisma.user.count()).toBe(0);
  });

  it("rejects a state minted for a different provider", async () => {
    configureProvider("google", stubBase);
    configureProvider("facebook", stubBase);
    const { state } = await startFlow("google");
    const res = await callback("facebook", { code: "new", state });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${FRONTEND}/account#auth_error=oauth_failed`);
    expect(await prisma.user.count()).toBe(0);
  });

  it("maps a provider-side denial to the generic frontend error", async () => {
    configureProvider("google", stubBase);
    const res = await callback("google", { error: "access_denied" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${FRONTEND}/account#auth_error=oauth_failed`);
  });

  it("maps a failed code exchange to the generic frontend error", async () => {
    configureProvider("google", stubBase);
    const { state } = await startFlow("google");
    const res = await callback("google", { code: "bad-code", state });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${FRONTEND}/account#auth_error=oauth_failed`);
    expect(await prisma.user.count()).toBe(0);
  });

  it("refuses an unverified Google email and creates nothing", async () => {
    configureProvider("google", stubBase);
    const { state } = await startFlow("google");
    const res = await callback("google", { code: "unverified", state });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${FRONTEND}/account#auth_error=oauth_failed`);
    expect(await prisma.user.count()).toBe(0);
  });

  it("refuses social sign-in for a staff account with the same email", async () => {
    configureProvider("google", stubBase);
    await prisma.user.create({
      data: {
        firstName: "Olivia",
        lastName: "Ops",
        email: STAFF_EMAIL,
        passwordHash: "not-a-real-hash",
        role: "OPERATIONS_MANAGER",
      },
    });
    const { state } = await startFlow("google");
    const res = await callback("google", { code: "staff", state });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${FRONTEND}/account#auth_error=oauth_failed`);
    expect(fragmentParams(res.headers.location).get("token")).toBeNull();
  });

  it("completes the Facebook flow (no verification flag is reported)", async () => {
    configureProvider("facebook", stubBase);
    const { location, state } = await startFlow("facebook");
    expect(location.startsWith("https://www.facebook.com/")).toBe(true);
    const res = await callback("facebook", { code: "new", state });
    expect(res.status).toBe(302);
    const token = fragmentParams(res.headers.location).get("token");
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("fred@example.com");
    expect(me.body.user.firstName).toBe("Fred");
  });

  it("completes the Microsoft flow when configured", async () => {
    configureProvider("microsoft", stubBase);
    const { location, state } = await startFlow("microsoft");
    expect(location.startsWith("https://login.microsoftonline.com/")).toBe(true);
    const res = await callback("microsoft", { code: "new", state });
    expect(res.status).toBe(302);
    const token = fragmentParams(res.headers.location).get("token");
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("mia@example.com");
  });

  it("404s on the callback of an unconfigured provider", async () => {
    const res = await callback("microsoft", { code: "new", state: "whatever" });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("OAUTH_NOT_CONFIGURED");
  });
});
