import type { UserRole } from "@prisma/client";
import "./phase4-env"; // must stay first: raises the booking rate limit before src/app loads
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import http from "node:http";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY, hashPassword, issueToken, userJson } from "../src/auth";
import { PaystackProvider, ProviderNotConfiguredError } from "../src/payments";

// Phase 6 — financial operations (roadmap §5 Phase 6):
//  1. The PostgreSQL gate: Prisma runs on PostgreSQL with real enums
//     and Decimal(10,2) money (this whole suite runs against Postgres).
//  2. A provider-agnostic payment layer: honest STUB by default;
//     Paystack adapter driven by env, exercised here against a LOCAL
//     stub Paystack HTTP server — no live calls, no real keys.
//  3. A payment becomes PAID only through a verified provider event
//     (signature-checked webhook or server-side verify); tickets flip
//     to validForTravel only then.
//  4. Refunds through the same provider interface, incl. the
//     auto-request on cancellation of a paid booking.
//  5. Module J finance views computed from real rows.

const TEST_SECRET = "sk_test_phase6_local_stub_secret";

function at(daysFromNow: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, minute, 0, 0);
  return d;
}

const admin = (r: request.Test) => r.set("x-admin-key", ADMIN_API_KEY);

const SAVED_ENV = { ...process.env };
function clearGatewayEnv() {
  delete process.env.PAYSTACK_SECRET_KEY;
  delete process.env.PAYSTACK_API_BASE_URL;
}

