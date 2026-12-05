import "./phase4-env";
import { describe, it, expect, afterEach, afterAll } from "vitest";
import http from "http";
import type { AddressInfo } from "net";
import { prisma } from "../src/prisma";
import {
  ResendEmailProvider,
  activeEmailProvider,
  notify,
  setEmailProviderForTests,
} from "../src/notifications";

// Resend email contract (Samuel's provider choice, 2026-12-05).
//
// The wire shape under test is Resend's send API, verified against
// Resend's public API reference:
//   POST https://api.resend.com/emails
//   Authorization: Bearer <key>
//   JSON body {from, to, subject, text}   (html also accepted; the
//   engine's templates are plain text, and `to` may be one address)
//   200 → {id}   ·   errors → non-2xx with {message}
//
// No test calls the live Resend API: provider-level tests inject a
// fake fetch, and the engine-level test points EMAIL_API_URL at a
// local stub server (the documented override). The honesty rules are
// the same as Phase 7's: SENT only on a provider 2xx, NOT_CONFIGURED
// when the env is unset, FAILED with the provider's reason otherwise.

const MARKER = "resend-contract@example.com";

function fakeFetch(capture: { url?: string; init?: any }, respond: { status?: number; body?: any } = {}) {
  return async (url: any, init: any) => {
    capture.url = String(url);
    capture.init = init;
    return {
      ok: (respond.status ?? 200) >= 200 && (respond.status ?? 200) < 300,
      status: respond.status ?? 200,
      json: async () => respond.body ?? { id: "resend-msg-1" },
    } as Response;
  };
}

afterEach(async () => {
  setEmailProviderForTests(null);
  delete process.env.EMAIL_PROVIDER;
  delete process.env.EMAIL_API_URL;
  delete process.env.EMAIL_API_KEY;
  delete process.env.EMAIL_FROM;
  await prisma.notification.deleteMany({ where: { recipientEmail: MARKER } });
});

afterAll(async () => {
  await prisma.notification.deleteMany({ where: { recipientEmail: MARKER } });
});

describe("Resend provider — wire contract", () => {
  it("POSTs the Resend-shaped payload to the default endpoint with a Bearer key", async () => {
    const capture: { url?: string; init?: any } = {};
    const provider = new ResendEmailProvider({
      apiKey: "re_test_key",
      from: "onboarding@resend.dev",
      fetchFn: fakeFetch(capture) as any,
    });
    expect(provider.name).toBe("RESEND");
    expect(provider.isConfigured()).toBe(true);
    const result = await provider.send({ to: MARKER, subject: "Hello", text: "Body text" });
    expect(capture.url).toBe("https://api.resend.com/emails");
    expect(capture.init.method).toBe("POST");
    expect(capture.init.headers.Authorization).toBe("Bearer re_test_key");
    expect(capture.init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(capture.init.body)).toEqual({
      from: "onboarding@resend.dev",
      to: MARKER,
      subject: "Hello",
      text: "Body text",
    });
    // Resend's 200 {id} becomes the delivery reference.
    expect(result.providerReference).toBe("resend-msg-1");
  });

  it("EMAIL_API_URL overrides the default endpoint (the test/stub route)", async () => {
    const capture: { url?: string; init?: any } = {};
    process.env.EMAIL_API_URL = "http://127.0.0.1:9/stub-send";
    const provider = new ResendEmailProvider({
      apiKey: "re_test_key",
      from: "onboarding@resend.dev",
      fetchFn: fakeFetch(capture) as any,
    });
    await provider.send({ to: MARKER, subject: "S", text: "T" });
    expect(capture.url).toBe("http://127.0.0.1:9/stub-send");
  });

  it("is not configured without a key and a sender — and send() refuses", async () => {
    const provider = new ResendEmailProvider({ fetchFn: fakeFetch({}) as any });
    expect(provider.isConfigured()).toBe(false);
    await expect(provider.send({ to: MARKER, subject: "S", text: "T" })).rejects.toThrow(/No email provider is configured/);
  });

  it("a Resend error response surfaces its message (never a silent success)", async () => {
    const provider = new ResendEmailProvider({
      apiKey: "re_test_key",
      from: "onboarding@resend.dev",
      fetchFn: fakeFetch({}, { status: 403, body: { statusCode: 403, name: "validation_error", message: "The resend.dev domain is not verified." } }) as any,
    });
    await expect(provider.send({ to: MARKER, subject: "S", text: "T" })).rejects.toThrow(/403/);
    await expect(provider.send({ to: MARKER, subject: "S", text: "T" })).rejects.toThrow(/not verified/);
  });

  it("EMAIL_PROVIDER=resend selects the Resend provider; unset selects NONE", () => {
    delete process.env.EMAIL_PROVIDER;
    expect(activeEmailProvider().name).toBe("NONE");
    process.env.EMAIL_PROVIDER = "resend";
    expect(activeEmailProvider().name).toBe("RESEND");
    process.env.EMAIL_PROVIDER = "http";
    expect(activeEmailProvider().name).toBe("HTTP");
  });
});

