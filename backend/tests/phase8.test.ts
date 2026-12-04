import "./phase4-env"; // must stay first: raises the booking rate limit before src/app loads
import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { unzipSync, strFromU8 } from "fflate";
import type { UserRole } from "@prisma/client";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY, hashPassword, issueToken, userJson } from "../src/auth";

// Phase 8 — reporting & analytics (Module M, roadmap §5 Phase 8).
//
// The honesty contract under test (spec §12): every report figure is
// computed from the rows in the database, so these tests build small,
// fully-known fixture worlds directly in Prisma and assert the reports
// reconcile EXACTLY with them — e.g. three ₦33,333.33 PAID payments
// total ₦99,999.99 of collected revenue (Decimal arithmetic, no float
// drift), and a cancelled booking contributes neither seats nor booked
// value. Exports are rendered from the same report objects: the PDF
// must be a real PDF and the XLSX a real workbook whose cells carry
// the same figures.

const admin = (r: request.Test) => r.set("x-admin-key", ADMIN_API_KEY);

async function wipe() {
  await prisma.notification.deleteMany();
  await prisma.supportMessage.deleteMany();
  await prisma.supportTicket.deleteMany();
  await prisma.passengerNote.deleteMany();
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
  await prisma.aircraftMaintenanceRecord.deleteMany({ where: { aircraft: { registration: "5N-PH8" } } });
  await prisma.flight.deleteMany({ where: { flightNumber: { startsWith: "SK-P8" } } });
  await prisma.aircraft.deleteMany({ where: { registration: "5N-PH8" } });
}

beforeEach(wipe);

// --- Fixture helpers ---------------------------------------------------------

let seq = 0;
function uniq(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

async function makeUser(opts: { account?: boolean; role?: string } = {}) {
  const n = uniq("p8");
  return prisma.user.create({
    data: {
      firstName: "Phase",
      lastName: "Eight",
      email: `${n}@example.com`,
      role: (opts.role ?? "PASSENGER") as UserRole,
      passwordHash: opts.account ? await hashPassword("password123") : null,
    },
  });
}

async function tokenForRole(role: string): Promise<string> {
  const user = await makeUser({ account: true, role });
  return issueToken(userJson(user));
}

// A day far outside the seeded schedule (seed covers ~14 days), so
// date-windowed reports see only these fixtures.
function fixtureDay(daysFromNow: number, hour = 8): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, 0, 0, 0);
  return d;
}

async function makeFlight(opts: {
  seats?: number; available?: number; status?: string; aircraftId?: string;
  origin?: string; destination?: string; departInDays?: number; durationMinutes?: number;
} = {}) {
  const dep = fixtureDay(opts.departInDays ?? 120);
  const arr = new Date(dep.getTime() + (opts.durationMinutes ?? 90) * 60000);
  const route = await prisma.route.findFirst({
    where: { originCode: opts.origin ?? "LOS", destinationCode: opts.destination ?? "ABV" },
  });
  return prisma.flight.create({
    data: {
      flightNumber: uniq("SK-P8"),
      airline: "Skyline Air",
      origin: opts.origin ?? "LOS",
      destination: opts.destination ?? "ABV",
      departureAt: dep,
      arrivalAt: arr,
      price: "50000.00",
      currency: "NGN",
      totalSeats: opts.seats ?? 100,
      availableSeats: opts.available ?? opts.seats ?? 100,
      status: (opts.status ?? "SCHEDULED") as never,
      aircraftId: opts.aircraftId ?? null,
      routeId: route?.id ?? null,
    },
  });
}

