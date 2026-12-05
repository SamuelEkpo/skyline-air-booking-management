import type { BookingStatus, UserRole } from "@prisma/client";
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY, hashPassword, issueToken, userJson } from "../src/auth";

// Phase 2 remainder — admin per-passenger bookings view
// (GET /api/admin/passengers/:id/bookings, spec Module D).
//
// Gated by passengers:read (admin key also accepted, as on all
// /api/admin/* routes), audit-logged like the passenger list read, and
// returns the passenger plus their bookings in the standard bookingJson
// shape. An unknown passenger id is a 404, never an empty list.

beforeEach(async () => {
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

afterAll(async () => {
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
});

let seq = 0;
async function tokenForRole(role: string): Promise<string> {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      firstName: "Role",
      lastName: role,
      email: `pb-role-${seq}@example.com`,
      role: role as UserRole,
      passwordHash: await hashPassword("password123"),
    },
  });
  return issueToken(userJson(user));
}

// Create a passenger with two bookings on the seeded LOS -> ABV flight
// (direct Prisma writes, so the fixture does not depend on the booking
// API's rate limiter), plus a second passenger with one booking that
// must never leak into the first passenger's view.
async function seedPassengersWithBookings() {
  const flight = await prisma.flight.findFirst({
    where: { origin: "LOS", destination: "ABV" },
    orderBy: { departureAt: "asc" },
  });
  expect(flight).toBeTruthy();

  const ada = await prisma.user.create({
    data: { firstName: "Ada", lastName: "Example", email: "ada@example.com", phone: "+2348000000001" },
  });
  const bola = await prisma.user.create({
    data: { firstName: "Bola", lastName: "Other", email: "bola@example.com" },
  });

  const mk = (userId: string, reference: string, seats: number, status: string, createdAt: Date) =>
    prisma.booking.create({
      data: {
        reference,
        userId,
        flightId: flight!.id,
        seats,
        totalAmount: Number(flight!.price) * seats,
        currency: flight!.currency,
        status: status as BookingStatus,
        createdAt,
      },
    });

  const older = await mk(ada.id, "SKY-ADA001", 2, "CONFIRMED", new Date("2026-01-01T10:00:00Z"));
  const newer = await mk(ada.id, "SKY-ADA002", 1, "CANCELLED", new Date("2026-01-02T10:00:00Z"));
  await prisma.payment.create({
    data: { bookingId: older.id, amount: older.totalAmount, currency: older.currency, status: "PENDING", provider: "STUB" },
  });
  await mk(bola.id, "SKY-BOL001", 3, "CONFIRMED", new Date("2026-01-03T10:00:00Z"));

  return { flight: flight!, ada, bola, older, newer };
}

describe("GET /api/admin/passengers/:id/bookings", () => {
  it("200 with the admin key: returns the passenger and only their bookings, newest first, in the standard shape", async () => {
    const { flight, ada, older } = await seedPassengersWithBookings();

    const res = await request(app)
      .get(`/api/admin/passengers/${ada.id}/bookings`)
      .set("x-admin-key", ADMIN_API_KEY);
    expect(res.status).toBe(200);

    expect(res.body.passenger.id).toBe(ada.id);
    expect(res.body.passenger.firstName).toBe("Ada");
    expect(res.body.passenger.email).toBe("ada@example.com");
    expect(res.body.passenger.phone).toBe("+2348000000001");
    expect(res.body.passenger.hasAccount).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain("passwordHash");

    expect(res.body.bookings.length).toBe(2);
    // Newest first.
    expect(res.body.bookings.map((b: { reference: string }) => b.reference)).toEqual(["SKY-ADA002", "SKY-ADA001"]);

    const first = res.body.bookings.find((b: { reference: string }) => b.reference === older.reference);
    expect(first.seats).toBe(2);
    expect(first.status).toBe("CONFIRMED");
    // Amount is the API's money-string formatting of price x seats.
    expect(first.totalAmount).toBe((Number(flight.price) * 2).toFixed(2));
    expect(first.currency).toBe(flight.currency);
    expect(first.flight.origin).toBe("LOS");
    expect(first.flight.destination).toBe("ABV");
    expect(first.flight.flightNumber).toBe(flight.flightNumber);
    expect(first.passenger.email).toBe("ada@example.com");
    // Payment stub state is reported honestly, as everywhere else.
    expect(first.payment.status).toBe("PENDING");
    expect(first.payment.collected).toBe(false);
  });

  it("200 with an empty bookings list for a passenger who has never booked", async () => {
    const solo = await prisma.user.create({
      data: { firstName: "Solo", lastName: "Nobook", email: "solo@example.com" },
    });
    const res = await request(app)
      .get(`/api/admin/passengers/${solo.id}/bookings`)
      .set("x-admin-key", ADMIN_API_KEY);
    expect(res.status).toBe(200);
    expect(res.body.passenger.id).toBe(solo.id);
    expect(res.body.bookings).toEqual([]);
  });

  it("404 for an unknown passenger id (not an empty list)", async () => {
    const res = await request(app)
      .get("/api/admin/passengers/does-not-exist/bookings")
      .set("x-admin-key", ADMIN_API_KEY);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("PASSENGER_NOT_FOUND");
  });

  it("writes a passengers.bookings audit entry naming the passenger viewed", async () => {
    const { ada } = await seedPassengersWithBookings();
    await request(app)
      .get(`/api/admin/passengers/${ada.id}/bookings`)
      .set("x-admin-key", ADMIN_API_KEY);
    const logs = await prisma.auditLog.findMany({ where: { action: "passengers.bookings" } });
    expect(logs.length).toBe(1);
    expect(logs[0].actor).toBe("admin-key");
    expect(logs[0].entity).toBe("User");
    expect(logs[0].entityId).toBe(ada.id);
    expect(JSON.parse(logs[0].metadata!).returned).toBe(2);
  });

  it("authorization matrix: 401 with no credential; 200 for passengers:read roles; 403 for roles without it", async () => {
    const { ada } = await seedPassengersWithBookings();
    const path = `/api/admin/passengers/${ada.id}/bookings`;

    const none = await request(app).get(path);
    expect(none.status).toBe(401);

    // passengers:read holders per src/rbac.ts.
    for (const role of ["SUPER_ADMINISTRATOR", "ADMINISTRATOR", "CHECK_IN_OFFICER", "CUSTOMER_SERVICE_REPRESENTATIVE"]) {
      const token = await tokenForRole(role);
      const res = await request(app).get(path).set("Authorization", `Bearer ${token}`);
      expect(res.status, role).toBe(200);
      expect(res.body.bookings.length).toBe(2);
    }
    // Roles without passengers:read (incl. a plain passenger account).
    for (const role of ["PASSENGER", "PILOT", "FINANCE_MANAGER", "HR_MANAGER"]) {
      const token = await tokenForRole(role);
      const res = await request(app).get(path).set("Authorization", `Bearer ${token}`);
      expect(res.status, role).toBe(403);
      expect(res.body.error.code).toBe("PERMISSION_DENIED");
    }
  });
});
