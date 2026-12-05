// Regression tests for the 2026-12-05 production outage.
//
// What happened live: POST /api/bookings ran its interactive
// transaction against Neon (pooled) with Prisma's default 5s
// transaction timeout. The transaction expired (P2028, "Transaction
// already closed … 5068 ms passed"), the route's .catch rethrew the
// error, and Express 4 turned that into an unhandled rejection that
// killed the whole Node process (Render 502, service down ~30–60s,
// no booking created). It reproduced on every attempt.
//
// The fix (src/prisma.ts TX_OPTIONS + src/app.ts booking route):
//   1. transactions get a generous timeout/maxWait (TX_OPTIONS),
//   2. the post-commit booking load moved OUT of the transaction,
//   3. ANY transaction failure becomes a 500 TRANSACTION_FAILED
//      response — never a rethrow, never a crash.
// These tests pin all three: the options are no longer the 5s
// default, and a simulated P2028 produces a clean error response
// with the service fully alive afterwards.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { Prisma } from "@prisma/client";
import { app } from "../src/app";
import { prisma, TX_OPTIONS } from "../src/prisma";

function dateStr(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().slice(0, 10);
}

async function firstFlightId(): Promise<string> {
  const res = await request(app)
    .get("/api/flights/search")
    .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
  return res.body.outbound[0].id;
}

beforeEach(async () => {
  await prisma.notification.deleteMany();
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.employee.deleteMany(); // Employee rows FK-reference users (seed creates one)
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prismaAny = prisma as any;
let originalTransaction: unknown;

afterEach(() => {
  if (originalTransaction !== undefined) {
    prismaAny.$transaction = originalTransaction;
    originalTransaction = undefined;
  }
});

// Replace prisma.$transaction with one that fails the way the
// production transaction did. Restored by afterEach.
function failTransactionsWith(error: Error) {
  originalTransaction = prismaAny.$transaction;
  prismaAny.$transaction = async () => {
    throw error;
  };
}

describe("transaction failure containment (2026-12-05 regression)", () => {
  it("transaction bounds are no longer Prisma's 5s default", () => {
    expect(TX_OPTIONS.timeout).toBeGreaterThan(5000);
    expect(TX_OPTIONS.maxWait).toBeGreaterThanOrEqual(2000);
  });

  it("trust proxy is set so rate limiting keys on the real client IP behind Render", () => {
    expect(app.get("trust proxy")).toBe(1);
  });

  it("a P2028 (expired transaction) returns 500 TRANSACTION_FAILED, creates nothing, and the service stays up", async () => {
    const flightId = await firstFlightId();
    failTransactionsWith(
      new Prisma.PrismaClientKnownRequestError(
        "Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5068 ms passed since the start of the transaction.",
        { code: "P2028", clientVersion: "6.19.0" },
      ),
    );

    const res = await request(app)
      .post("/api/bookings")
      .send({
        flightId,
        seats: 1,
        passenger: { firstName: "Pat", lastName: "Timeout", email: "pat@example.com" },
      });
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("TRANSACTION_FAILED");

    // Nothing was created and no seats were taken.
    expect(await prisma.booking.count()).toBe(0);
    const flightRes = await request(app).get(`/api/flights/${flightId}`);
    expect(flightRes.body.availableSeats).toBe(120);

    // The process/handler survived: reads still work…
    const health = await request(app).get("/health");
    expect(health.status).toBe(200);

    // …and with the real transaction restored, a booking succeeds.
    prismaAny.$transaction = originalTransaction;
    originalTransaction = undefined;
    const ok = await request(app)
      .post("/api/bookings")
      .send({
        flightId,
        seats: 1,
        passenger: { firstName: "Pat", lastName: "Timeout", email: "pat@example.com" },
      });
    expect(ok.status).toBe(201);
    expect(ok.body.reference).toMatch(/^SKY-[A-Z0-9]{6}$/);
    expect(ok.body.tickets.length).toBeGreaterThanOrEqual(1);
  });
});