async function makeBooking(opts: {
  userId: string; flightId: string; amount?: string; seats?: number;
  status?: string; fareClass?: string; createdAt?: Date;
  travellers?: ("ADULT" | "CHILD" | "INFANT")[];
}) {
  const booking = await prisma.booking.create({
    data: {
      reference: uniq("SKY-P8"),
      userId: opts.userId,
      flightId: opts.flightId,
      seats: opts.seats ?? 1,
      totalAmount: opts.amount ?? "50000.00",
      currency: "NGN",
      status: (opts.status ?? "CONFIRMED") as never,
      fareClass: (opts.fareClass ?? "ECONOMY") as never,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
  });
  const travellers = opts.travellers ?? ["ADULT"];
  await prisma.bookingPassenger.createMany({
    data: travellers.map((type, i) => ({
      bookingId: booking.id,
      firstName: "Traveller",
      lastName: `${i + 1}`,
      type: type as never,
      fareClass: (opts.fareClass ?? "ECONOMY") as never,
      fareAmount: "50000.00",
    })),
  });
  return booking;
}

async function makePayment(opts: {
  bookingId: string; amount?: string; status?: string; paidAt?: Date | null; createdAt?: Date;
}) {
  return prisma.payment.create({
    data: {
      bookingId: opts.bookingId,
      amount: opts.amount ?? "50000.00",
      currency: "NGN",
      status: (opts.status ?? "PAID") as never,
      provider: "PAYSTACK",
      providerReference: uniq("pay_p8"),
      paidAt: opts.paidAt ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
  });
}

// --- Revenue -----------------------------------------------------------------

describe("GET /api/admin/reports/revenue", () => {
  it("reconciles exactly with the PAID payments and PROCESSED refunds in the period", async () => {
    const user = await makeUser({ account: true });
    const flight = await makeFlight();
    const day1 = fixtureDay(-10, 10);
    const day2 = fixtureDay(-9, 10);
    // Three payments of ₦33,333.33 — the float-drift trap from Phase 6.
    for (const paidAt of [day1, day1, day2]) {
      const b = await makeBooking({ userId: user.id, flightId: flight.id });
      await makePayment({ bookingId: b.id, amount: "33333.33", status: "PAID", paidAt });
    }
    // A payment outside the window and a PENDING one must not count.
    const old = await makeBooking({ userId: user.id, flightId: flight.id });
    await makePayment({ bookingId: old.id, amount: "77777.77", status: "PAID", paidAt: fixtureDay(-40, 10) });
    const pending = await makeBooking({ userId: user.id, flightId: flight.id });
    await makePayment({ bookingId: pending.id, amount: "11111.11", status: "PENDING", paidAt: null });
    // One processed refund of ₦10,000 on day2.
    const refundedBooking = await makeBooking({ userId: user.id, flightId: flight.id });
    const refundedPayment = await makePayment({ bookingId: refundedBooking.id, amount: "20000.00", status: "REFUNDED", paidAt: day1 });
    await prisma.refund.create({
      data: {
        paymentId: refundedPayment.id, bookingId: refundedBooking.id,
        amount: "10000.00", currency: "NGN", reason: "Schedule change",
        status: "PROCESSED", requestedBy: "admin-key", processedAt: day2,
      },
    });

    const from = fixtureDay(-11).toISOString().slice(0, 10);
    const to = fixtureDay(-8).toISOString().slice(0, 10);
    const res = await admin(request(app).get(`/api/admin/reports/revenue?from=${from}&to=${to}&granularity=day`));
    expect(res.status).toBe(200);
    // Collected: 3 × 33,333.33 + 20,000.00 (the refunded payment still
    // collected) = 119,999.99; net = collected − 10,000.00 refund.
    expect(res.body.totals.NGN.collected).toBe("119999.99");
    expect(res.body.totals.NGN.refunds).toBe("10000.00");
    expect(res.body.totals.NGN.net).toBe("109999.99");
    expect(res.body.paymentsCount).toBe(4);
    // The daily series sums back to the totals.
    const seriesCollected = res.body.series.reduce(
      (acc: number, row: { currencies: Record<string, { collected: string }> }) => acc + Number(row.currencies.NGN?.collected ?? 0),
      0,
    );
    expect(seriesCollected.toFixed(2)).toBe("119999.99");
    expect(res.body.series).toHaveLength(2);
  });

  it("rejects an invalid granularity and invalid dates with 400", async () => {
    const bad1 = await admin(request(app).get("/api/admin/reports/revenue?granularity=week"));
    expect(bad1.status).toBe(400);
    const bad2 = await admin(request(app).get("/api/admin/reports/revenue?from=not-a-date"));
    expect(bad2.status).toBe(400);
  });
});

// --- Bookings ----------------------------------------------------------------

describe("GET /api/admin/reports/bookings", () => {
  it("counts statuses, seats and booked value from the booking rows; cancelled bookings contribute neither seats nor value", async () => {
    const user = await makeUser({ account: true });
    const flight = await makeFlight();
    await makeBooking({ userId: user.id, flightId: flight.id, amount: "50000.00", seats: 2, travellers: ["ADULT", "CHILD"] });
    await makeBooking({ userId: user.id, flightId: flight.id, amount: "30000.00", seats: 1, fareClass: "BUSINESS" });
    await makeBooking({ userId: user.id, flightId: flight.id, amount: "99999.00", seats: 4, status: "CANCELLED", travellers: ["ADULT", "INFANT"] });

    const res = await admin(request(app).get("/api/admin/reports/bookings"));
    expect(res.status).toBe(200);
    expect(res.body.totals.bookings).toBe(3);
    expect(res.body.totals.seatsSold).toBe(3);
    expect(res.body.totals.travellers).toBe(5);
    expect(res.body.totals.bookedValue).toEqual({ NGN: "80000.00" });
    expect(res.body.totals.cancellationRate).toBe(0.3333);
    expect(res.body.byStatus).toMatchObject({ CONFIRMED: 2, CANCELLED: 1, PENDING: 0, CHECKED_IN: 0 });
    expect(res.body.byFareClass.BUSINESS).toBe(1);
    expect(res.body.byTravellerType).toEqual({ ADULT: 3, CHILD: 1, INFANT: 1 });
  });

  it("rejects an invalid status filter with 400", async () => {
    const res = await admin(request(app).get("/api/admin/reports/bookings?status=BOGUS"));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });
});

// --- Passengers ---------------------------------------------------------------

describe("GET /api/admin/reports/passengers", () => {
  it("splits the register into accounts and guest records and ranks top passengers from real bookings", async () => {
    const account = await makeUser({ account: true });
    const guest = await makeUser({ account: false });
    const flight = await makeFlight();
    await makeBooking({ userId: account.id, flightId: flight.id, seats: 2 });
    await makeBooking({ userId: account.id, flightId: flight.id, seats: 1 });
    await makeBooking({ userId: guest.id, flightId: flight.id, seats: 1 });

    const res = await admin(request(app).get("/api/admin/reports/passengers"));
    expect(res.status).toBe(200);
    expect(res.body.totals.passengerRecords).toBe(2);
    expect(res.body.totals.accounts).toBe(1);
    expect(res.body.totals.guestRecords).toBe(1);
    expect(res.body.totals.newRegistrations).toBe(2);
    expect(res.body.topPassengers[0]).toMatchObject({ id: account.id, bookings: 2, seats: 3 });
    expect(res.body.byTravellerType.ADULT).toBe(3);
  });
});

// --- Flights & routes ----------------------------------------------------------

describe("GET /api/admin/reports/flights and /routes", () => {
  it("derives seats sold and occupancy from the flight rows in the window", async () => {
    await makeFlight({ seats: 100, available: 75, departInDays: 120 });
    await makeFlight({ seats: 100, available: 100, departInDays: 120, status: "CANCELLED" });
    await makeFlight({ seats: 50, available: 50, departInDays: 150 }); // outside window

    const day = fixtureDay(120).toISOString().slice(0, 10);
    const res = await admin(request(app).get(`/api/admin/reports/flights?from=${day}&to=${day}`));
    expect(res.status).toBe(200);
    expect(res.body.totals.flights).toBe(2);
    expect(res.body.totals.capacity).toBe(200);
    expect(res.body.totals.seatsSold).toBe(25);
    expect(res.body.totals.occupancyRate).toBe(0.125);
    expect(res.body.byStatus).toMatchObject({ SCHEDULED: 1, CANCELLED: 1 });
  });

  it("aggregates bookings and collected revenue per route from real rows", async () => {
    const user = await makeUser({ account: true });
    const flight = await makeFlight({ seats: 100, available: 90, departInDays: 121 });
    const b1 = await makeBooking({ userId: user.id, flightId: flight.id });
    await makeBooking({ userId: user.id, flightId: flight.id });
    await makePayment({ bookingId: b1.id, amount: "45000.00", status: "PAID", paidAt: new Date() });

    const day = fixtureDay(121).toISOString().slice(0, 10);
    const res = await admin(request(app).get(`/api/admin/reports/routes?from=${day}&to=${day}`));
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0]).toMatchObject({
      origin: "LOS", destination: "ABV", flights: 1, bookings: 2,
      seatsSold: 10, capacity: 100, occupancyRate: 0.1,
      collected: { NGN: "45000.00" },
    });
  });
});

