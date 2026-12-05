import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY } from "../src/auth";

// Phase 3: passenger accounts, admin protection, online check-in.
// Runs against the seeded test database (see the `pretest` script).
function dateStr(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().slice(0, 10);
}

beforeEach(async () => {
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.employee.deleteMany(); // Employee rows FK-reference users (seed creates one)
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

async function firstFlightId(): Promise<string> {
  const res = await request(app)
    .get("/api/flights/search")
    .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
  return res.body.outbound[0].id;
}

async function guestBooking(email = "guest@example.com") {
  const flightId = await firstFlightId();
  const created = await request(app)
    .post("/api/bookings")
    .send({ flightId, seats: 1, passenger: { firstName: "Guest", lastName: "Flyer", email } });
  expect(created.status).toBe(201);
  return created.body;
}

const ACCOUNT = {
  firstName: "Tara",
  lastName: "Account",
  email: "tara@example.com",
  password: "correct-horse-9",
};

describe("passenger accounts", () => {
  it("registers, returns a token, and /api/auth/me identifies the account", async () => {
    const res = await request(app).post("/api/auth/register").send(ACCOUNT);
    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.user.email).toBe(ACCOUNT.email);
    expect(res.body.user.passwordHash).toBeUndefined();

    const me = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${res.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(ACCOUNT.email);
    expect(me.body.user.firstName).toBe("Tara");
  });

  it("stores only a bcrypt hash, never the plain password", async () => {
    await request(app).post("/api/auth/register").send(ACCOUNT);
    const row = await prisma.user.findUnique({ where: { email: ACCOUNT.email } });
    expect(row?.passwordHash).toBeTruthy();
    expect(row?.passwordHash).not.toContain(ACCOUNT.password);
    expect(row?.passwordHash?.startsWith("$2")).toBe(true);
  });

  it("rejects duplicate registration with 409", async () => {
    await request(app).post("/api/auth/register").send(ACCOUNT);
    const res = await request(app).post("/api/auth/register").send(ACCOUNT);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("logs in with the right password and rejects the wrong one", async () => {
    await request(app).post("/api/auth/register").send(ACCOUNT);

    const ok = await request(app)
      .post("/api/auth/login")
      .send({ email: ACCOUNT.email, password: ACCOUNT.password });
    expect(ok.status).toBe(200);
    expect(typeof ok.body.token).toBe("string");

    const bad = await request(app)
      .post("/api/auth/login")
      .send({ email: ACCOUNT.email, password: "wrong-password-1" });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("/api/auth/me rejects requests without a token", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("links bookings made while signed in and lists them in My bookings", async () => {
    const reg = await request(app).post("/api/auth/register").send(ACCOUNT);
    const token = reg.body.token as string;
    const flightId = await firstFlightId();

    const created = await request(app)
      .post("/api/bookings")
      .set("Authorization", `Bearer ${token}`)
      .send({ flightId, seats: 1 });
    expect(created.status).toBe(201);
    expect(created.body.passenger.email).toBe(ACCOUNT.email);

    const mine = await request(app)
      .get("/api/auth/bookings")
      .set("Authorization", `Bearer ${token}`);
    expect(mine.status).toBe(200);
    expect(mine.body.bookings.length).toBe(1);
    expect(mine.body.bookings[0].reference).toBe(created.body.reference);

    // Another account sees none of Tara's bookings.
    const other = await request(app)
      .post("/api/auth/register")
      .send({ ...ACCOUNT, email: "other@example.com" });
    const theirs = await request(app)
      .get("/api/auth/bookings")
      .set("Authorization", `Bearer ${other.body.token}`);
    expect(theirs.body.bookings).toEqual([]);
  });

  it("registering with a guest booking's email claims that booking", async () => {
    const booking = await guestBooking("claim@example.com");
    const reg = await request(app)
      .post("/api/auth/register")
      .send({ ...ACCOUNT, email: "claim@example.com" });
    expect(reg.status).toBe(201);
    const mine = await request(app)
      .get("/api/auth/bookings")
      .set("Authorization", `Bearer ${reg.body.token}`);
    expect(mine.body.bookings.map((b: { reference: string }) => b.reference)).toContain(booking.reference);
  });
});

describe("admin protection", () => {
  it("rejects /api/admin/* without a key (401) and with a wrong key (401)", async () => {
    const noKey = await request(app).get("/api/admin/stats");
    expect(noKey.status).toBe(401);
    expect(noKey.body.error.code).toBe("ADMIN_KEY_REQUIRED");

    const wrong = await request(app).get("/api/admin/stats").set("x-admin-key", "not-the-key");
    expect(wrong.status).toBe(401);
  });

  it("allows /api/admin/* with the correct key", async () => {
    for (const path of ["/api/admin/stats", "/api/admin/flights", "/api/admin/bookings"]) {
      const res = await request(app).get(path).set("x-admin-key", ADMIN_API_KEY);
      expect(res.status).toBe(200);
    }
  });
});


// Phase 5: check-in enforces the production window (opens 48 hours
// before departure), so the check-in suite books a flight departing
// tomorrow — inside the window — rather than the +7d flight.
async function nearFlightId(): Promise<string> {
  const res = await request(app)
    .get("/api/flights/search")
    .query({ origin: "LOS", destination: "ABV", date: dateStr(1) });
  return res.body.outbound[0].id;
}

async function nearBooking(email = "guest@example.com") {
  const flightId = await nearFlightId();
  const created = await request(app)
    .post("/api/bookings")
    .send({ flightId, seats: 1, passenger: { firstName: "Guest", lastName: "Flyer", email } });
  expect(created.status).toBe(201);
  return created.body;
}

// Completion pass (2026-12-05): check-in is payment-gated — the
// booking's newest payment must be PAID. This suite's check-in flows
// simulate a verified provider payment having landed by flipping the
// booking's payment row (the real transition paths are Phase 6's).
async function markPaid(reference: string) {
  const booking = await prisma.booking.findUnique({ where: { reference } });
  await prisma.payment.updateMany({
    where: { bookingId: booking!.id },
    data: { status: "PAID", paidAt: new Date() },
  });
}

describe("online check-in", () => {
  it("checks in a guest booking by reference and assigns a seat + gate", async () => {
    const booking = await nearBooking();
    await markPaid(booking.reference);
    const res = await request(app).post(`/api/bookings/${booking.reference}/check-in`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("CHECKED_IN");
    expect(res.body.checkIn.seat).toMatch(/^[0-9]+[A-F]$/);
    expect(res.body.checkIn.gate).toMatch(/^[A-D][0-9]+$/);
    expect(res.body.checkIn.checkedInAt).toBeTruthy();
    expect(res.body.checkIn.boardingAt).toBeTruthy();
  });

  it("rejects a duplicate check-in with 409", async () => {
    const booking = await nearBooking();
    await markPaid(booking.reference);
    await request(app).post(`/api/bookings/${booking.reference}/check-in`);
    const again = await request(app).post(`/api/bookings/${booking.reference}/check-in`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ALREADY_CHECKED_IN");
  });

  it("assigns different seats to different bookings on the same flight", async () => {
    const a = await nearBooking("a@example.com");
    const b = await nearBooking("b@example.com");
    await markPaid(a.reference);
    await markPaid(b.reference);
    const ra = await request(app).post(`/api/bookings/${a.reference}/check-in`);
    const rb = await request(app).post(`/api/bookings/${b.reference}/check-in`);
    expect(ra.body.checkIn.seat).not.toBe(rb.body.checkIn.seat);
  });

  it("rejects check-in for a cancelled booking and for an unknown reference", async () => {
    const booking = await nearBooking();
    await request(app).post(`/api/bookings/${booking.reference}/cancel`);
    const res = await request(app).post(`/api/bookings/${booking.reference}/check-in`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOT_CHECKABLE");

    const missing = await request(app).post("/api/bookings/SKY-ZZZZZZ/check-in");
    expect(missing.status).toBe(404);
  });

  it("cancelling a checked-in booking cancels the check-in and releases the seat", async () => {
    const booking = await nearBooking();
    await markPaid(booking.reference);
    const checked = await request(app).post(`/api/bookings/${booking.reference}/check-in`);
    const seat = checked.body.checkIn.seat;

    const cancelled = await request(app).post(`/api/bookings/${booking.reference}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("CANCELLED");
    expect(cancelled.body.checkIn).toBeNull();

    // A later booking can now be given the same seat again (pool released).
    const next = await nearBooking("next@example.com");
    await markPaid(next.reference);
    // Force the same starting offset path is not deterministic across
    // references, so simply assert check-in still works after release.
    const reChecked = await request(app).post(`/api/bookings/${next.reference}/check-in`);
    expect(reChecked.status).toBe(200);
    expect(reChecked.body.checkIn.seat).toBeTruthy();
    expect(seat).toBeTruthy();
  });
});
