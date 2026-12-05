import "./phase4-env"; // must stay first: raises the booking rate limit before src/app loads
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY } from "../src/auth";
import {
  FlutterwaveProvider,
  ProviderNotConfiguredError,
  activeProvider,
  providerForPayment,
  flutterwaveConfigured,
} from "../src/payments";

// Flutterwave provider (Skyline's active gateway per Samuel's
// decision of 2026-12-04). Exercised exactly like the Paystack
// suite: against a LOCAL stub Flutterwave HTTP server — no live
// calls, no real keys. The honesty rules are the point: a payment
// becomes PAID only through a verif-hash-checked webhook or the
// server-side verify call, amounts cross the API in MAJOR units,
// and mismatches apply nothing.

const TEST_FW_KEY = "flw-local-stub-key-not-a-real-key";
const TEST_FW_HASH = "flw-local-stub-hash-not-a-real-secret";

function at(daysFromNow: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, minute, 0, 0);
  return d;
}

const admin = (r: request.Test) => r.set("x-admin-key", ADMIN_API_KEY);

const GATEWAY_ENV_KEYS = [
  "FLUTTERWAVE_SECRET_KEY",
  "FLUTTERWAVE_WEBHOOK_SECRET",
  "FLUTTERWAVE_API_BASE_URL",
  "FLUTTERWAVE_REDIRECT_URL",
  "PAYSTACK_SECRET_KEY",
  "PAYMENT_PROVIDER",
] as const;
const SAVED_ENV = { ...process.env };
function clearGatewayEnv() {
  for (const k of GATEWAY_ENV_KEYS) delete process.env[k];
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
  for (const k of GATEWAY_ENV_KEYS) {
    if (SAVED_ENV[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED_ENV[k];
  }
});

let flightSeq = 900;
async function createFlight(opts: { price?: number } = {}): Promise<any> {
  flightSeq += 1;
  const res = await admin(request(app).post("/api/admin/flights")).send({
    flightNumber: `SA${flightSeq}`,
    airline: "Skyline Air",
    origin: "LOS",
    destination: "ABV",
    departureAt: at(3, 8).toISOString(),
    arrivalAt: at(3, 9, 10).toISOString(),
    price: opts.price ?? 46500,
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
      passenger: { firstName: "Flw", lastName: "Er", email: `fw-booker-${bookSeq}@example.com` },
      passengers: [{ firstName: "Flw", lastName: "Er", type: "ADULT" }],
    });
  expect(res.status).toBe(201);
  return res.body;
}

// --- Local stub Flutterwave --------------------------------------------------
// POST /payments records a charge keyed by tx_ref; verify_by_reference
// reports the charge's current state; the refund route settles per
// the configured outcome. Tests flip charge states to simulate the
// customer completing (or failing) hosted checkout.

interface StubCharge {
  id: number;
  tx_ref: string;
  status: string;
  amount: number;
  charged_amount: number;
  currency: string;
}

function startStubFlutterwave() {
  const charges = new Map<string, StubCharge>();
  const initBodies: any[] = [];
  let txSeq = 5000;
  let refundSeq = 88000;
  let refundOutcome = "completed";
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
      const url = new URL(req.url ?? "/", "http://stub-flutterwave.local");
      if (req.method === "POST" && url.pathname === "/payments") {
        initBodies.push(body);
        txSeq += 1;
        charges.set(body.tx_ref, {
          id: txSeq,
          tx_ref: body.tx_ref,
          status: "pending",
          amount: body.amount,
          charged_amount: body.amount,
          currency: body.currency,
        });
        return send(200, {
          status: "success",
          message: "Charge initiated",
          data: { link: `http://stub-flutterwave.local/pay/${body.tx_ref}` },
        });
      }
      if (req.method === "GET" && url.pathname === "/transactions/verify_by_reference") {
        const charge = charges.get(url.searchParams.get("tx_ref") ?? "");
        if (!charge) return send(404, { status: "error", message: "Transaction not found", data: null });
        return send(200, { status: "success", message: "Transaction fetched successfully", data: charge });
      }
      const verifyIdMatch = url.pathname.match(/^\/transactions\/(\d+)\/verify$/);
      if (req.method === "GET" && verifyIdMatch) {
        const charge = [...charges.values()].find((c) => c.id === Number(verifyIdMatch[1]));
        if (!charge) return send(404, { status: "error", message: "Transaction not found", data: null });
        return send(200, { status: "success", message: "Transaction fetched successfully", data: charge });
      }
      const refundMatch = url.pathname.match(/^\/transactions\/(\d+)\/refund$/);
      if (req.method === "POST" && refundMatch) {
        const charge = [...charges.values()].find((c) => c.id === Number(refundMatch[1]));
        if (!charge) return send(404, { status: "error", message: "Transaction not found", data: null });
        refundSeq += 1;
        return send(200, {
          status: "success",
          message: "Refund initiated",
          data: { id: refundSeq, transaction_id: charge.id, amount: body.amount ?? charge.amount, status: refundOutcome },
        });
      }
      return send(404, { status: "error", message: "not found", data: null });
    });
  });
  return new Promise<{
    baseUrl: string;
    charges: Map<string, StubCharge>;
    initBodies: any[];
    setRefundOutcome: (s: string) => void;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        charges,
        initBodies,
        setRefundOutcome: (s: string) => { refundOutcome = s; },
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function useStubGateway() {
  const gw = await startStubFlutterwave();
  process.env.FLUTTERWAVE_SECRET_KEY = TEST_FW_KEY;
  process.env.FLUTTERWAVE_WEBHOOK_SECRET = TEST_FW_HASH;
  process.env.FLUTTERWAVE_API_BASE_URL = gw.baseUrl;
  return gw;
}

// --- Unit: adapter (injected fetch) ------------------------------------------

describe("Flutterwave adapter (unit, injected fetch)", () => {
  it("is unconfigured without a secret key and refuses to initialize", async () => {
    const provider = new FlutterwaveProvider({});
    expect(provider.isConfigured()).toBe(false);
    await expect(
      provider.initialize({ paymentId: "p1", bookingReference: "SKY-1", amount: 100, currency: "NGN", email: "a@b.c", reference: "skyline_p1" }),
    ).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });

  it("initialize posts the amount in MAJOR units and returns tx_ref + link", async () => {
    const calls: { url: string; body: any }[] = [];
    const fakeFetch = async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: "success", message: "Charge initiated", data: { link: "http://stub-flutterwave.local/pay/x" } }),
      };
    };
    const provider = new FlutterwaveProvider({
      secretKey: TEST_FW_KEY,
      redirectUrl: "https://skyline.example/manage",
      fetchFn: fakeFetch as never,
    });
    const result = await provider.initialize({
      paymentId: "pay1",
      bookingReference: "SKY-9",
      amount: 46500,
      currency: "NGN",
      email: "flyer@example.com",
      reference: "skyline_pay1",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/payments");
    // The whole point: 46500.00 NGN crosses as 46500, NOT 4650000.
    expect(calls[0].body.amount).toBe(46500);
    expect(calls[0].body.currency).toBe("NGN");
    expect(calls[0].body.tx_ref).toMatch(/^skyline_pay1_[0-9a-f]{8}$/);
    expect(calls[0].body.redirect_url).toBe("https://skyline.example/manage");
    expect(calls[0].body.customer.email).toBe("flyer@example.com");
    expect(calls[0].body.customizations.title).toBe("Skyline Air");
    expect(result.providerReference).toBe(calls[0].body.tx_ref);
    expect(result.authorizationUrl).toBe("http://stub-flutterwave.local/pay/x");
  });

  it("verify honours only successful charges with the full amount charged", async () => {
    const tx = { id: 42, tx_ref: "skyline_pay1_ab12cd34", status: "successful", amount: 46500, charged_amount: 46500, currency: "NGN" };
    const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ status: "success", data: tx }) });
    const provider = new FlutterwaveProvider({ secretKey: TEST_FW_KEY, fetchFn: fakeFetch as never });
    await expect(provider.verify("skyline_pay1_ab12cd34")).resolves.toEqual({ outcome: "PAID", amount: 46500, currency: "NGN" });

    tx.status = "pending";
    await expect(provider.verify("skyline_pay1_ab12cd34")).resolves.toMatchObject({ outcome: "PENDING" });

    // Underpayment: charged less than the amount set — never PAID.
    tx.status = "successful";
    tx.charged_amount = 40000;
    await expect(provider.verify("skyline_pay1_ab12cd34")).resolves.toMatchObject({ outcome: "PENDING" });
  });

  it("refund resolves the transaction id from the tx_ref, then posts the refund", async () => {
    const calls: string[] = [];
    const fakeFetch = async (url: string, init: any) => {
      calls.push(`${init.method} ${url}`);
      if (url.includes("verify_by_reference")) {
        return { ok: true, status: 200, json: async () => ({ status: "success", data: { id: 777, tx_ref: "skyline_pay1_ab12cd34", status: "successful", amount: 46500, currency: "NGN" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ status: "success", data: { id: 99001, transaction_id: 777, amount: 46500, status: "completed" } }) };
    };
    const provider = new FlutterwaveProvider({ secretKey: TEST_FW_KEY, fetchFn: fakeFetch as never });
    const result = await provider.refund({ providerReference: "skyline_pay1_ab12cd34", amount: 46500, currency: "NGN" });
    expect(calls[1]).toContain("POST");
    expect(calls[1]).toContain("/transactions/777/refund");
    expect(result.outcome).toBe("PROCESSED");
    expect(result.providerReference).toBe("99001");
  });

  it("verif-hash verification is an exact, constant-time header comparison", () => {
    const provider = new FlutterwaveProvider({ secretKey: TEST_FW_KEY, webhookSecret: TEST_FW_HASH });
    const body = Buffer.from(JSON.stringify({ event: "charge.completed" }));
    expect(provider.verifyWebhookSignature(body, TEST_FW_HASH)).toBe(true);
    expect(provider.verifyWebhookSignature(body, "some-other-hash")).toBe(false);
    expect(provider.verifyWebhookSignature(body, undefined)).toBe(false);
    // No webhook secret configured → nothing verifies.
    const unconfigured = new FlutterwaveProvider({ secretKey: TEST_FW_KEY });
    expect(unconfigured.verifyWebhookSignature(body, TEST_FW_HASH)).toBe(false);
  });
});

