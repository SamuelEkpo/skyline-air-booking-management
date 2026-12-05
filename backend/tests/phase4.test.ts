import "./phase4-env"; // must stay first: raises the booking rate limit before src/app loads
import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY } from "../src/auth";

// Phase 4 — reservation engine completion (roadmap §5 Phase 4):
// BookingPassengers with per-type pricing, cabin/fare classes, seat
// selection at booking, booking modification, duplicate detection.
// Fare policy under test (backend/src/reservations.ts): class
// multipliers ECONOMY 1 / PREMIUM_ECONOMY 1.4 / BUSINESS 2.2 /
// FIRST 3.5; passenger types ADULT 1 / CHILD 0.75 / INFANT 0.10
// (infants hold no seat); cabin layout shares FIRST 4% / BUSINESS 12%
// / PREMIUM_ECONOMY 16% / ECONOMY remainder, zones front to back.

function dateStr(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().slice(0, 10);
}

function at(daysFromNow: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, minute, 0, 0);
  return d;
}

const admin = (r: request.Test) => r.set("x-admin-key", ADMIN_API_KEY);

beforeEach(async () => {
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  // Employee profiles (left by other suites / the seed fixture) hold
  // FK references to users, so they must go before the user wipe.
  await prisma.crewAssignment.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

async function searchOutbound(): Promise<any[]> {
  const res = await request(app)
    .get("/api/flights/search")
    .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
  expect(res.status).toBe(200);
  return res.body.outbound;
}

// A small custom flight with a known cabin layout. totalSeats 25 →
// FIRST 1 (seat 1A), BUSINESS 3 (1B–1D), PREMIUM_ECONOMY 4 (1E–2B),
// ECONOMY 17 (2C onwards). totalSeats 60 → FIRST 2 (1A–1B),
// BUSINESS 7 (1C–2C), PREMIUM_ECONOMY 10, ECONOMY 41 (from index 19 =
// seat 4B).
let flightSeq = 700;
async function createSmallFlight(totalSeats: number, price = 50000): Promise<any> {
  flightSeq += 1;
  const res = await admin(request(app).post("/api/admin/flights")).send({
    flightNumber: `SA${flightSeq}`,
    airline: "Skyline Air",
    origin: "LOS",
    destination: "ABV",
    // Phase 5: departs tomorrow at 08:00 so the flight sits inside
    // the production check-in window (opens 48h before departure)
    // for this suite's check-in tests.
    departureAt: at(1, 8).toISOString(),
    arrivalAt: at(1, 9, 10).toISOString(),
    price,
    currency: "NGN",
    totalSeats,
  });
  expect(res.status).toBe(201);
  return res.body;
}

const booker = (email: string, firstName = "Book", lastName = "Er") => ({
  firstName,
  lastName,
  email,
});

function seatIndexOf(label: string): number {
  const row = parseInt(label, 10);
  return (row - 1) * 6 + "ABCDEF".indexOf(label.slice(-1));
}

describe("fare classes in search and seat map", () => {
  it("search results carry fareClasses with policy pricing and capacities summing to totalSeats", async () => {
    const [flight] = await searchOutbound();
    expect(Array.isArray(flight.fareClasses)).toBe(true);
    expect(flight.fareClasses.map((c: any) => c.fareClass)).toEqual([
      "ECONOMY",
      "PREMIUM_ECONOMY",
      "BUSINESS",
      "FIRST",
    ]);
    const byClass = Object.fromEntries(flight.fareClasses.map((c: any) => [c.fareClass, c]));
    expect(byClass.ECONOMY.price).toBe(flight.price);
    expect(Number(byClass.BUSINESS.price)).toBeCloseTo(Number(flight.price) * 2.2, 2);
    expect(Number(byClass.FIRST.price)).toBeCloseTo(Number(flight.price) * 3.5, 2);
    const capSum = flight.fareClasses.reduce((s: number, c: any) => s + c.capacity, 0);
    expect(capSum).toBe(flight.totalSeats);
    // No bookings yet: economy availability is its full class capacity
    // (below the flight-level 120 the test reset leaves available).
    expect(byClass.ECONOMY.available).toBe(byClass.ECONOMY.capacity);
  });

  it("GET /api/flights/:id/seats returns the full map, zones and the policy verbatim", async () => {
    const flight = await createSmallFlight(25);
    const res = await request(app).get(`/api/flights/${flight.id}/seats`);
    expect(res.status).toBe(200);
    expect(res.body.seats).toHaveLength(25);
    expect(res.body.seats[0]).toEqual({ seat: "1A", fareClass: "FIRST", status: "AVAILABLE" });
    expect(res.body.seats[1].fareClass).toBe("BUSINESS");
    expect(res.body.seats[4].fareClass).toBe("PREMIUM_ECONOMY");
    expect(res.body.seats[8].fareClass).toBe("ECONOMY");
    expect(res.body.policy.classMultipliers).toEqual({
      ECONOMY: 1,
      PREMIUM_ECONOMY: 1.4,
      BUSINESS: 2.2,
      FIRST: 3.5,
    });
    expect(res.body.policy.passengerTypeMultipliers.CHILD).toBe(0.75);
    expect(res.body.policy.passengerTypeMultipliers.INFANT).toBe(0.1);

    const missing = await request(app).get("/api/flights/nope/seats");
    expect(missing.status).toBe(404);
  });
});

describe("class pricing and multi-passenger bookings", () => {
  it("prices a BUSINESS booking at the class multiplier, per traveller", async () => {
    const [flight] = await searchOutbound();
    const res = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        fareClass: "BUSINESS",
        passenger: booker("biz@example.com"),
        passengers: [{ firstName: "Biz", lastName: "Traveller", type: "ADULT" }],
      });
    expect(res.status).toBe(201);
    expect(res.body.fareClass).toBe("BUSINESS");
    const expected = Math.round(Number(flight.price) * 2.2 * 100) / 100;
    expect(Number(res.body.totalAmount)).toBeCloseTo(expected, 2);
    expect(res.body.passengers).toHaveLength(1);
    expect(Number(res.body.passengers[0].fareAmount)).toBeCloseTo(expected, 2);
    expect(res.body.passengers[0].fareClass).toBe("BUSINESS");
    expect(res.body.payment.collected).toBe(false);
  });

  it("prices adults/children/infants by type; infants hold no seat", async () => {
    const [flight] = await searchOutbound();
    const before = (await request(app).get(`/api/flights/${flight.id}`)).body.availableSeats;
    const res = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("family@example.com"),
        passengers: [
          { firstName: "Mum", lastName: "Family", type: "ADULT" },
          { firstName: "Kid", lastName: "Family", type: "CHILD" },
          { firstName: "Baby", lastName: "Family", type: "INFANT" },
        ],
      });
    expect(res.status).toBe(201);
    const price = Number(flight.price);
    const expected = Math.round(price * (1 + 0.75 + 0.1) * 100) / 100;
    expect(Number(res.body.totalAmount)).toBeCloseTo(expected, 2);
    expect(res.body.seats).toBe(2); // adult + child; the infant holds no seat
    expect(res.body.passengers.map((p: any) => p.type)).toEqual(["ADULT", "CHILD", "INFANT"]);
    expect(Number(res.body.passengers[1].fareAmount)).toBeCloseTo(Math.round(price * 0.75 * 100) / 100, 2);
    expect(Number(res.body.passengers[2].fareAmount)).toBeCloseTo(Math.round(price * 0.1 * 100) / 100, 2);

    const after = (await request(app).get(`/api/flights/${flight.id}`)).body.availableSeats;
    expect(after).toBe(before - 2);
  });

  it("rejects an infant-only booking, too many infants, and unnamed travellers", async () => {
    const [flight] = await searchOutbound();
    const infantOnly = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("v1@example.com"),
        passengers: [{ firstName: "Baby", lastName: "Solo", type: "INFANT" }],
      });
    expect(infantOnly.status).toBe(400);
    expect(infantOnly.body.error.code).toBe("VALIDATION_ERROR");

    const tooManyInfants = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("v2@example.com"),
        passengers: [
          { firstName: "One", lastName: "Adult", type: "ADULT" },
          { firstName: "Baby", lastName: "One", type: "INFANT" },
          { firstName: "Baby", lastName: "Two", type: "INFANT" },
        ],
      });
    expect(tooManyInfants.status).toBe(400);

    const unnamed = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("v3@example.com"),
        passengers: [{ firstName: "", lastName: "Nobody", type: "ADULT" }],
      });
    expect(unnamed.status).toBe(400);
  });

  it("refuses to oversell a cabin class even when the flight still has seats", async () => {
    const flight = await createSmallFlight(25); // FIRST capacity: 1
    const first = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        fareClass: "FIRST",
        passenger: booker("first1@example.com"),
        passengers: [{ firstName: "First", lastName: "One", type: "ADULT" }],
      });
    expect(first.status).toBe(201);

    const second = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        fareClass: "FIRST",
        passenger: booker("first2@example.com"),
        passengers: [{ firstName: "First", lastName: "Two", type: "ADULT" }],
      });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("CLASS_UNAVAILABLE");

    // Economy on the same flight is unaffected.
    const economy = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("eco@example.com"),
        passengers: [{ firstName: "Eco", lastName: "Nomist", type: "ADULT" }],
      });
    expect(economy.status).toBe(201);
  });

  it("legacy { seats } bookings still work and record a single lead traveller row", async () => {
    const [flight] = await searchOutbound();
    const res = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        seats: 2,
        passenger: { firstName: "Legacy", lastName: "Client", email: "legacy@example.com" },
      });
    expect(res.status).toBe(201);
    expect(res.body.fareClass).toBe("ECONOMY");
    expect(res.body.passengers).toHaveLength(1);
    expect(res.body.passengers[0].type).toBe("ADULT");
    expect(res.body.passengers[0].fareAmount).toBe(res.body.totalAmount);
  });
});

