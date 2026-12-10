import type { UserRole } from "@prisma/client";
import "./phase4-env"; // must stay first: raises the booking rate limit before src/app loads
import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY, hashPassword, issueToken, userJson } from "../src/auth";

// Phase 5 — passenger services / ticketing (roadmap §5 Phase 5):
// Ticket per BookingPassenger with a unique number and honest
// payment-state validity, PDF e-tickets, per-passenger check-in with
// BoardingPass records carrying signed QR payloads, staff boarding
// validation with duplicate prevention, the production check-in
// window (48h → 60m), and the passenger-portal profile update.
//
// Note on the roadmap's "email mocked-delivery test": ticket email
// delivery depends on the email provider, which roadmap §6 leaves as
// an open decision and no provider is configured in this build — so
// nothing here claims an email was sent. Tickets are delivered by
// download (PDF endpoint + wallet views); the notification engine is
// Phase 7.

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
  await prisma.boardingPass.deleteMany();
  await prisma.ticket.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.crewAssignment.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

let flightSeq = 900;
async function createFlight(opts: { daysFromNow?: number; totalSeats?: number; price?: number } = {}): Promise<any> {
  flightSeq += 1;
  const days = opts.daysFromNow ?? 1;
  const res = await admin(request(app).post("/api/admin/flights")).send({
    flightNumber: `SA${flightSeq}`,
    airline: "Skyline Air",
    origin: "LOS",
    destination: "ABV",
    departureAt: at(days, 8).toISOString(),
    arrivalAt: at(days, 9, 10).toISOString(),
    price: opts.price ?? 50000,
    currency: "NGN",
    totalSeats: opts.totalSeats ?? 60,
  });
  expect(res.status).toBe(201);
  return res.body;
}

const ADULT = { firstName: "Ada", lastName: "Lovelace", type: "ADULT" };
const CHILD = { firstName: "Chidi", lastName: "Lovelace", type: "CHILD" };
const INFANT = { firstName: "Ife", lastName: "Lovelace", type: "INFANT" };

let bookSeq = 0;
async function book(flightId: string, passengers: any[], fareClass = "ECONOMY"): Promise<any> {
  bookSeq += 1;
  const res = await request(app)
    .post("/api/bookings")
    .send({
      flightId,
      fareClass,
      passenger: { firstName: "Book", lastName: "Er", email: `p5-booker-${bookSeq}@example.com` },
      passengers,
    });
  expect(res.status).toBe(201);
  return res.body;
}

// Completion pass (2026-12-05): check-in and boarding-pass serving
// are payment-gated — the booking's newest payment must be PAID.
// Flip the payment row to simulate a verified provider payment
// having landed (the real transition paths are covered in Phase 6).
async function markPaid(reference: string) {
  const booking = await prisma.booking.findUnique({ where: { reference } });
  await prisma.payment.updateMany({
    where: { bookingId: booking!.id },
    data: { status: "PAID", paidAt: new Date() },
  });
}

async function markRefunded(reference: string) {
  const booking = await prisma.booking.findUnique({ where: { reference } });
  await prisma.payment.updateMany({
    where: { bookingId: booking!.id },
    data: { status: "REFUNDED" },
  });
}

let roleSeq = 0;
async function tokenForRole(role: string): Promise<string> {
  roleSeq += 1;
  const user = await prisma.user.create({
    data: {
      firstName: "Role",
      lastName: role,
      email: `p5-role-${roleSeq}@example.com`,
      role: role as UserRole,
      passwordHash: await hashPassword("password123"),
    },
  });
  return issueToken(userJson(user));
}