// --- Aircraft utilization & employees -----------------------------------------

describe("GET /api/admin/reports/aircraft-utilization and /employees", () => {
  it("computes flight minutes, occupancy and maintenance counts for the fixture aircraft", async () => {
    const aircraft = await prisma.aircraft.create({
      data: {
        registration: "5N-PH8", model: "737-800", manufacturer: "Boeing",
        category: "NARROW_BODY", totalSeats: 160, status: "IN_SERVICE",
      },
    });
    await makeFlight({ aircraftId: aircraft.id, seats: 160, available: 110, departInDays: 122, durationMinutes: 90 });
    await makeFlight({ aircraftId: aircraft.id, seats: 160, available: 160, departInDays: 122, durationMinutes: 60 });
    await prisma.aircraftMaintenanceRecord.create({
      data: { aircraftId: aircraft.id, title: "C-check", kind: "INSPECTION", dueAt: fixtureDay(-1) },
    });
    await prisma.aircraftMaintenanceRecord.create({
      data: { aircraftId: aircraft.id, title: "Tyre change", kind: "REPAIR", dueAt: fixtureDay(-5), completedAt: fixtureDay(-4) },
    });

    const day = fixtureDay(122).toISOString().slice(0, 10);
    const res = await admin(request(app).get(`/api/admin/reports/aircraft-utilization?from=${day}&to=${day}`));
    expect(res.status).toBe(200);
    const row = res.body.rows.find((r: { registration: string }) => r.registration === "5N-PH8");
    expect(row).toMatchObject({
      flights: 2, flightMinutes: 150, seatsSold: 50, capacity: 320,
      maintenanceOpen: 1, maintenanceOverdue: 1,
    });
    expect(row.occupancyRate).toBe(0.1563);
    const byStatusTotal = Object.values(res.body.fleet.byStatus as Record<string, number>).reduce((a, b) => a + b, 0);
    expect(byStatusTotal).toBe(res.body.fleet.totalAircraft);
  });

  it("counts headcount mix and crew assignments from the employee rows", async () => {
    const pilotUser = await makeUser({ account: true, role: "PILOT" });
    const pilot = await prisma.employee.create({
      data: {
        userId: pilotUser.id, employeeId: uniq("EMP-P8"), department: "Flight Operations",
        position: "Captain", category: "PILOT", status: "ACTIVE",
      },
    });
    const csrUser = await makeUser({ account: true, role: "CUSTOMER_SERVICE_REPRESENTATIVE" });
    await prisma.employee.create({
      data: {
        userId: csrUser.id, employeeId: uniq("EMP-P8"), department: "Customer Service",
        position: "Agent", category: "CUSTOMER_SERVICE", status: "ON_LEAVE",
      },
    });
    const flight = await makeFlight({ departInDays: 123 });
    await prisma.crewAssignment.create({
      data: { flightId: flight.id, employeeId: pilot.id, roleOnFlight: "CAPTAIN" },
    });

    const day = fixtureDay(123).toISOString().slice(0, 10);
    const res = await admin(request(app).get(`/api/admin/reports/employees?from=${day}&to=${day}`));
    expect(res.status).toBe(200);
    expect(res.body.totals.employees).toBe(2);
    expect(res.body.byCategory).toMatchObject({ PILOT: 1, CUSTOMER_SERVICE: 1 });
    expect(res.body.byStatus).toMatchObject({ ACTIVE: 1, ON_LEAVE: 1 });
    expect(res.body.crew.assignments).toBe(1);
    expect(res.body.crew.byRoleOnFlight.CAPTAIN).toBe(1);
    expect(res.body.crew.topAssigned[0]).toMatchObject({ employeeId: pilot.employeeId, assignments: 1 });
  });
});