// --- Selection -----------------------------------------------------------------

describe("Flutterwave provider selection", () => {
  it("defaults to the stub, activates on FLUTTERWAVE_SECRET_KEY, and honours PAYMENT_PROVIDER", () => {
    expect(activeProvider().name).toBe("STUB");
    expect(flutterwaveConfigured()).toBe(false);

    process.env.FLUTTERWAVE_SECRET_KEY = TEST_FW_KEY;
    expect(activeProvider().name).toBe("FLUTTERWAVE");
    expect(flutterwaveConfigured()).toBe(true);
    expect(providerForPayment({ provider: "FLUTTERWAVE" }).name).toBe("FLUTTERWAVE");

    process.env.PAYMENT_PROVIDER = "STUB";
    expect(activeProvider().name).toBe("STUB");

    process.env.PAYMENT_PROVIDER = "PAYSTACK";
    process.env.PAYSTACK_SECRET_KEY = "sk_test_dormant";
    expect(activeProvider().name).toBe("PAYSTACK");

    process.env.PAYMENT_PROVIDER = "FLUTTERWAVE";
    expect(activeProvider().name).toBe("FLUTTERWAVE");
  });
});

// --- Flow: stub gateway end to end ----------------------------------------------

describe("Flutterwave flow (local stub gateway)", () => {
  it("/pay initializes a Flutterwave checkout; /pay/verify pays only on provider evidence", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight({ price: 46500 });
      const booking = await book(flight.id);

      const pay = await request(app).post(`/api/bookings/${booking.reference}/pay`).send({});
      expect(pay.status).toBe(200);
      expect(pay.body.payment.provider).toBe("FLUTTERWAVE");
      expect(pay.body.authorizationUrl).toContain("stub-flutterwave.local");
      const txRef: string = pay.body.payment.providerReference;
      expect(txRef).toMatch(/^skyline_.+_[0-9a-f]{8}$/);

      // Major units end to end: the stub gateway saw 46500, not kobo.
      expect(gw.initBodies).toHaveLength(1);
      expect(gw.initBodies[0].amount).toBe(46500);
      expect(gw.initBodies[0].tx_ref).toBe(txRef);

      // Still pending at the gateway → verify changes nothing.
      const early = await request(app).post(`/api/bookings/${booking.reference}/pay/verify`).send({});
      expect(early.status).toBe(200);
      expect(early.body.payment.status).toBe("PENDING");

      // Customer completes checkout → verify flips it to PAID.
      gw.charges.get(txRef)!.status = "successful";
      const verify = await request(app).post(`/api/bookings/${booking.reference}/pay/verify`).send({});
      expect(verify.status).toBe(200);
      expect(verify.body.payment.status).toBe("PAID");
      expect(verify.body.payment.collected).toBe(true);

      // Re-verify is a no-op.
      const again = await request(app).post(`/api/bookings/${booking.reference}/pay/verify`).send({});
      expect(again.body.payment.status).toBe("PAID");
      expect(again.body.duplicate).toBe(true);
    } finally {
      await gw.close();
    }
  });

  it("webhook charge.completed pays the booking; replays are no-ops; bad verif-hash changes nothing", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight({ price: 46500 });
      const booking = await book(flight.id);
      const pay = await request(app).post(`/api/bookings/${booking.reference}/pay`).send({});
      const txRef: string = pay.body.payment.providerReference;

      const payload = {
        event: "charge.completed",
        data: { id: 5001, tx_ref: txRef, status: "successful", amount: 46500, charged_amount: 46500, currency: "NGN" },
      };
      const sendHook = (hash: string) =>
        request(app)
          .post("/api/payments/webhook/flutterwave")
          .set("verif-hash", hash)
          .set("Content-Type", "application/json")
          .send(JSON.stringify(payload));

      // Wrong hash → 401, payment untouched.
      const bad = await sendHook("not-the-hash");
      expect(bad.status).toBe(401);
      let state = await request(app).get(`/api/bookings/${booking.reference}/payment`);
      expect(state.body.payment.status).toBe("PENDING");

      // Correct hash → applied exactly once.
      const good = await sendHook(TEST_FW_HASH);
      expect(good.status).toBe(200);
      expect(good.body.applied).toBe(true);
      state = await request(app).get(`/api/bookings/${booking.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID");

      const replay = await sendHook(TEST_FW_HASH);
      expect(replay.status).toBe(200);
      expect(replay.body.applied).toBe(false);
      expect(replay.body.duplicate).toBe(true);
    } finally {
      await gw.close();
    }
  });

  it("webhook amount mismatch applies nothing", async () => {
    const gw = await useStubGateway();
    try {
      const flight = await createFlight({ price: 46500 });
      const booking = await book(flight.id);
      const pay = await request(app).post(`/api/bookings/${booking.reference}/pay`).send({});
      const txRef: string = pay.body.payment.providerReference;

      const payload = {
        event: "charge.completed",
        data: { id: 5002, tx_ref: txRef, status: "successful", amount: 100, charged_amount: 100, currency: "NGN" },
      };
      const res = await request(app)
        .post("/api/payments/webhook/flutterwave")
        .set("verif-hash", TEST_FW_HASH)
        .set("Content-Type", "application/json")
        .send(JSON.stringify(payload));
      expect(res.status).toBe(200);
      expect(res.body.applied).toBe(false);
      expect(res.body.mismatch).toBe(true);
      const state = await request(app).get(`/api/bookings/${booking.reference}/payment`);
      expect(state.body.payment.status).toBe("PENDING");
    } finally {
      await gw.close();
    }
  });
});

// --- Webhook: the delivery formats Flutterwave's current platform sends -----
// Regression suite for the 2026-12-05 production incident: both real
// test payments' webhooks were DELIVERED and answered HTTP 200, yet
// the bookings never flipped — the handler only recognised the
// original v3 envelope (event name under "event", lowercase
// data.status, verif-hash header). Flutterwave's current platform
// also delivers a v4 envelope: the event name under "type", an
// HMAC "flutterwave-signature" header instead of (or alongside)
// verif-hash, and uppercase data.status values. Each test below
// reproduces one delivered shape; against the pre-fix handler the
// first three returned 200 {ignored:true} (or 401) and applied
// nothing — exactly the production symptom.

describe("Flutterwave webhook (current delivery formats)", () => {
  async function paidSetup(gw: Awaited<ReturnType<typeof useStubGateway>>) {
    const flight = await createFlight({ price: 46500 });
    const booking = await book(flight.id);
    const pay = await request(app).post(`/api/bookings/${booking.reference}/pay`).send({});
    expect(pay.status).toBe(200);
    const txRef: string = pay.body.payment.providerReference;
    return { booking, txRef };
  }

  it("v4 envelope: type + flutterwave-signature HMAC + uppercase status pays the booking; replay is a no-op", async () => {
    const gw = await useStubGateway();
    try {
      const { booking, txRef } = await paidSetup(gw);
      const body = JSON.stringify({
        webhook_id: "wbk_test123",
        timestamp: 1739877172874,
        type: "charge.completed",
        data: { id: 5001, tx_ref: txRef, status: "SUCCESSFUL", amount: 46500, charged_amount: 46500, currency: "NGN" },
      });
      const signature = createHmac("sha256", TEST_FW_HASH).update(body).digest("base64");
      const sendHook = (sig: string) =>
        request(app)
          .post("/api/payments/webhook/flutterwave")
          .set("flutterwave-signature", sig)
          .set("Content-Type", "application/json")
          .send(body);

      const good = await sendHook(signature);
      expect(good.status).toBe(200);
      expect(good.body.applied).toBe(true);
      const state = await request(app).get(`/api/bookings/${booking.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID");

      const replay = await sendHook(signature);
      expect(replay.status).toBe(200);
      expect(replay.body.applied).toBe(false);
      expect(replay.body.duplicate).toBe(true);
    } finally {
      await gw.close();
    }
  });

  it("v4 envelope authenticated by verif-hash (event name under type, uppercase status) pays the booking", async () => {
    const gw = await useStubGateway();
    try {
      const { booking, txRef } = await paidSetup(gw);
      const payload = {
        webhook_id: "wbk_test456",
        timestamp: 1739877172874,
        type: "charge.completed",
        data: { id: 5001, tx_ref: txRef, status: "SUCCESSFUL", amount: 46500, charged_amount: 46500, currency: "NGN" },
      };
      const res = await request(app)
        .post("/api/payments/webhook/flutterwave")
        .set("verif-hash", TEST_FW_HASH)
        .set("Content-Type", "application/json")
        .send(JSON.stringify(payload));
      expect(res.status).toBe(200);
      expect(res.body.applied).toBe(true);
      const state = await request(app).get(`/api/bookings/${booking.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID");
    } finally {
      await gw.close();
    }
  });

  it("v3 envelope with an uppercase data.status pays the booking", async () => {
    const gw = await useStubGateway();
    try {
      const { booking, txRef } = await paidSetup(gw);
      const payload = {
        event: "charge.completed",
        data: { id: 5001, tx_ref: txRef, status: "SUCCESSFUL", amount: 46500, charged_amount: 46500, currency: "NGN" },
      };
      const res = await request(app)
        .post("/api/payments/webhook/flutterwave")
        .set("verif-hash", TEST_FW_HASH)
        .set("Content-Type", "application/json")
        .send(JSON.stringify(payload));
      expect(res.status).toBe(200);
      expect(res.body.applied).toBe(true);
      const state = await request(app).get(`/api/bookings/${booking.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID");
    } finally {
      await gw.close();
    }
  });

  it("a bad flutterwave-signature is rejected (no fallback to verif-hash) and changes nothing", async () => {
    const gw = await useStubGateway();
    try {
      const { booking, txRef } = await paidSetup(gw);
      const body = JSON.stringify({
        type: "charge.completed",
        data: { id: 5001, tx_ref: txRef, status: "SUCCESSFUL", amount: 46500, currency: "NGN" },
      });
      const res = await request(app)
        .post("/api/payments/webhook/flutterwave")
        .set("flutterwave-signature", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
        .set("verif-hash", TEST_FW_HASH) // even a valid verif-hash must not rescue a bad signature
        .set("Content-Type", "application/json")
        .send(body);
      expect(res.status).toBe(401);
      const state = await request(app).get(`/api/bookings/${booking.reference}/payment`);
      expect(state.body.payment.status).toBe("PENDING");
    } finally {
      await gw.close();
    }
  });

  it("an authentic webhook for an unknown tx_ref is a 200 no-op", async () => {
    const gw = await useStubGateway();
    try {
      const payload = {
        event: "charge.completed",
        data: { id: 999999, tx_ref: "skyline_no_such_payment_00000000", status: "successful", amount: 46500, currency: "NGN" },
      };
      const res = await request(app)
        .post("/api/payments/webhook/flutterwave")
        .set("verif-hash", TEST_FW_HASH)
        .set("Content-Type", "application/json")
        .send(JSON.stringify(payload));
      expect(res.status).toBe(200);
      expect(res.body.applied).toBe(false);
    } finally {
      await gw.close();
    }
  });

  it("charge.completed carrying only the transaction id is applied via server-side verify-by-id", async () => {
    const gw = await useStubGateway();
    try {
      const { booking, txRef } = await paidSetup(gw);
      const charge = gw.charges.get(txRef)!;
      charge.status = "successful"; // the gateway's own record: the source of truth
      const payload = {
        type: "charge.completed",
        // No tx_ref / reference in the body — only Flutterwave's id.
        data: { id: charge.id, status: "SUCCESSFUL" },
      };
      const res = await request(app)
        .post("/api/payments/webhook/flutterwave")
        .set("verif-hash", TEST_FW_HASH)
        .set("Content-Type", "application/json")
        .send(JSON.stringify(payload));
      expect(res.status).toBe(200);
      expect(res.body.applied).toBe(true);
      const state = await request(app).get(`/api/bookings/${booking.reference}/payment`);
      expect(state.body.payment.status).toBe("PAID");
    } finally {
      await gw.close();
    }
  });
});