describe("ticketing (Module E)", () => {
  it("issues one ticket per traveller when the booking is confirmed, with spec content and honest stub validity", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT, CHILD, INFANT]);

    expect(booking.tickets).toHaveLength(3);
    const numbers = booking.tickets.map((t: any) => t.ticketNumber);
    for (const n of numbers) expect(n).toMatch(/^TKT-[A-Z0-9]{8}$/);
    expect(new Set(numbers).size).toBe(3);

    const adult = booking.tickets.find((t: any) => t.passenger.type === "ADULT");
    expect(adult.status).toBe("ISSUED");
    expect(adult.bookingReference).toBe(booking.reference);
    expect(adult.passenger.firstName).toBe("Ada");
    expect(adult.flight.flightNumber).toBe(flight.flightNumber);
    expect(adult.flight.origin).toBe("LOS");
    expect(adult.flight.destination).toBe("ABV");
    expect(adult.fareClass).toBe("ECONOMY");
    expect(Number(adult.fare.amount)).toBeCloseTo(50000, 2);
    expect(adult.fare.currency).toBe("NGN");

    // Honest payment state: the stub collected nothing, so the
    // ticket must NOT claim to be valid for travel.
    expect(adult.payment.status).toBe("PENDING");
    expect(adult.payment.provider).toBe("STUB");
    expect(adult.payment.collected).toBe(false);
    expect(adult.validForTravel).toBe(false);
    expect(adult.validityNote).toMatch(/not been collected/i);

    // Per-traveller fares follow the Phase 4 policy onto the tickets.
    const child = booking.tickets.find((t: any) => t.passenger.type === "CHILD");
    expect(Number(child.fare.amount)).toBeCloseTo(37500, 2);
  });

  it("issues exactly one ticket carrying the whole fare for a legacy-shape booking", async () => {
    const flight = await createFlight();
    const res = await request(app)
      .post("/api/bookings")
      .send({ flightId: flight.id, seats: 2, passenger: { firstName: "Leg", lastName: "Ace", email: "p5-legacy@example.com" } });
    expect(res.status).toBe(201);
    expect(res.body.tickets).toHaveLength(1);
    expect(Number(res.body.tickets[0].fare.amount)).toBeCloseTo(Number(res.body.totalAmount), 2);
  });

  it("keeps ticket numbers unique across many bookings", async () => {
    const flight = await createFlight();
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const b = await book(flight.id, [ADULT, CHILD]);
      for (const t of b.tickets) {
        expect(seen.has(t.ticketNumber)).toBe(false);
        seen.add(t.ticketNumber);
      }
    }
    expect(seen.size).toBe(10);
  });

  it("serves tickets by booking reference and by ticket number; 404s unknowns", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    const list = await request(app).get(`/api/bookings/${booking.reference}/tickets?lastName=Lovelace`);
    expect(list.status).toBe(200);
    expect(list.body.tickets).toHaveLength(1);

    const one = await request(app).get(`/api/tickets/${booking.tickets[0].ticketNumber}?lastName=Lovelace`);
    expect(one.status).toBe(200);
    expect(one.body.ticket.ticketNumber).toBe(booking.tickets[0].ticketNumber);

    expect((await request(app).get("/api/tickets/TKT-ZZZZZZZZ")).status).toBe(404);
    expect((await request(app).get("/api/bookings/SKY-ZZZZZZ/tickets")).status).toBe(404);
  });

  it("generates a real PDF e-ticket for download", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    const res = await request(app).get(`/api/tickets/${booking.tickets[0].ticketNumber}/pdf?lastName=Lovelace`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/pdf/);
    expect(res.headers["content-disposition"]).toMatch(/attachment/);
    const buf = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.text ?? "", "binary");
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(buf.length).toBeGreaterThan(1000);

    expect((await request(app).get("/api/tickets/TKT-ZZZZZZZZ/pdf")).status).toBe(404);
  });

  it("voids every ticket when the booking is cancelled", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT, CHILD]);
    const cancelled = await request(app).post(`/api/bookings/${booking.reference}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.tickets).toHaveLength(2);
    for (const t of cancelled.body.tickets) {
      expect(t.status).toBe("VOID");
      expect(t.voidedAt).toBeTruthy();
      expect(t.validForTravel).toBe(false);
      expect(t.validityNote).toMatch(/voided/i);
    }
  });

  it("re-prices ticket fare snapshots when the booking is modified (ticket numbers unchanged)", async () => {
    const cheap = await createFlight({ price: 50000 });
    const pricey = await createFlight({ price: 80000 });
    const booking = await book(cheap.id, [ADULT]);
    const before = booking.tickets[0];
    expect(Number(before.fare.amount)).toBeCloseTo(50000, 2);

    const moved = await request(app)
      .post(`/api/bookings/${booking.reference}/modify`)
      .send({ flightId: pricey.id });
    expect(moved.status).toBe(200);
    expect(moved.body.tickets).toHaveLength(1);
    expect(moved.body.tickets[0].ticketNumber).toBe(before.ticketNumber);
    expect(Number(moved.body.tickets[0].fare.amount)).toBeCloseTo(80000, 2);
    expect(moved.body.tickets[0].flight.flightNumber).toBe(pricey.flightNumber);
  });
});

describe("production check-in window", () => {
  it("reports the window on the booking and refuses check-in before it opens", async () => {
    const res = await request(app)
      .get("/api/flights/search")
      .query({ origin: "LOS", destination: "ABV", date: dateStr(7) });
    const far = await book(res.body.outbound[0].id, [ADULT]);
    expect(far.checkInWindow.state).toBe("NOT_OPEN");
    expect(far.checkInWindow.open).toBe(false);

    const attempt = await request(app).post(`/api/bookings/${far.reference}/check-in`);
    expect(attempt.status).toBe(409);
    expect(attempt.body.error.code).toBe("CHECK_IN_NOT_OPEN");
    expect(attempt.body.error.opensAt).toBeTruthy();

    const perPax = await request(app).post(
      `/api/bookings/${far.reference}/passengers/${far.passengers[0].id}/check-in`,
    );
    expect(perPax.status).toBe(409);
    expect(perPax.body.error.code).toBe("CHECK_IN_NOT_OPEN");
  });

  it("shows the window open for a flight departing tomorrow", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    expect(booking.checkInWindow.state).toBe("OPEN");
    expect(booking.checkInWindow.open).toBe(true);
  });
});

describe("per-passenger check-in & boarding passes (Module F)", () => {
  it("checks travellers in individually; the booking completes when every seated traveller holds a pass", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT, CHILD]);
    await markPaid(booking.reference);
    const [p1, p2] = booking.passengers;

    const first = await request(app).post(`/api/bookings/${booking.reference}/passengers/${p1.id}/check-in`);
    expect(first.status).toBe(201);
    const pass = first.body.boardingPass;
    expect(pass.ticketNumber).toBe(booking.tickets.find((t: any) => t.passenger.id === p1.id).ticketNumber);
    expect(pass.seat).toMatch(/^[0-9]+[A-F]$/);
    expect(pass.gate).toMatch(/^[A-D][0-9]+$/);
    expect(pass.status).toBe("CHECKED_IN");
    expect(pass.boardedAt).toBeNull();
    expect(typeof pass.qrPayload).toBe("string");
    expect(pass.qrPayload.length).toBeGreaterThan(20);
    // Boarding time is departure − 40 minutes.
    expect(new Date(pass.boardingAt).getTime()).toBe(new Date(flight.departureAt).getTime() - 40 * 60000);
    // Booking not complete yet.
    expect(first.body.booking.status).toBe("CONFIRMED");

    const dup = await request(app).post(`/api/bookings/${booking.reference}/passengers/${p1.id}/check-in`);
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("ALREADY_CHECKED_IN");

    const second = await request(app).post(`/api/bookings/${booking.reference}/passengers/${p2.id}/check-in`);
    expect(second.status).toBe(201);
    expect(second.body.booking.status).toBe("CHECKED_IN");
    expect(second.body.booking.boardingPasses).toHaveLength(2);
    expect(second.body.booking.boardingPasses.map((p: any) => p.seat)).not.toContain(null);
  });

  it("keeps a seat selected at booking time on the boarding pass", async () => {
    const flight = await createFlight({ totalSeats: 60 });
    const booking = await book(flight.id, [{ ...ADULT, seat: "4B" }]);
    await markPaid(booking.reference);
    const res = await request(app).post(
      `/api/bookings/${booking.reference}/passengers/${booking.passengers[0].id}/check-in`,
    );
    expect(res.status).toBe(201);
    expect(res.body.boardingPass.seat).toBe("4B");
  });

  it("issues a lap-infant boarding pass with no seat", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT, INFANT]);
    await markPaid(booking.reference);
    const infant = booking.passengers.find((p: any) => p.type === "INFANT");
    const res = await request(app).post(`/api/bookings/${booking.reference}/passengers/${infant.id}/check-in`);
    expect(res.status).toBe(201);
    expect(res.body.boardingPass.seat).toBeNull();
  });

  it("serves the boarding pass with a real QR image; 404 before check-in", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    await markPaid(booking.reference);
    const pid = booking.passengers[0].id;

    const early = await request(app).get(`/api/bookings/${booking.reference}/passengers/${pid}/boarding-pass?lastName=Lovelace`);
    expect(early.status).toBe(404);
    expect(early.body.error.code).toBe("NOT_CHECKED_IN");

    await request(app).post(`/api/bookings/${booking.reference}/passengers/${pid}/check-in`);
    const res = await request(app).get(`/api/bookings/${booking.reference}/passengers/${pid}/boarding-pass?lastName=Lovelace`);
    expect(res.status).toBe(200);
    expect(res.body.boardingPass.qrImage.startsWith("data:image/png;base64,")).toBe(true);
    expect(res.body.boardingPass.qrPayload.length).toBeGreaterThan(20);
  });

  it("404s an unknown traveller on per-passenger check-in", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    const res = await request(app).post(`/api/bookings/${booking.reference}/passengers/nope/check-in`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("PASSENGER_NOT_FOUND");
  });
});

describe("check-in payment gate (completion pass, 2026-12-05)", () => {
  it("refuses booking-level check-in for an unpaid booking with 402 PAYMENT_REQUIRED", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);

    const res = await request(app).post(`/api/bookings/${booking.reference}/check-in`);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe("PAYMENT_REQUIRED");

    // Nothing was checked in and no pass exists.
    const after = await request(app).get(`/api/bookings/${booking.reference}?lastName=Lovelace`);
    expect(after.body.status).toBe("CONFIRMED");
    expect(after.body.boardingPasses ?? []).toHaveLength(0);
  });

  it("refuses per-passenger check-in for an unpaid booking with 402 PAYMENT_REQUIRED", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    const pid = booking.passengers[0].id;

    const res = await request(app).post(`/api/bookings/${booking.reference}/passengers/${pid}/check-in`);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe("PAYMENT_REQUIRED");

    const pass = await request(app).get(`/api/bookings/${booking.reference}/passengers/${pid}/boarding-pass?lastName=Lovelace`);
    expect(pass.status).toBe(404);
    expect(pass.body.error.code).toBe("NOT_CHECKED_IN");
  });

  it("a paid booking still checks in and its boarding pass is served", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    await markPaid(booking.reference);
    const pid = booking.passengers[0].id;

    const ci = await request(app).post(`/api/bookings/${booking.reference}/check-in`);
    expect(ci.status).toBe(200);
    expect(ci.body.status).toBe("CHECKED_IN");

    const pass = await request(app).get(`/api/bookings/${booking.reference}/passengers/${pid}/boarding-pass?lastName=Lovelace`);
    expect(pass.status).toBe(200);
    expect(pass.body.boardingPass.qrImage.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("stops serving the boarding pass when the payment is no longer PAID (refunded after check-in)", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    await markPaid(booking.reference);
    const pid = booking.passengers[0].id;
    const ci = await request(app).post(`/api/bookings/${booking.reference}/passengers/${pid}/check-in`);
    expect(ci.status).toBe(201);

    await markRefunded(booking.reference);
    const pass = await request(app).get(`/api/bookings/${booking.reference}/passengers/${pid}/boarding-pass?lastName=Lovelace`);
    expect(pass.status).toBe(402);
    expect(pass.body.error.code).toBe("PAYMENT_REQUIRED");
  });

  it("staff validation rejects a pass whose booking payment is no longer PAID", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    await markPaid(booking.reference);
    const pid = booking.passengers[0].id;
    const ci = await request(app).post(`/api/bookings/${booking.reference}/passengers/${pid}/check-in`);
    expect(ci.status).toBe(201);

    await markRefunded(booking.reference);
    const res = await admin(request(app).post("/api/admin/boarding/validate")).send({
      payload: ci.body.boardingPass.qrPayload,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("PAYMENT_REQUIRED");
  });
});

describe("staff boarding validation", () => {
  async function checkedInPass() {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    await markPaid(booking.reference);
    const pid = booking.passengers[0].id;
    const ci = await request(app).post(`/api/bookings/${booking.reference}/passengers/${pid}/check-in`);
    expect(ci.status).toBe(201);
    return { flight, booking, pass: ci.body.boardingPass };
  }

  it("validates a scanned QR payload once, then rejects the duplicate scan", async () => {
    const { pass } = await checkedInPass();
    const ok = await admin(request(app).post("/api/admin/boarding/validate")).send({ payload: pass.qrPayload });
    expect(ok.status).toBe(200);
    expect(ok.body.validated).toBe(true);
    expect(ok.body.boardingPass.status).toBe("BOARDED");
    expect(ok.body.boardingPass.boardedAt).toBeTruthy();

    const again = await admin(request(app).post("/api/admin/boarding/validate")).send({ payload: pass.qrPayload });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ALREADY_BOARDED");
    expect(again.body.boardingPass.ticketNumber).toBe(pass.ticketNumber);
  });

  it("rejects a forged or garbled QR payload", async () => {
    const { pass } = await checkedInPass();
    const forged = pass.qrPayload.slice(0, -4) + "AAAA";
    const res = await admin(request(app).post("/api/admin/boarding/validate")).send({ payload: forged });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_QR");

    const garbage = await admin(request(app).post("/api/admin/boarding/validate")).send({ payload: "not-a-token" });
    expect(garbage.status).toBe(400);
    expect(garbage.body.error.code).toBe("INVALID_QR");
  });

  it("validates by ticket number + reference and rejects a mismatched reference", async () => {
    const { booking, pass } = await checkedInPass();
    const wrong = await admin(request(app).post("/api/admin/boarding/validate"))
      .send({ ticketNumber: pass.ticketNumber, reference: "SKY-ZZZZZZ" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe("REFERENCE_MISMATCH");

    const ok = await admin(request(app).post("/api/admin/boarding/validate"))
      .send({ ticketNumber: pass.ticketNumber, reference: booking.reference });
    expect(ok.status).toBe(200);
    expect(ok.body.boardingPass.status).toBe("BOARDED");
  });

  it("rejects validation for a void ticket and for a traveller who never checked in", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    const ticketNumber = booking.tickets[0].ticketNumber;

    const notCheckedIn = await admin(request(app).post("/api/admin/boarding/validate"))
      .send({ ticketNumber, reference: booking.reference });
    expect(notCheckedIn.status).toBe(404);
    expect(notCheckedIn.body.error.code).toBe("NOT_CHECKED_IN");

    await request(app).post(`/api/bookings/${booking.reference}/cancel`);
    const voided = await admin(request(app).post("/api/admin/boarding/validate"))
      .send({ ticketNumber, reference: booking.reference });
    expect(voided.status).toBe(409);
    expect(voided.body.error.code).toBe("TICKET_VOID");
  });

  it("a cancelled booking's QR no longer validates (its pass is gone)", async () => {
    const { booking, pass } = await checkedInPass();
    await request(app).post(`/api/bookings/${booking.reference}/cancel`);
    const res = await admin(request(app).post("/api/admin/boarding/validate")).send({ payload: pass.qrPayload });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("BOARDING_PASS_NOT_FOUND");
  });

  it("gates validation by boarding:validate (401 anonymous, 403 wrong role, 200 Boarding Officer)", async () => {
    const { pass } = await checkedInPass();
    expect((await request(app).post("/api/admin/boarding/validate").send({ payload: pass.qrPayload })).status).toBe(401);

    const finance = await tokenForRole("FINANCE_MANAGER");
    const denied = await request(app).post("/api/admin/boarding/validate")
      .set("Authorization", `Bearer ${finance}`)
      .send({ payload: pass.qrPayload });
    expect(denied.status).toBe(403);

    const officer = await tokenForRole("BOARDING_OFFICER");
    const ok = await request(app).post("/api/admin/boarding/validate")
      .set("Authorization", `Bearer ${officer}`)
      .send({ payload: pass.qrPayload });
    expect(ok.status).toBe(200);
  });

  it("monitoring list reports checked-in and boarded counts for the flight", async () => {
    const flight = await createFlight();
    const b1 = await book(flight.id, [ADULT]);
    const b2 = await book(flight.id, [{ ...ADULT, firstName: "Bola" }]);
    for (const b of [b1, b2]) {
      await markPaid(b.reference);
      await request(app).post(`/api/bookings/${b.reference}/passengers/${b.passengers[0].id}/check-in`);
    }
    const passRes = await request(app).get(
      `/api/bookings/${b1.reference}/passengers/${b1.passengers[0].id}/boarding-pass?lastName=Lovelace`,
    );
    await admin(request(app).post("/api/admin/boarding/validate")).send({ payload: passRes.body.boardingPass.qrPayload });

    const list = await admin(request(app).get(`/api/admin/flights/${flight.id}/boarding`));
    expect(list.status).toBe(200);
    expect(list.body.counts).toEqual({ checkedIn: 2, boarded: 1 });
    expect(list.body.boardingPasses).toHaveLength(2);

    expect((await admin(request(app).get("/api/admin/flights/nope/boarding"))).status).toBe(404);
    expect((await request(app).get(`/api/admin/flights/${flight.id}/boarding`)).status).toBe(401);
  });
});

describe("admin ticket search", () => {
  it("finds tickets by number and gates on tickets:read", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id, [ADULT]);
    const number = booking.tickets[0].ticketNumber;

    const found = await admin(request(app).get("/api/admin/tickets")).query({ q: number });
    expect(found.status).toBe(200);
    expect(found.body.tickets).toHaveLength(1);
    expect(found.body.tickets[0].ticketNumber).toBe(number);

    expect((await request(app).get("/api/admin/tickets")).status).toBe(401);
    const analyst = await tokenForRole("PILOT");
    const denied = await request(app).get("/api/admin/tickets").set("Authorization", `Bearer ${analyst}`);
    expect(denied.status).toBe(403);
    const csr = await tokenForRole("CUSTOMER_SERVICE_REPRESENTATIVE");
    const ok = await request(app).get("/api/admin/tickets").set("Authorization", `Bearer ${csr}`);
    expect(ok.status).toBe(200);
  });
});

describe("passenger portal: profile self-update", () => {
  it("updates name and phone; /api/auth/me reflects them; email and role are not self-service", async () => {
    const reg = await request(app).post("/api/auth/register").send({
      firstName: "Tara", lastName: "Account", email: "p5-tara@example.com", password: "password123",
    });
    expect(reg.status).toBe(201);
    const auth = { Authorization: `Bearer ${reg.body.token}` };

    const patched = await request(app).patch("/api/auth/me").set(auth).send({ firstName: "Tara-May", phone: "+2348000000000" });
    expect(patched.status).toBe(200);
    expect(patched.body.user.firstName).toBe("Tara-May");
    expect(patched.body.user.phone).toBe("+2348000000000");
    expect(patched.body.user.email).toBe("p5-tara@example.com");
    expect(patched.body.user.role).toBe("PASSENGER");

    const me = await request(app).get("/api/auth/me").set(auth);
    expect(me.body.user.phone).toBe("+2348000000000");

    // Email-only body carries no updatable field.
    const emailOnly = await request(app).patch("/api/auth/me").set(auth).send({ email: "other@example.com" });
    expect(emailOnly.status).toBe(400);
    const empty = await request(app).patch("/api/auth/me").set(auth).send({ firstName: "  " });
    expect(empty.status).toBe(400);
    expect((await request(app).patch("/api/auth/me").send({ phone: "x" })).status).toBe(401);
  });
});
