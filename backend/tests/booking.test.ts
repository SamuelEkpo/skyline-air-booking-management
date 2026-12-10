import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";

// The test database is prepared by the `pretest` script
// (prisma db push --force-reset + seed against file:./test.db).
// Seed flights depart 7 days after the seed ran; compute the same dates here.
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

describe("health", () => {
  it("GET /health returns ok", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });
});

describe("flight search", () => {
  it("finds seeded LOS -> ABV flights on the seeded date", async () => {
    const res = await request(app)
      .get("/api/flights/search")
      .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
    expect(res.status).toBe(200);
    expect(res.body.outbound.length).toBeGreaterThanOrEqual(3);
    expect(res.body.outbound[0].origin).toBe("LOS");
    expect(res.body.outbound[0].destination).toBe("ABV");
  });

  it("returns empty for a route with no flights", async () => {
    const res = await request(app)
      .get("/api/flights/search")
      .query({ origin: "ABV", destination: "PHC", date: dateStr(7) });
    expect(res.status).toBe(200);
    expect(res.body.outbound).toEqual([]);
  });

  it("rejects missing search params with 400", async () => {
    const res = await request(app).get("/api/flights/search").query({ origin: "LOS" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_SEARCH_PARAMS");
  });
});

describe("booking flow", () => {
  async function firstFlightId(): Promise<string> {
    const res = await request(app)
      .get("/api/flights/search")
      .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
    return res.body.outbound[0].id;
  }

  it("creates a booking with a SKY-XXXXXX reference and decrements seats", async () => {
    const flightId = await firstFlightId();
    const res = await request(app)
      .post("/api/bookings")
      .send({
        flightId,
        seats: 2,
        passenger: { firstName: "Ada", lastName: "Example", email: "ada@example.com" },
      });
    expect(res.status).toBe(201);
    expect(res.body.reference).toMatch(/^SKY-[A-Z0-9]{6}$/);
    expect(res.body.status).toBe("CONFIRMED");
    expect(res.body.seats).toBe(2);

    const flightRes = await request(app).get(`/api/flights/${flightId}`);
    expect(flightRes.body.availableSeats).toBe(118);
  });

  it("retrieves a booking by reference", async () => {
    const flightId = await firstFlightId();
    const created = await request(app)
      .post("/api/bookings")
      .send({
        flightId,
        seats: 1,
        passenger: { firstName: "Ben", lastName: "Example", email: "ben@example.com" },
      });
    const res = await request(app).get(`/api/bookings/${created.body.reference}?lastName=Example`);
    expect(res.status).toBe(200);
    expect(res.body.reference).toBe(created.body.reference);
    expect(res.body.passenger.email).toBe("ben@example.com");
  });

  it("returns 404 for an unknown booking reference", async () => {
    const res = await request(app).get("/api/bookings/SKY-ZZZZZZ");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("BOOKING_NOT_FOUND");
  });

  it("cancels a booking, releases seats, and is idempotent", async () => {
    const flightId = await firstFlightId();
    const created = await request(app)
      .post("/api/bookings")
      .send({
        flightId,
        seats: 3,
        passenger: { firstName: "Chi", lastName: "Example", email: "chi@example.com" },
      });
    const ref = created.body.reference;

    const cancelled = await request(app).post(`/api/bookings/${ref}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("CANCELLED");

    const flightRes = await request(app).get(`/api/flights/${flightId}`);
    expect(flightRes.body.availableSeats).toBe(120);

    const again = await request(app).post(`/api/bookings/${ref}/cancel`);
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("CANCELLED");
    const flightRes2 = await request(app).get(`/api/flights/${flightId}`);
    expect(flightRes2.body.availableSeats).toBe(120);
  });

  it("rejects a booking for more seats than available", async () => {
    const flightId = await firstFlightId();
    const res = await request(app)
      .post("/api/bookings")
      .send({
        flightId,
        seats: 999,
        passenger: { firstName: "Dee", lastName: "Example", email: "dee@example.com" },
      });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INSUFFICIENT_SEATS");
  });
});