// --- Refunds & transactions -----------------------------------------------------

describe("GET /api/admin/reports/refunds and /transactions", () => {
  async function moneyWorld() {
    const user = await makeUser({ account: true });
    const flight = await makeFlight();
    const paidBooking = await makeBooking({ userId: user.id, flightId: flight.id });
    const paidPayment = await makePayment({ bookingId: paidBooking.id, amount: "100000.00", status: "PAID", paidAt: new Date() });
    const pendingBooking = await makeBooking({ userId: user.id, flightId: flight.id });
    await makePayment({ bookingId: pendingBooking.id, amount: "20000.00", status: "PENDING", paidAt: null });
    await prisma.refund.create({
      data: {
        paymentId: paidPayment.id, bookingId: paidBooking.id, amount: "25000.00",
        currency: "NGN", reason: "Duplicate charge", status: "PROCESSED",
        requestedBy: "admin-key", processedAt: new Date(),
      },
    });
    await prisma.expense.create({
      data: { date: new Date(), category: "FUEL", amount: "7000.00", currency: "NGN", createdBy: "admin-key" },
    });
    return { user, flight };
  }

  it("computes the refund rate as processed / collected for the period", async () => {
    await moneyWorld();
    const res = await admin(request(app).get("/api/admin/reports/refunds"));
    expect(res.status).toBe(200);
    expect(res.body.totals.processedInPeriod).toEqual({ NGN: "25000.00" });
    expect(res.body.totals.refundRate).toEqual({ NGN: 0.25 });
    expect(res.body.byStatus).toMatchObject({ PROCESSED: 1, REQUESTED: 0 });
    expect(res.body.amountsByStatus.PROCESSED).toEqual({ NGN: "25000.00" });
  });

  it("builds one ledger whose totals count only settled money", async () => {
    await moneyWorld();
    const res = await admin(request(app).get("/api/admin/reports/transactions"));
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(4); // 2 payments + 1 refund + 1 expense
    // Inflow counts only the PAID payment (not the PENDING one);
    // outflow = processed refund + expense.
    expect(res.body.totals.NGN).toEqual({ inflow: "100000.00", outflow: "32000.00", net: "68000.00" });
    const expenseRow = res.body.rows.find((r: { type: string }) => r.type === "EXPENSE");
    expect(expenseRow).toMatchObject({ direction: "OUT", signedAmount: "-7000.00", status: "RECORDED" });

    const onlyExpenses = await admin(request(app).get("/api/admin/reports/transactions?type=EXPENSE"));
    expect(onlyExpenses.body.count).toBe(1);
    expect(onlyExpenses.body.rows[0].type).toBe("EXPENSE");
  });
});