beforeEach(async () => {
  clearGatewayEnv();
  await prisma.refund.deleteMany();
  await prisma.expense.deleteMany();
  await prisma.boardingPass.deleteMany();
  await prisma.ticket.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.crewAssignment.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

afterEach(() => {
  process.env.PAYSTACK_SECRET_KEY = SAVED_ENV.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_API_BASE_URL = SAVED_ENV.PAYSTACK_API_BASE_URL;
  if (process.env.PAYSTACK_SECRET_KEY === undefined) delete process.env.PAYSTACK_SECRET_KEY;
  if (process.env.PAYSTACK_API_BASE_URL === undefined) delete process.env.PAYSTACK_API_BASE_URL;
});

let flightSeq = 600;
async function createFlight(opts: { price?: number; origin?: string; destination?: string } = {}): Promise<any> {
  flightSeq += 1;
  const res = await admin(request(app).post("/api/admin/flights")).send({
    flightNumber: `SA${flightSeq}`,
    airline: "Skyline Air",
    origin: opts.origin ?? "LOS",
    destination: opts.destination ?? "ABV",
    departureAt: at(3, 8).toISOString(),
    arrivalAt: at(3, 9, 10).toISOString(),
    price: opts.price ?? 50000,
    currency: "NGN",
    totalSeats: 60,
  });
  expect(res.status).toBe(201);
  return res.body;
}

let bookSeq = 0;
async function book(flightId: string): Promise<any> {
  bookSeq += 1;
  const res = await request(app)
    .post("/api/bookings")
    .send({
      flightId,
      passenger: { firstName: "Pay", lastName: "Er", email: `p6-booker-${bookSeq}@example.com` },
      passengers: [{ firstName: "Pay", lastName: "Er", type: "ADULT" }],
    });
  expect(res.status).toBe(201);
  return res.body;
}

let roleSeq = 0;
async function tokenForRole(role: string): Promise<string> {
  roleSeq += 1;
  const user = await prisma.user.create({
    data: {
      firstName: "Role",
      lastName: role,
      email: `p6-role-${roleSeq}@example.com`,
      role: role as UserRole,
      passwordHash: await hashPassword("password123"),
    },
  });
  return issueToken(userJson(user));
}

// --- Local stub Paystack -----------------------------------------------------
// A faithful-enough stand-in for api.paystack.co: initialize records
// a charge, verify reports the charge's current state, refund settles
// per the configured outcome. Tests flip charge states to simulate
// the customer completing (or failing) hosted checkout.

interface StubCharge { status: string; amountMinor: number; currency: string }

function startStubPaystack() {
  const charges = new Map<string, StubCharge>();
  let refundSeq = 770000;
  let refundOutcome: string = "success";
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : {};
      const send = (code: number, obj: unknown) => {
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (req.method === "POST" && req.url === "/transaction/initialize") {
        charges.set(body.reference, { status: "pending", amountMinor: body.amount, currency: body.currency });
        return send(200, {
          status: true,
          message: "Authorization URL created",
          data: { authorization_url: `http://stub-paystack.local/pay/${body.reference}`, access_code: "ac_test", reference: body.reference },
        });
      }
      const verifyMatch = req.url?.match(/^\/transaction\/verify\/(.+)$/);
      if (req.method === "GET" && verifyMatch) {
        const charge = charges.get(decodeURIComponent(verifyMatch[1]));
        if (!charge) return send(404, { status: false, message: "Transaction not found" });
        return send(200, {
          status: true,
          message: "Verification successful",
          data: { status: charge.status, reference: decodeURIComponent(verifyMatch[1]), amount: charge.amountMinor, currency: charge.currency },
        });
      }
      if (req.method === "POST" && req.url === "/refund") {
        const charge = charges.get(body.transaction);
        if (!charge) return send(404, { status: false, message: "Transaction not found" });
        refundSeq += 1;
        return send(200, {
          status: true,
          message: "Refund initiated",
          data: { id: refundSeq, transaction: body.transaction, amount: body.amount ?? charge.amountMinor, currency: charge.currency, status: refundOutcome },
        });
      }
      return send(404, { status: false, message: "not found" });
    });
  });
  return new Promise<{ baseUrl: string; charges: Map<string, StubCharge>; setRefundOutcome: (s: string) => void; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        charges,
        setRefundOutcome: (s: string) => { refundOutcome = s; },
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function useStubGateway() {
  const gw = await startStubPaystack();
  process.env.PAYSTACK_SECRET_KEY = TEST_SECRET;
  process.env.PAYSTACK_API_BASE_URL = gw.baseUrl;
  return gw;
}

function signWebhook(payload: unknown): { raw: string; signature: string } {
  const raw = JSON.stringify(payload);
  const signature = crypto.createHmac("sha512", TEST_SECRET).update(raw).digest("hex");
  return { raw, signature };
}

async function payBookingViaGateway(reference: string, gw: Awaited<ReturnType<typeof startStubPaystack>>) {
  const pay = await request(app).post(`/api/bookings/${reference}/pay`).send({});
  expect(pay.status).toBe(200);
  expect(pay.body.authorizationUrl).toContain("stub-paystack.local");
  const providerReference: string = pay.body.payment.providerReference;
  expect(providerReference).toBeTruthy();
  const charge = gw.charges.get(providerReference);
  expect(charge).toBeDefined();
  charge!.status = "success";
  const verify = await request(app).post(`/api/bookings/${reference}/pay/verify`).send({});
  expect(verify.status).toBe(200);
  expect(verify.body.payment.status).toBe("PAID");
  return { pay, verify, providerReference };
}

// --- 1. PostgreSQL / Decimal / enum gate -------------------------------------

describe("PostgreSQL gate (Phase 6 item 1)", () => {
  it("stores money as exact decimals — no float drift in API output or finance sums", async () => {
    const flight = await createFlight({ price: 33333.33 });
    const b1 = await book(flight.id);
    const b2 = await book(flight.id);
    const b3 = await book(flight.id);
    for (const b of [b1, b2, b3]) {
      expect(b.totalAmount).toBe("33333.33");
    }
    // Pay all three through the stub gateway, then the finance
    // summary must total exactly 99999.99 (float math would drift).
    const gw = await useStubGateway();
    try {
      for (const b of [b1, b2, b3]) await payBookingViaGateway(b.reference, gw);
      const summary = await admin(request(app).get("/api/admin/finance/summary"));
      expect(summary.status).toBe(200);
      expect(summary.body.currencies.NGN.collectedRevenue).toBe("99999.99");
      expect(summary.body.currencies.NGN.net).toBe("99999.99");
    } finally {
      await gw.close();
    }
  });

  it("enforces the role enum at the database level", async () => {
    await expect(
      prisma.user.create({
        data: { firstName: "Bad", lastName: "Role", email: "bad-role@example.com", role: "WIZARD" as never, passwordHash: "x" },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.payment.create({
        data: { bookingId: "nonexistent", amount: 1, currency: "NGN", status: "SOMEWHAT_PAID" as never },
      }),
    ).rejects.toThrow();
  });
});

// --- 2. Stub provider default -------------------------------------------------

describe("stub provider (default, no gateway configured)", () => {
  it("/pay honestly reports nothing is collected; the payment stays PENDING and the ticket invalid", async () => {
    const flight = await createFlight();
    const b = await book(flight.id);

    const pay = await request(app).post(`/api/bookings/${b.reference}/pay`).send({});
    expect(pay.status).toBe(200);
    expect(pay.body.authorizationUrl).toBeNull();
    expect(pay.body.note).toMatch(/not being collected/i);
    expect(pay.body.payment.status).toBe("PENDING");
    expect(pay.body.payment.provider).toBe("STUB");
    expect(pay.body.payment.collected).toBe(false);

    const verify = await request(app).post(`/api/bookings/${b.reference}/pay/verify`).send({});
    expect(verify.status).toBe(200);
    expect(verify.body.applied).toBe(false);
    expect(verify.body.payment.status).toBe("PENDING");

    const tickets = await request(app).get(`/api/bookings/${b.reference}/tickets?lastName=Er`);
    expect(tickets.body.tickets[0].validForTravel).toBe(false);
    expect(tickets.body.tickets[0].payment.collected).toBe(false);
  });

  it("finance summary names the STUB provider and shows the booking as outstanding, never as revenue", async () => {
    const flight = await createFlight({ price: 42000 });
    await book(flight.id);
    const summary = await admin(request(app).get("/api/admin/finance/summary"));
    expect(summary.status).toBe(200);
    expect(summary.body.provider).toEqual({ active: "STUB", flutterwaveConfigured: false, paystackConfigured: false });
    expect(summary.body.currencies.NGN.collectedRevenue).toBe("0.00");
    expect(summary.body.currencies.NGN.outstanding).toEqual({ count: 1, amount: "42000.00" });
  });

  it("refuses a refund request when no money was collected", async () => {
    const flight = await createFlight();
    const b = await book(flight.id);
    const res = await admin(request(app).post("/api/admin/refunds")).send({ bookingReference: b.reference, reason: "Customer asked" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("REFUND_NOT_AVAILABLE");
  });
});

// --- 3. Paystack adapter unit behaviour (mocked fetch) ------------------------

describe("Paystack adapter (unit, injected fetch)", () => {
  it("is unconfigured without a secret key and refuses to initialize", async () => {
    const provider = new PaystackProvider({});
    expect(provider.isConfigured()).toBe(false);
    await expect(
      provider.initialize({ paymentId: "p1", bookingReference: "SKY-1", amount: 100, currency: "NGN", email: "a@b.c", reference: "skyline_p1" }),
    ).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });

  it("initializes in minor units and maps verify outcomes", async () => {
    const calls: { url: string; body?: string }[] = [];
    const fakeFetch = async (url: string, init?: { method?: string; body?: string }) => {
      calls.push({ url, body: init?.body });
      if (url.endsWith("/transaction/initialize")) {
        return { ok: true, status: 200, json: async () => ({ status: true, data: { authorization_url: "https://checkout.paystack.com/abc", reference: "skyline_p1" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ status: true, data: { status: "success", amount: 4500055, currency: "NGN", reference: "skyline_p1" } }) };
    };
    const provider = new PaystackProvider({ secretKey: TEST_SECRET, fetchFn: fakeFetch as never });
    expect(provider.isConfigured()).toBe(true);

    const init = await provider.initialize({ paymentId: "p1", bookingReference: "SKY-1", amount: 45000.55, currency: "NGN", email: "a@b.c", reference: "skyline_p1" });
    expect(init.authorizationUrl).toBe("https://checkout.paystack.com/abc");
    const sentBody = JSON.parse(calls[0].body ?? "{}");
    expect(sentBody.amount).toBe(4500055); // kobo, exact
    expect(sentBody.reference).toBe("skyline_p1");

    const verified = await provider.verify("skyline_p1");
    expect(verified).toEqual({ outcome: "PAID", amount: 45000.55, currency: "NGN" });
  });

  it("verifies webhook signatures with HMAC-SHA512 and rejects bad ones", () => {
    const provider = new PaystackProvider({ secretKey: TEST_SECRET });
    const raw = Buffer.from(JSON.stringify({ event: "charge.success", data: { reference: "skyline_p1" } }));
    const good = crypto.createHmac("sha512", TEST_SECRET).update(raw).digest("hex");
    expect(provider.verifyWebhookSignature(raw, good)).toBe(true);
    expect(provider.verifyWebhookSignature(raw, "deadbeef")).toBe(false);
    expect(provider.verifyWebhookSignature(raw, undefined)).toBe(false);
    const unconfigured = new PaystackProvider({});
    expect(unconfigured.verifyWebhookSignature(raw, good)).toBe(false);
  });
});

// --- 4. Full Paystack flow against the local stub gateway ---------------------

describe("Paystack flow (local stub gateway)", () => {
  it("verify flips the payment to PAID and the ticket to validForTravel; re-verify is a no-op", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight();
      const b = await book(flight.id);
      const { providerReference } = await payBookingViaGateway(b.reference, gw);

      const state = await request(app).get(`/api/bookings/${b.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID");
      expect(state.body.payment.collected).toBe(true);
      expect(state.body.payment.provider).toBe("PAYSTACK");
      expect(state.body.payment.providerReference).toBe(providerReference);
      expect(state.body.payment.paidAt).toBeTruthy();

      const tickets = await request(app).get(`/api/bookings/${b.reference}/tickets?lastName=Er`);
      expect(tickets.body.tickets[0].validForTravel).toBe(true);
      expect(tickets.body.tickets[0].payment.collected).toBe(true);

      const again = await request(app).post(`/api/bookings/${b.reference}/pay/verify`).send({});
      expect(again.status).toBe(200);
      expect(again.body.payment.status).toBe("PAID");
    } finally {
      await gw.close();
    }
  });

  it("webhook charge.success pays the booking; replays are no-ops; bad signatures change nothing", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight({ price: 50000 });
      const b = await book(flight.id);
      const pay = await request(app).post(`/api/bookings/${b.reference}/pay`).send({});
      const reference: string = pay.body.payment.providerReference;
      const charge = gw.charges.get(reference)!;
      charge.status = "success";

      const event = { event: "charge.success", data: { reference, amount: charge.amountMinor, currency: "NGN", status: "success" } };
      const { raw, signature } = signWebhook(event);

      const bad = await request(app)
        .post("/api/payments/webhook/paystack")
        .set("Content-Type", "application/json")
        .set("x-paystack-signature", "f".repeat(128))
        .send(raw);
      expect(bad.status).toBe(401);
      let state = await request(app).get(`/api/bookings/${b.reference}/payment`);
      expect(state.body.payment.status).toBe("PENDING");

      const ok = await request(app)
        .post("/api/payments/webhook/paystack")
        .set("Content-Type", "application/json")
        .set("x-paystack-signature", signature)
        .send(raw);
      expect(ok.status).toBe(200);
      expect(ok.body.applied).toBe(true);
      state = await request(app).get(`/api/bookings/${b.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID");

      const replay = await request(app)
        .post("/api/payments/webhook/paystack")
        .set("Content-Type", "application/json")
        .set("x-paystack-signature", signature)
        .send(raw);
      expect(replay.status).toBe(200);
      expect(replay.body.applied).toBe(false);
      expect(replay.body.duplicate).toBe(true);

      // An authentic event for a reference we do not know is
      // acknowledged (200) and changes nothing.
      const unknown = signWebhook({ event: "charge.success", data: { reference: "skyline_nope", amount: 100, currency: "NGN" } });
      const unknownRes = await request(app)
        .post("/api/payments/webhook/paystack")
        .set("Content-Type", "application/json")
        .set("x-paystack-signature", unknown.signature)
        .send(unknown.raw);
      expect(unknownRes.status).toBe(200);
      expect(unknownRes.body.applied).toBe(false);
    } finally {
      await gw.close();
    }
  });

  it("amount mismatch on verify applies nothing and is audit-logged", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight({ price: 50000 });
      const b = await book(flight.id);
      const pay = await request(app).post(`/api/bookings/${b.reference}/pay`).send({});
      const charge = gw.charges.get(pay.body.payment.providerReference)!;
      charge.status = "success";
      charge.amountMinor = 100; // gateway reports ₦1.00 against a ₦50,000 payment

      const verify = await request(app).post(`/api/bookings/${b.reference}/pay/verify`).send({});
      expect(verify.status).toBe(409);
      expect(verify.body.error.code).toBe("PAYMENT_AMOUNT_MISMATCH");

      const state = await request(app).get(`/api/bookings/${b.reference}/payment`);
      expect(state.body.payment.status).toBe("PENDING");
      const audits = await prisma.auditLog.findMany({ where: { action: "payments.mismatch" } });
      expect(audits.length).toBe(1);
    } finally {
      await gw.close();
    }
  });

  it("a failed charge marks the payment FAILED and /pay retries with a new payment row", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight();
      const b = await book(flight.id);
      const pay = await request(app).post(`/api/bookings/${b.reference}/pay`).send({});
      const firstPaymentId: string = pay.body.payment.id;
      gw.charges.get(pay.body.payment.providerReference)!.status = "failed";

      const verify = await request(app).post(`/api/bookings/${b.reference}/pay/verify`).send({});
      expect(verify.body.payment.status).toBe("FAILED");

      const retry = await request(app).post(`/api/bookings/${b.reference}/pay`).send({});
      expect(retry.status).toBe(200);
      expect(retry.body.payment.id).not.toBe(firstPaymentId);
      expect(retry.body.payment.status).toBe("PENDING");
      expect(retry.body.authorizationUrl).toContain("stub-paystack.local");
      const rows = await prisma.payment.findMany({ where: { booking: { reference: b.reference } } });
      expect(rows.map((r) => r.status).sort()).toEqual(["FAILED", "PENDING"]);
    } finally {
      await gw.close();
    }
  });
});

// --- 5. Refunds ----------------------------------------------------------------

describe("refunds (Phase 6 item 3)", () => {
  it("cancelling a PAID booking auto-requests a refund; approval settles it and flips the payment to REFUNDED", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight({ price: 50000 });
      const b = await book(flight.id);
      await payBookingViaGateway(b.reference, gw);

      const cancel = await request(app).post(`/api/bookings/${b.reference}/cancel`).send({});
      expect(cancel.status).toBe(200);

      const queue = await admin(request(app).get("/api/admin/refunds?status=REQUESTED"));
      expect(queue.body.refunds).toHaveLength(1);
      const refund = queue.body.refunds[0];
      expect(refund.bookingReference).toBe(b.reference);
      expect(refund.amount).toBe("50000.00");
      expect(refund.requestedBy).toBe("system:booking-cancelled");

      const finance = await tokenForRole("FINANCE_MANAGER");
      const approve = await request(app)
        .post(`/api/admin/refunds/${refund.id}/approve`)
        .set("Authorization", `Bearer ${finance}`)
        .send({});
      expect(approve.status).toBe(200);
      expect(approve.body.refund.status).toBe("PROCESSED");
      expect(approve.body.refund.processedAt).toBeTruthy();

      const state = await request(app).get(`/api/bookings/${b.reference}/payment`);
      expect(state.body.payment.status).toBe("REFUNDED");

      const summary = await admin(request(app).get("/api/admin/finance/summary"));
      expect(summary.body.currencies.NGN.collectedRevenue).toBe("50000.00");
      expect(summary.body.currencies.NGN.refundsProcessed).toBe("50000.00");
      expect(summary.body.currencies.NGN.net).toBe("0.00");
    } finally {
      await gw.close();
    }
  });

  it("supports partial refunds and rejection; the refundable remainder is enforced", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight({ price: 50000 });
      const b = await book(flight.id);
      await payBookingViaGateway(b.reference, gw);

      const csr = await tokenForRole("CUSTOMER_SERVICE_REPRESENTATIVE");
      const partial = await request(app)
        .post("/api/admin/refunds")
        .set("Authorization", `Bearer ${csr}`)
        .send({ bookingReference: b.reference, reason: "Goodwill partial refund", amount: 20000 });
      expect(partial.status).toBe(201);
      expect(partial.body.refund.amount).toBe("20000.00");
      expect(partial.body.refund.status).toBe("REQUESTED");

      // More than the remaining 30000 is refused.
      const tooMuch = await admin(request(app).post("/api/admin/refunds")).send({
        bookingReference: b.reference, reason: "Too much", amount: 30000.01,
      });
      expect(tooMuch.status).toBe(400);

      const approve = await admin(request(app).post(`/api/admin/refunds/${partial.body.refund.id}/approve`)).send({});
      expect(approve.status).toBe(200);
      expect(approve.body.refund.status).toBe("PROCESSED");
      let state = await request(app).get(`/api/bookings/${b.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID"); // partially refunded stays PAID

      // Rejection path on a fresh request.
      const second = await admin(request(app).post("/api/admin/refunds")).send({
        bookingReference: b.reference, reason: "Rest, please",
      });
      expect(second.status).toBe(201);
      expect(second.body.refund.amount).toBe("30000.00"); // defaults to the remainder
      const reject = await admin(request(app).post(`/api/admin/refunds/${second.body.refund.id}/reject`)).send({});
      expect(reject.status).toBe(200);
      expect(reject.body.refund.status).toBe("REJECTED");
      state = await request(app).get(`/api/bookings/${b.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID");
    } finally {
      await gw.close();
    }
  });

  it("a gateway-pending refund stays APPROVED until the refund.processed webhook settles it", async () => {
    const gw = await useStubGateway();
    try {
      gw.setRefundOutcome("pending");
      const flight = await createFlight({ price: 50000 });
      const b = await book(flight.id);
      const { providerReference } = await payBookingViaGateway(b.reference, gw);

      const created = await admin(request(app).post("/api/admin/refunds")).send({
        bookingReference: b.reference, reason: "Flight disruption",
      });
      expect(created.status).toBe(201);
      const approve = await admin(request(app).post(`/api/admin/refunds/${created.body.refund.id}/approve`)).send({});
      expect(approve.status).toBe(200);
      expect(approve.body.refund.status).toBe("APPROVED");
      expect(approve.body.refund.providerReference).toBeTruthy();

      const event = { event: "refund.processed", data: { id: Number(approve.body.refund.providerReference), transaction: providerReference, status: "success" } };
      const { raw, signature } = signWebhook(event);
      const hook = await request(app)
        .post("/api/payments/webhook/paystack")
        .set("Content-Type", "application/json")
        .set("x-paystack-signature", signature)
        .send(raw);
      expect(hook.status).toBe(200);
      expect(hook.body.applied).toBe(true);

      const queue = await admin(request(app).get("/api/admin/refunds?status=PROCESSED"));
      expect(queue.body.refunds).toHaveLength(1);
      const state = await request(app).get(`/api/bookings/${b.reference}/payment`);
      expect(state.body.payment.status).toBe("REFUNDED");
    } finally {
      await gw.close();
    }
  });
});

// --- 6. Finance views & RBAC ----------------------------------------------------

describe("finance views (Module J) and RBAC", () => {
  it("ledger, revenue and expenses are computed from real rows; roles are enforced", async () => {
    const gw = await useStubGateway();
    try {
      const flightA = await createFlight({ price: 50000 });
      const flightB = await createFlight({ price: 80000, origin: "ABV", destination: "LOS" });
      const b1 = await book(flightA.id);
      const b2 = await book(flightB.id);
      await book(flightA.id); // stays unpaid
      await payBookingViaGateway(b1.reference, gw);
      await payBookingViaGateway(b2.reference, gw);

      // Ledger: anonymous 401, passenger 403, finance manager 200.
      expect((await request(app).get("/api/admin/payments")).status).toBe(401);
      const passenger = await tokenForRole("PASSENGER");
      expect(
        (await request(app).get("/api/admin/payments").set("Authorization", `Bearer ${passenger}`)).status,
      ).toBe(403);
      const finance = await tokenForRole("FINANCE_MANAGER");
      const ledger = await request(app).get("/api/admin/payments").set("Authorization", `Bearer ${finance}`);
      expect(ledger.status).toBe(200);
      expect(ledger.body.payments).toHaveLength(3);
      const paidRows = ledger.body.payments.filter((p: any) => p.status === "PAID");
      expect(paidRows).toHaveLength(2);
      expect(paidRows.map((p: any) => p.amount).sort()).toEqual(["50000.00", "80000.00"]);
      expect(paidRows[0].flight.route).toMatch(/^(LOS → ABV|ABV → LOS)$/);

      // Revenue by route: exact per-route totals from the paid rows.
      const revenue = await request(app)
        .get("/api/admin/finance/revenue?groupBy=route")
        .set("Authorization", `Bearer ${finance}`);
      expect(revenue.status).toBe(200);
      const byRoute = Object.fromEntries(revenue.body.rows.map((r: any) => [r.key, r.amount]));
      expect(byRoute).toEqual({ "LOS-ABV": "50000.00", "ABV-LOS": "80000.00" });

      // Expenses flow into the summary net.
      const expense = await request(app)
        .post("/api/admin/finance/expenses")
        .set("Authorization", `Bearer ${finance}`)
        .send({ category: "fuel", amount: 30000.25, note: "Test uplift" });
      expect(expense.status).toBe(201);
      expect(expense.body.expense.category).toBe("FUEL");
      expect(expense.body.expense.amount).toBe("30000.25");

      const summary = await request(app).get("/api/admin/finance/summary").set("Authorization", `Bearer ${finance}`);
      expect(summary.body.currencies.NGN.collectedRevenue).toBe("130000.00");
      expect(summary.body.currencies.NGN.expenses).toBe("30000.25");
      expect(summary.body.currencies.NGN.net).toBe("99999.75");
      expect(summary.body.currencies.NGN.outstanding).toEqual({ count: 1, amount: "50000.00" });
      expect(summary.body.provider).toEqual({ active: "PAYSTACK", flutterwaveConfigured: false, paystackConfigured: true });

      // A passenger cannot create expenses or request refunds.
      expect(
        (await request(app).post("/api/admin/finance/expenses").set("Authorization", `Bearer ${passenger}`).send({ category: "X", amount: 1 })).status,
      ).toBe(403);
      expect(
        (await request(app).post("/api/admin/refunds").set("Authorization", `Bearer ${passenger}`).send({ bookingReference: b1.reference, reason: "x" })).status,
      ).toBe(403);
    } finally {
      await gw.close();
    }
  });
});