describe("seat selection at booking", () => {
  it("reserves the picked seat, shows it TAKEN on the map, and refuses it for the next booking", async () => {
    const flight = await createSmallFlight(60); // ECONOMY zone starts at index 19 = seat 4B
    const res = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("picker@example.com"),
        passengers: [{ firstName: "Seat", lastName: "Picker", type: "ADULT", seat: "4B" }],
      });
    expect(res.status).toBe(201);
    expect(res.body.passengers[0].seat).toBe("4B");

    const map = await request(app).get(`/api/flights/${flight.id}/seats`);
    expect(map.body.seats.find((s: any) => s.seat === "4B").status).toBe("TAKEN");

    const clash = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("picker2@example.com"),
        passengers: [{ firstName: "Late", lastName: "Picker", type: "ADULT", seat: "4B" }],
      });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("SEAT_TAKEN");
  });

  it("rejects a seat outside the booked cabin and a seat that does not exist", async () => {
    const flight = await createSmallFlight(60); // 1A is FIRST on this layout
    const wrongClass = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        fareClass: "ECONOMY",
        passenger: booker("wrong@example.com"),
        passengers: [{ firstName: "Wrong", lastName: "Cabin", type: "ADULT", seat: "1A" }],
      });
    expect(wrongClass.status).toBe(400);
    expect(wrongClass.body.error.code).toBe("VALIDATION_ERROR");

    const noSeat = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("ghost@example.com"),
        passengers: [{ firstName: "Ghost", lastName: "Seat", type: "ADULT", seat: "99F" }],
      });
    expect(noSeat.status).toBe(400);
  });

  it("two concurrent requests for the same last FIRST seat: exactly one succeeds", async () => {
    const flight = await createSmallFlight(25); // FIRST = seat 1A only
    const mk = (email: string, name: string) =>
      request(app)
        .post("/api/bookings")
        .send({
          flightId: flight.id,
          fareClass: "FIRST",
          passenger: booker(email),
          passengers: [{ firstName: name, lastName: "Racer", type: "ADULT", seat: "1A" }],
        });
    const [a, b] = await Promise.all([mk("race1@example.com", "Racer One"), mk("race2@example.com", "Racer Two")]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it("cancelling a booking releases its seat for someone else", async () => {
    const flight = await createSmallFlight(60);
    const first = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("holder@example.com"),
        passengers: [{ firstName: "Hold", lastName: "Er", type: "ADULT", seat: "4B" }],
      });
    expect(first.status).toBe(201);
    const cancelled = await request(app).post(`/api/bookings/${first.body.reference}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.passengers[0].seat).toBeNull();

    const map = await request(app).get(`/api/flights/${flight.id}/seats`);
    expect(map.body.seats.find((s: any) => s.seat === "4B").status).toBe("AVAILABLE");

    const rebooked = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("taker@example.com"),
        passengers: [{ firstName: "Take", lastName: "Er", type: "ADULT", seat: "4B" }],
      });
    expect(rebooked.status).toBe(201);
  });
});

// Completion pass (2026-12-05): check-in is payment-gated — the
// booking's newest payment must be PAID. Flip the payment row to
// simulate a verified provider payment (real paths are Phase 6's).
async function markPaid(reference: string) {
  const booking = await prisma.booking.findUnique({ where: { reference } });
  await prisma.payment.updateMany({
    where: { bookingId: booking!.id },
    data: { status: "PAID", paidAt: new Date() },
  });
}

describe("check-in with Phase 4 seats", () => {
  it("check-in keeps the seat selected at booking", async () => {
    const flight = await createSmallFlight(60);
    const created = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("keep@example.com"),
        passengers: [{ firstName: "Keep", lastName: "Seat", type: "ADULT", seat: "4C" }],
      });
    expect(created.status).toBe(201);
    await markPaid(created.body.reference);
    const checked = await request(app).post(`/api/bookings/${created.body.reference}/check-in`);
    expect(checked.status).toBe(200);
    expect(checked.body.checkIn.seat).toBe("4C");
    expect(checked.body.passengers[0].seat).toBe("4C");
  });

  it("check-in assigns an unseated traveller a seat inside their booked class", async () => {
    const flight = await createSmallFlight(60); // BUSINESS zone = indices 2..8
    const created = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        fareClass: "BUSINESS",
        passenger: booker("biz2@example.com"),
        passengers: [{ firstName: "Biz", lastName: "Two", type: "ADULT" }],
      });
    expect(created.status).toBe(201);
    await markPaid(created.body.reference);
    const checked = await request(app).post(`/api/bookings/${created.body.reference}/check-in`);
    expect(checked.status).toBe(200);
    const idx = seatIndexOf(checked.body.checkIn.seat);
    expect(idx).toBeGreaterThanOrEqual(2);
    expect(idx).toBeLessThanOrEqual(8);
  });
});

describe("duplicate booking detection", () => {
  it("blocks the same booker + traveller + flight, names the original, and allows an explicit override", async () => {
    const [flight] = await searchOutbound();
    const payload = {
      flightId: flight.id,
      passenger: booker("dup@example.com", "Dupe", "Booker"),
      passengers: [{ firstName: "Dupe", lastName: "Booker", type: "ADULT" }],
    };
    const first = await request(app).post("/api/bookings").send(payload);
    expect(first.status).toBe(201);

    const dupe = await request(app).post("/api/bookings").send(payload);
    expect(dupe.status).toBe(409);
    expect(dupe.body.error.code).toBe("DUPLICATE_BOOKING");
    expect(dupe.body.error.duplicateOf).toBe(first.body.reference);

    const override = await request(app)
      .post("/api/bookings")
      .send({ ...payload, allowDuplicate: true });
    expect(override.status).toBe(201);

    // Same booker, different traveller on the same flight is fine.
    const other = await request(app)
      .post("/api/bookings")
      .send({
        flightId: flight.id,
        passenger: booker("dup@example.com", "Dupe", "Booker"),
        passengers: [{ firstName: "Someone", lastName: "Else", type: "ADULT" }],
      });
    expect(other.status).toBe(201);
  });
});

describe("booking modification", () => {
  async function bookOn(flightId: string, email: string, extra: Record<string, unknown> = {}) {
    const res = await request(app)
      .post("/api/bookings")
      .send({
        flightId,
        passenger: booker(email),
        passengers: [{ firstName: "Mod", lastName: "Ifier", type: "ADULT" }],
        ...extra,
      });
    expect(res.status).toBe(201);
    return res.body;
  }

  it("moves a booking to another flight, restores the old seats, re-prices and audit-logs", async () => {
    const outbound = await searchOutbound();
    const a = outbound[0];
    const b = outbound[1];
    const booking = await bookOn(a.id, "mod1@example.com");
    const aBefore = (await request(app).get(`/api/flights/${a.id}`)).body.availableSeats;

    const res = await request(app)
      .post(`/api/bookings/${booking.reference}/modify`)
      .send({ flightId: b.id });
    expect(res.status).toBe(200);
    expect(res.body.flight.id).toBe(b.id);
    expect(Number(res.body.totalAmount)).toBeCloseTo(Number(b.price), 2);
    expect(Number(res.body.modification.fareDifference)).toBeCloseTo(Number(b.price) - Number(a.price), 2);
    expect(res.body.modification.seatsReleased).toBe(true);
    expect(res.body.payment.collected).toBe(false);
    expect(Number(res.body.payment.amount)).toBeCloseTo(Number(b.price), 2);

    const aAfter = (await request(app).get(`/api/flights/${a.id}`)).body.availableSeats;
    expect(aAfter).toBe(aBefore + 1);

    const logs = await prisma.auditLog.findMany({ where: { action: "bookings.modify" } });
    const mine = logs.find((l) => (l.metadata ? JSON.parse(l.metadata).reference : null) === booking.reference);
    expect(mine).toBeTruthy();
  });

  it("re-prices on a class change and rejects a no-op change", async () => {
    const outbound = await searchOutbound();
    const a = outbound[0];
    const b = outbound[1];
    const booking = await bookOn(a.id, "mod2@example.com");

    const noop = await request(app)
      .post(`/api/bookings/${booking.reference}/modify`)
      .send({ flightId: a.id });
    expect(noop.status).toBe(400);
    expect(noop.body.error.code).toBe("NO_CHANGE");

    const upgraded = await request(app)
      .post(`/api/bookings/${booking.reference}/modify`)
      .send({ flightId: b.id, fareClass: "BUSINESS" });
    expect(upgraded.status).toBe(200);
    expect(upgraded.body.fareClass).toBe("BUSINESS");
    expect(Number(upgraded.body.totalAmount)).toBeCloseTo(Math.round(Number(b.price) * 2.2 * 100) / 100, 2);
  });

  it("releases the old seat holds so the seat can be booked again on the old flight", async () => {
    const flight = await createSmallFlight(60);
    const outbound = await searchOutbound();
    const booking = await bookOn(flight.id, "mod3@example.com", {
      passengers: [{ firstName: "Mod", lastName: "Ifier", type: "ADULT", seat: "4B" }],
    });
    // bookOn's default passengers were overridden above; the booking holds 4B.
    expect(booking.passengers[0].seat).toBe("4B");

    const moved = await request(app)
      .post(`/api/bookings/${booking.reference}/modify`)
      .send({ flightId: outbound[0].id });
    expect(moved.status).toBe(200);
    expect(moved.body.passengers[0].seat).toBeNull();

    const map = await request(app).get(`/api/flights/${flight.id}/seats`);
    expect(map.body.seats.find((s: any) => s.seat === "4B").status).toBe("AVAILABLE");
  });

  it("can re-pick seats on the new flight via seatAssignments", async () => {
    const outbound = await searchOutbound();
    const target = await createSmallFlight(60);
    const booking = await bookOn(outbound[0].id, "mod4@example.com");
    const res = await request(app)
      .post(`/api/bookings/${booking.reference}/modify`)
      .send({ flightId: target.id, seatAssignments: ["4B"] });
    expect(res.status).toBe(200);
    expect(res.body.passengers[0].seat).toBe("4B");
    const map = await request(app).get(`/api/flights/${target.id}/seats`);
    expect(map.body.seats.find((s: any) => s.seat === "4B").status).toBe("TAKEN");
  });

  it("refuses to modify cancelled or checked-in bookings", async () => {
    const outbound = await searchOutbound();
    const a = outbound[0];
    const b = outbound[1];

    const cancelledBooking = await bookOn(a.id, "mod5@example.com");
    await request(app).post(`/api/bookings/${cancelledBooking.reference}/cancel`);
    const modCancelled = await request(app)
      .post(`/api/bookings/${cancelledBooking.reference}/modify`)
      .send({ flightId: b.id });
    expect(modCancelled.status).toBe(409);
    expect(modCancelled.body.error.code).toBe("NOT_MODIFIABLE");

    // Phase 5: the checked-in leg books a flight inside the
    // production check-in window (createSmallFlight departs tomorrow);
    // the seeded +7d flight is outside it now.
    const soon = await createSmallFlight(60);
    const checkedBooking = await bookOn(soon.id, "mod6@example.com");
    await markPaid(checkedBooking.reference);
    const checkedIn = await request(app).post(`/api/bookings/${checkedBooking.reference}/check-in`);
    expect(checkedIn.status).toBe(200);
    expect(checkedIn.body.status).toBe("CHECKED_IN");
    const modChecked = await request(app)
      .post(`/api/bookings/${checkedBooking.reference}/modify`)
      .send({ flightId: b.id });
    expect(modChecked.status).toBe(409);
    expect(modChecked.body.error.code).toBe("NOT_MODIFIABLE");
  });
});