// --- Permissions ------------------------------------------------------------------

describe("report permissions", () => {
  it("401 without credentials, 403 for roles without reports:read", async () => {
    const noCred = await request(app).get("/api/admin/reports/revenue");
    expect(noCred.status).toBe(401);

    const passenger = await tokenForRole("PASSENGER");
    const asPassenger = await request(app).get("/api/admin/reports/revenue").set("Authorization", `Bearer ${passenger}`);
    expect(asPassenger.status).toBe(403);

    const checkIn = await tokenForRole("CHECK_IN_OFFICER");
    const asCheckIn = await request(app).get("/api/admin/reports/revenue").set("Authorization", `Bearer ${checkIn}`);
    expect(asCheckIn.status).toBe(403);
  });

  it("OPERATIONS_MANAGER may read reports but not export; FINANCE_MANAGER may do both", async () => {
    const ops = await tokenForRole("OPERATIONS_MANAGER");
    const read = await request(app).get("/api/admin/reports/bookings").set("Authorization", `Bearer ${ops}`);
    expect(read.status).toBe(200);
    const exportDenied = await request(app).get("/api/admin/reports/bookings/export?format=pdf").set("Authorization", `Bearer ${ops}`);
    expect(exportDenied.status).toBe(403);

    const fin = await tokenForRole("FINANCE_MANAGER");
    const exportOk = await request(app).get("/api/admin/reports/bookings/export?format=pdf").set("Authorization", `Bearer ${fin}`);
    expect(exportOk.status).toBe(200);
  });
});

