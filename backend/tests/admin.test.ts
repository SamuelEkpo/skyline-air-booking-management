import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY } from "../src/auth";

// Phase 3: /api/admin/* requires the admin key (see tests/phase3.test.ts
// for the 401 cases). These behaviour tests authenticate as admin.
const admin = (r: request.Test) => r.set("x-admin-key", ADMIN_API_KEY);

// Runs against the seeded test database (see the `pretest` script).
// Seed data includes a full route network and sample bookings.
function dateStr(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().slice(0, 10);
}

beforeEach(async () => {
  await prisma.payment.deleteMany(); // payments reference bookings (FK)
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.employee.deleteMany(); // Employee rows FK-reference users (seed creates one)
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

describe("airports directory", () => {
  it("GET /api/airports lists the served airports with cities", async () => {
    const res = await request(app).get("/api/airports");
    expect(res.status).toBe(200);
    const los = res.body.airports.find((a: { code: string }) => a.code === "LOS");
    expect(los).toBeTruthy();
    expect(los.city).toBe("Lagos");
    expect(res.body.airports.length).toBeGreaterThanOrEqual(10);
  });
});

describe("admin stats", () => {
  it("GET /api/admin/stats returns network totals and occupancy", async () => {
    const res = await admin(request(app).get("/api/admin/stats"));
    expect(res.status).toBe(200);
    expect(res.body.totals.flights).toBeGreaterThan(100);
    expect(res.body.totals.upcomingFlights).toBeGreaterThan(0);
    expect(res.body.occupancy.capacity).toBeGreaterThan(0);
    expect(res.body.occupancy.soldPercent).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(res.body.topRoutes)).toBe(true);
  });

  it("stats reflect a booking made through the API", async () => {
    const search = await request(app)
      .get("/api/flights/search")
      .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
    const flightId = search.body.outbound[0].id;
    await request(app)
      .post("/api/bookings")
      .send({
        flightId,
        seats: 2,
        passenger: { firstName: "Ngozi", lastName: "Admin", email: "ngozi@example.com" },
      });

    const res = await admin(request(app).get("/api/admin/stats"));
    expect(res.body.totals.bookings).toBe(1);
    expect(res.body.totals.seatsSold).toBe(2);
    expect(res.body.bookingsByStatus.CONFIRMED).toBe(1);
    expect(Number(res.body.totals.bookedRevenue)).toBeGreaterThan(0);
  });
});

describe("admin flights", () => {
  it("GET /api/admin/flights returns flights with aircraft and occupancy", async () => {
    const res = await admin(request(app).get("/api/admin/flights"));
    expect(res.status).toBe(200);
    expect(res.body.flights.length).toBeGreaterThan(100);
    const f = res.body.flights[0];
    expect(f.aircraft).toBeTruthy();
    expect(typeof f.seatsSold).toBe("number");
    expect(typeof f.occupancyPercent).toBe("number");
    expect(typeof f.bookingsCount).toBe("number");
  });
});

describe("admin bookings", () => {
  it("GET /api/admin/bookings lists recent bookings with a payment stub", async () => {
    const search = await request(app)
      .get("/api/flights/search")
      .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
    const created = await request(app)
      .post("/api/bookings")
      .send({
        flightId: search.body.outbound[0].id,
        seats: 1,
        passenger: { firstName: "Emeka", lastName: "List", email: "emeka@example.com" },
      });
    expect(created.status).toBe(201);
    // Payment is a stub: recorded, explicitly not collected.
    expect(created.body.payment).toBeTruthy();
    expect(created.body.payment.status).toBe("PENDING");
    expect(created.body.payment.provider).toBe("STUB");
    expect(created.body.payment.collected).toBe(false);

    const res = await admin(request(app).get("/api/admin/bookings"));
    expect(res.status).toBe(200);
    expect(res.body.bookings.length).toBe(1);
    expect(res.body.bookings[0].reference).toBe(created.body.reference);
    expect(res.body.bookings[0].passenger.email).toBe("emeka@example.com");
  });

  it("cancelling a booking cancels its payment stub too", async () => {
    const search = await request(app)
      .get("/api/flights/search")
      .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
    const created = await request(app)
      .post("/api/bookings")
      .send({
        flightId: search.body.outbound[0].id,
        seats: 1,
        passenger: { firstName: "Sade", lastName: "Void", email: "sade@example.com" },
      });
    const cancelled = await request(app).post(`/api/bookings/${created.body.reference}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.payment.status).toBe("CANCELLED");
  });
});