describe("Resend provider — engine honesty through notify()", () => {
  it("with EMAIL_PROVIDER unset the email row reads NOT_CONFIGURED and nothing is sent", async () => {
    delete process.env.EMAIL_PROVIDER;
    const { emailId } = await notify({
      event: "BOOKING_CONFIRMED",
      email: MARKER,
      data: { passengerName: "Contract Tester", bookingReference: "SKY-RESEND-TEST" },
    });
    const row = await prisma.notification.findUnique({ where: { id: emailId! } });
    expect(row?.channel).toBe("EMAIL");
    expect(row?.status).toBe("NOT_CONFIGURED");
    expect(row?.provider).toBe("NONE");
    expect(row?.sentAt).toBeNull();
  });

  it("with EMAIL_PROVIDER=resend against a stub endpoint the row is SENT with Resend's id", async () => {
    const received: any[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        received.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "resend-stub-42" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const { port } = server.address() as AddressInfo;
      process.env.EMAIL_PROVIDER = "resend";
      process.env.EMAIL_API_URL = `http://127.0.0.1:${port}/emails`;
      process.env.EMAIL_API_KEY = "re_test_key";
      process.env.EMAIL_FROM = "onboarding@resend.dev";
      const { emailId } = await notify({
        event: "BOOKING_CONFIRMED",
        email: MARKER,
        data: { passengerName: "Contract Tester", bookingReference: "SKY-RESEND-TEST" },
      });
      expect(received).toHaveLength(1);
      expect(received[0].headers.authorization).toBe("Bearer re_test_key");
      expect(received[0].body.from).toBe("onboarding@resend.dev");
      expect(received[0].body.to).toBe(MARKER);
      expect(received[0].body.subject).toContain("SKY-RESEND-TEST");
      expect(typeof received[0].body.text).toBe("string");
      const row = await prisma.notification.findUnique({ where: { id: emailId! } });
      expect(row?.status).toBe("SENT");
      expect(row?.provider).toBe("RESEND");
      expect(row?.providerReference).toBe("resend-stub-42");
      expect(row?.sentAt).toBeTruthy();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("a stub 500 records FAILED with the provider's reason", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ statusCode: 500, name: "internal_server_error", message: "Resend exploded (stub)" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const { port } = server.address() as AddressInfo;
      process.env.EMAIL_PROVIDER = "resend";
      process.env.EMAIL_API_URL = `http://127.0.0.1:${port}/emails`;
      process.env.EMAIL_API_KEY = "re_test_key";
      process.env.EMAIL_FROM = "onboarding@resend.dev";
      const { emailId } = await notify({
        event: "BOOKING_CONFIRMED",
        email: MARKER,
        data: { passengerName: "Contract Tester", bookingReference: "SKY-RESEND-TEST" },
      });
      const row = await prisma.notification.findUnique({ where: { id: emailId! } });
      expect(row?.status).toBe("FAILED");
      expect(row?.provider).toBe("RESEND");
      expect(row?.failureReason).toContain("Resend exploded (stub)");
      expect(row?.sentAt).toBeNull();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