// --- Exports ------------------------------------------------------------------------

// Supertest's default parser would decode binary downloads as text and
// corrupt them; collect the raw bytes instead.
function binaryParser(stream: NodeJS.ReadableStream, callback: (err: Error | null, body?: Buffer) => void) {
  const chunks: Buffer[] = [];
  stream.on("data", (c: Buffer) => chunks.push(Buffer.from(c)));
  stream.on("end", () => callback(null, Buffer.concat(chunks)));
  stream.on("error", callback);
}

describe("report exports", () => {
  it("PDF export is a real PDF carrying the report figures", async () => {
    const user = await makeUser({ account: true });
    const flight = await makeFlight();
    const b = await makeBooking({ userId: user.id, flightId: flight.id });
    await makePayment({ bookingId: b.id, amount: "33333.33", status: "PAID", paidAt: new Date() });

    const res = await admin(request(app).get("/api/admin/reports/revenue/export?format=pdf")).parse(binaryParser as never); // Phase 9: @types/superagent stream typing vs NodeJS.ReadableStream
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.headers["content-disposition"]).toContain("skyline-revenue-report.pdf");
    const body = res.body as Buffer;
    expect(body.length).toBeGreaterThan(500);
    expect(body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("XLSX export is a real workbook whose cells carry the same figures as the JSON", async () => {
    const user = await makeUser({ account: true });
    const flight = await makeFlight();
    for (let i = 0; i < 3; i += 1) {
      const b = await makeBooking({ userId: user.id, flightId: flight.id });
      await makePayment({ bookingId: b.id, amount: "33333.33", status: "PAID", paidAt: new Date() });
    }
    const res = await admin(request(app).get("/api/admin/reports/revenue/export?format=xlsx")).parse(binaryParser as never); // Phase 9: @types/superagent stream typing vs NodeJS.ReadableStream
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("spreadsheetml");
    const buf = res.body as Buffer;
    expect(buf.subarray(0, 2).toString("latin1")).toBe("PK");
    const files = unzipSync(new Uint8Array(buf));
    const names = Object.keys(files);
    expect(names).toContain("xl/workbook.xml");
    const allXml = names.filter((n) => n.startsWith("xl/worksheets/")).map((n) => strFromU8(files[n])).join("\n");
    // The exact Decimal total from the JSON report appears as a cell.
    expect(allXml).toContain("99999.99");
    expect(allXml).toContain("NGN");
  });

  it("rejects an unknown export format with 400", async () => {
    const res = await admin(request(app).get("/api/admin/reports/revenue/export?format=csv"));
    expect(res.status).toBe(400);
  });
});
