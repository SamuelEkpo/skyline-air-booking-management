import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";

// Phase 1 close-out hardening (spec §7): helmet secure headers and
// rate limiting — strict on /api/auth/login, a limit on booking
// creation. Defaults: login 20 / 15 min / IP, bookings 30 / 15 min / IP
// (env-tunable via AUTH_LOGIN_RATE_LIMIT_MAX / BOOKING_RATE_LIMIT_MAX).

beforeEach(async () => {
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.employee.deleteMany(); // Employee rows FK-reference users (seed creates one)
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

function dateStr(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().slice(0, 10);
}

describe("secure headers (helmet)", () => {
  it("sets standard security headers and does not advertise Express", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBeTruthy();
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("keeps CORS working for the frontend (access-control-allow-origin present)", async () => {
    const res = await request(app).get("/api/airports").set("Origin", "http://localhost:3000");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
  });
});

describe("login rate limiting", () => {
  it("returns the standard 429 envelope after the login limit is exceeded", async () => {
    let lastStatus = 0;
    let saw429 = false;
    // Default limit is 20 per 15 minutes; 30 attempts must trip it.
    for (let i = 0; i < 30; i++) {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: "nobody@example.com", password: "wrong-password" });
      lastStatus = res.status;
      if (res.status === 429) {
        saw429 = true;
        expect(res.body.error.code).toBe("RATE_LIMITED");
      } else {
        expect(res.status).toBe(401);
      }
    }
    expect(saw429).toBe(true);
    expect(lastStatus).toBe(429);
  });
});

describe("booking creation rate limiting", () => {
  // 31 sequential booking creations; Phase 4 made creation do more
  // work (class inventory, duplicate detection), so the loop needs
  // more than the default 5s test timeout. The assertion is unchanged.
  it("returns 429 after the booking-creation limit is exceeded", { timeout: 60000 }, async () => {
    const search = await request(app)
      .get("/api/flights/search")
      .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
    const flightId = search.body.outbound[0].id;

    // Default limit is 30 per 15 minutes; the 31st creation must trip it.
    let lastStatus = 0;
    for (let i = 0; i < 31; i++) {
      const res = await request(app)
        .post("/api/bookings")
        .send({
          flightId,
          seats: 1,
          passenger: { firstName: "Rate", lastName: `Tester${i}`, email: `rate${i}@example.com` },
        });
      lastStatus = res.status;
      if (i < 30) expect(res.status).toBe(201);
    }
    expect(lastStatus).toBe(429);
  });
});
