import type { UserRole } from "@prisma/client";
import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY, hashPassword, issueToken, userJson } from "../src/auth";

// Phase 3 (airline operations) — Modules B, G, H + crew assignments.
// Airports/routes/aircraft/flights are created with unique codes,
// registrations and SA9xx flight numbers, and everything this file
// creates is removed in afterAll so the shared seeded database is left
// exactly as the other suites expect it.

const key = (r: request.Test) => r.set("x-admin-key", ADMIN_API_KEY);

function at(daysFromNow: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, minute, 0, 0);
  return d;
}

afterAll(async () => {
  await prisma.crewAssignment.deleteMany();
  await prisma.payment.deleteMany({ where: { booking: { flight: { flightNumber: { startsWith: "SA9" } } } } });
  await prisma.booking.deleteMany({ where: { flight: { flightNumber: { startsWith: "SA9" } } } });
  await prisma.flight.deleteMany({ where: { flightNumber: { startsWith: "SA9" } } });
  await prisma.aircraftMaintenanceRecord.deleteMany({
    where: { aircraft: { registration: { startsWith: "TEST-" } } },
  });
  await prisma.aircraft.deleteMany({ where: { registration: { startsWith: "TEST-" } } });
  await prisma.route.deleteMany({ where: { originCode: { in: ["TAA", "TBB", "TCC"] } } });
  await prisma.airport.deleteMany({ where: { code: { in: ["TAA", "TBB", "TCC"] } } });
  await prisma.employee.deleteMany({ where: { user: { email: { contains: "phase3ops" } } } });
  await prisma.user.deleteMany({ where: { email: { contains: "phase3ops" } } });
});

async function createAirport(code: string, country = "Nigeria") {
  const res = await key(request(app).post("/api/admin/airports")).send({
    code, city: `City ${code}`, name: `${code} Intl`, country,
  });
  expect(res.status).toBe(201);
  return res.body.airport;
}

async function createAircraft(registration: string, overrides: Record<string, unknown> = {}) {
  const res = await key(request(app).post("/api/admin/aircraft")).send({
    registration, model: "737-800", manufacturer: "Boeing", category: "NARROW_BODY", totalSeats: 200, ...overrides,
  });
  expect(res.status).toBe(201);
  return res.body.aircraft;
}

async function createFlight(overrides: Record<string, unknown> = {}) {
  const dep = at(40, 8);
  const res = await key(request(app).post("/api/admin/flights")).send({
    flightNumber: "SA901",
    airline: "Skyline Air",
    origin: "LOS",
    destination: "ABV",
    departureAt: dep.toISOString(),
    arrivalAt: new Date(dep.getTime() + 70 * 60000).toISOString(),
    price: 50000,
    totalSeats: 120,
    ...overrides,
  });
  return res;
}

async function createStaff(email: string, role: string, category: string) {
  const res = await key(request(app).post("/api/admin/employees")).send({
    firstName: "Crew", lastName: role, email, password: "password123", role,
    department: "Flight Operations", position: role, category,
  });
  expect(res.status).toBe(201);
  return res.body.employee;
}

let seq = 0;
async function tokenForRole(role: string): Promise<string> {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      firstName: "Role", lastName: role, email: `phase3ops-role-${seq}@example.com`, role: role as UserRole,
      passwordHash: await hashPassword("password123"),
    },
  });
  return issueToken(userJson(user));
}

describe("airports as data (Module H)", () => {
  it("GET /api/airports is served from the database with the seeded network", async () => {
    const res = await request(app).get("/api/airports");
    expect(res.status).toBe(200);
    expect(res.body.airports).toHaveLength(11);
    expect(res.body.airports.map((a: { code: string }) => a.code)).toContain("LOS");
    expect(res.body.airports[0]).toHaveProperty("id");
  });

  it("creates, normalises and rejects duplicate/invalid airport codes", async () => {
    const created = await createAirport("taa");
    expect(created.code).toBe("TAA");

    const dup = await key(request(app).post("/api/admin/airports")).send({
      code: "TAA", city: "Other", name: "Other Intl", country: "Nigeria",
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("AIRPORT_CODE_TAKEN");

    const invalid = await key(request(app).post("/api/admin/airports")).send({
      code: "TO", city: "X", name: "Y", country: "Z",
    });
    expect(invalid.status).toBe(400);

    const noKey = await request(app).post("/api/admin/airports").send({
      code: "TDD", city: "X", name: "Y", country: "Z",
    });
    expect(noKey.status).toBe(401);
  });

  it("patches an airport but refuses to change its code, and refuses to delete an airport in use", async () => {
    const taa = await prisma.airport.findUnique({ where: { code: "TAA" } });
    const patched = await key(request(app).patch(`/api/admin/airports/${taa!.id}`)).send({ city: "Test City" });
    expect(patched.status).toBe(200);
    expect(patched.body.airport.city).toBe("Test City");

    const codeChange = await key(request(app).patch(`/api/admin/airports/${taa!.id}`)).send({ code: "TZZ" });
    expect(codeChange.status).toBe(400);

    const los = await prisma.airport.findUnique({ where: { code: "LOS" } });
    const inUse = await key(request(app).delete(`/api/admin/airports/${los!.id}`));
    expect(inUse.status).toBe(409);
    expect(inUse.body.error.code).toBe("AIRPORT_IN_USE");
  });
});

describe("routes as data (Module H)", () => {
  it("creates routes with the derived international flag and validates the pair", async () => {
    await createAirport("TBB", "Ghana");
    await createAirport("TCC", "Nigeria");

    const intl = await key(request(app).post("/api/admin/routes")).send({
      origin: "TAA", destination: "TBB", distanceKm: 500, estimatedDurationMinutes: 90,
    });
    expect(intl.status).toBe(201);
    expect(intl.body.route.isInternational).toBe(true);
    expect(intl.body.route.type).toBe("INTERNATIONAL");

    const domestic = await key(request(app).post("/api/admin/routes")).send({
      origin: "TAA", destination: "TCC", estimatedDurationMinutes: 60,
    });
    expect(domestic.status).toBe(201);
    expect(domestic.body.route.isInternational).toBe(false);

    const same = await key(request(app).post("/api/admin/routes")).send({
      origin: "TAA", destination: "TAA", estimatedDurationMinutes: 60,
    });
    expect(same.status).toBe(400);
    expect(same.body.error.code).toBe("INVALID_ROUTE");

    const unknown = await key(request(app).post("/api/admin/routes")).send({
      origin: "TAA", destination: "ZZZ", estimatedDurationMinutes: 60,
    });
    expect(unknown.status).toBe(400);

    const dup = await key(request(app).post("/api/admin/routes")).send({
      origin: "TAA", destination: "TBB", estimatedDurationMinutes: 90,
    });
    expect(dup.status).toBe(409);

    const badDuration = await key(request(app).post("/api/admin/routes")).send({
      origin: "TBB", destination: "TAA", estimatedDurationMinutes: 0,
    });
    expect(badDuration.status).toBe(400);
  });

  it("links flights to the route catalogue and unlinks them when the route is deleted", async () => {
    const flight = await createFlight({ flightNumber: "SA902", origin: "TAA", destination: "TBB" });
    expect(flight.status).toBe(201);
    expect(flight.body.routeId).toBeTruthy();

    const route = await prisma.route.findUnique({
      where: { originCode_destinationCode: { originCode: "TAA", destinationCode: "TBB" } },
    });
    const del = await key(request(app).delete(`/api/admin/routes/${route!.id}`));
    expect(del.status).toBe(200);

    const after = await request(app).get(`/api/flights/${flight.body.id}`);
    expect(after.body.routeId).toBeNull();
  });
});

describe("aircraft fleet + maintenance (Module G)", () => {
  it("registers aircraft, rejects duplicate registrations and validates capacity", async () => {
    const a = await createAircraft("TEST-001");
    expect(a.status).toBe("AVAILABLE");
    expect(a.nextMaintenance).toBeNull();

    const dup = await key(request(app).post("/api/admin/aircraft")).send({
      registration: "TEST-001", model: "A320", manufacturer: "Airbus", category: "NARROW_BODY", totalSeats: 180,
    });
    expect(dup.status).toBe(409);

    const bad = await key(request(app).post("/api/admin/aircraft")).send({
      registration: "TEST-00X", model: "A320", manufacturer: "Airbus", category: "NARROW_BODY", totalSeats: 0,
    });
    expect(bad.status).toBe(400);
  });

  it("tracks maintenance with derived status and a next-due reminder", async () => {
    const a = await createAircraft("TEST-003");
    const overdue = await key(request(app).post(`/api/admin/aircraft/${a.id}/maintenance`)).send({
      title: "Overdue inspection", kind: "INSPECTION", dueAt: at(-2, 9).toISOString(),
    });
    expect(overdue.status).toBe(201);
    expect(overdue.body.maintenance.status).toBe("OVERDUE");

    const future = await key(request(app).post(`/api/admin/aircraft/${a.id}/maintenance`)).send({
      title: "Future check", kind: "SCHEDULED", dueAt: at(20, 9).toISOString(),
    });
    expect(future.body.maintenance.status).toBe("SCHEDULED");

    const list = await key(request(app).get("/api/admin/aircraft"));
    const mine = list.body.aircraft.find((x: { registration: string }) => x.registration === "TEST-003");
    expect(mine.maintenanceOverdue).toBe(true);
    expect(mine.nextMaintenance.title).toBe("Overdue inspection");

    const completed = await key(request(app).patch(`/api/admin/maintenance/${overdue.body.maintenance.id}`)).send({ completed: true });
    expect(completed.status).toBe(200);
    expect(completed.body.maintenance.status).toBe("COMPLETED");
    expect(completed.body.maintenance.completedAt).toBeTruthy();

    const badKind = await key(request(app).post(`/api/admin/aircraft/${a.id}/maintenance`)).send({
      title: "Nope", kind: "PAINT", dueAt: at(5, 9).toISOString(),
    });
    expect(badKind.status).toBe(400);
  });

  it("enforces fleet permissions for staff tokens", async () => {
    const finance = await tokenForRole("FINANCE_MANAGER");
    const res = await request(app).get("/api/admin/aircraft").set("Authorization", `Bearer ${finance}`);
    expect(res.status).toBe(403);
    const fleetMgr = await tokenForRole("FLEET_MANAGER");
    const ok = await request(app).get("/api/admin/aircraft").set("Authorization", `Bearer ${fleetMgr}`);
    expect(ok.status).toBe(200);
  });
});

describe("flight CRUD + scheduling (Module B)", () => {
  it("creates a flight linked to its route and rejects invalid input", async () => {
    const ok = await createFlight({ flightNumber: "SA903" });
    expect(ok.status).toBe(201);
    expect(ok.body.status).toBe("SCHEDULED");
    expect(ok.body.availableSeats).toBe(120);
    expect(ok.body.routeId).toBeTruthy(); // LOS→ABV exists in the seeded catalogue

    const negPrice = await createFlight({ flightNumber: "SA904", price: -5 });
    expect(negPrice.status).toBe(400);
    const noSeats = await createFlight({ flightNumber: "SA904", totalSeats: 0 });
    expect(noSeats.status).toBe(400);
    const sameAirport = await createFlight({ flightNumber: "SA904", destination: "LOS" });
    expect(sameAirport.status).toBe(400);
    const badTimes = await createFlight({
      flightNumber: "SA904",
      departureAt: at(41, 10).toISOString(),
      arrivalAt: at(41, 9).toISOString(),
    });
    expect(badTimes.status).toBe(400);
    const unknownAirport = await createFlight({ flightNumber: "SA904", destination: "ZZZ" });
    expect(unknownAirport.status).toBe(400);
  });

  it("rejects a duplicate flight number on the same date but allows it on another date", async () => {
    const dup = await createFlight({ flightNumber: "SA903" });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("DUPLICATE_FLIGHT");
    const otherDay = await createFlight({
      flightNumber: "SA903",
      departureAt: at(45, 8).toISOString(),
      arrivalAt: at(45, 9, 10).toISOString(),
    });
    expect(otherDay.status).toBe(201);
  });

  it("edits a flight, preserves sold seats, and refuses status changes through PATCH", async () => {
    const created = await createFlight({ flightNumber: "SA905" });
    const id = created.body.id;
    // Sell 2 seats through the real booking flow.
    const booking = await request(app).post("/api/bookings").send({
      flightId: id, seats: 2,
      passenger: { firstName: "Phase", lastName: "Three", email: "phase3ops-buyer@example.com" },
    });
    expect(booking.status).toBe(201);

    const edited = await key(request(app).patch(`/api/admin/flights/${id}`)).send({ price: 61000, totalSeats: 100 });
    expect(edited.status).toBe(200);
    expect(edited.body.price).toBe("61000.00");
    expect(edited.body.totalSeats).toBe(100);
    expect(edited.body.availableSeats).toBe(98);

    const shrink = await key(request(app).patch(`/api/admin/flights/${id}`)).send({ totalSeats: 1 });
    expect(shrink.status).toBe(409);
    expect(shrink.body.error.code).toBe("SEATS_SOLD_CONFLICT");

    const statusViaPatch = await key(request(app).patch(`/api/admin/flights/${id}`)).send({ status: "CANCELLED" });
    expect(statusViaPatch.status).toBe(400);
  });

  it("enforces aircraft capacity, availability and overlap conflicts on assignment", async () => {
    const aircraft = await createAircraft("TEST-010");
    const f1 = await createFlight({
      flightNumber: "SA906", aircraftId: aircraft.id,
      departureAt: at(50, 8).toISOString(), arrivalAt: at(50, 10).toISOString(),
    });
    expect(f1.status).toBe(201);
    expect(f1.body.aircraftRegistration).toBe("TEST-010");

    const overlap = await createFlight({
      flightNumber: "SA907", aircraftId: aircraft.id,
      departureAt: at(50, 9).toISOString(), arrivalAt: at(50, 11).toISOString(),
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.code).toBe("AIRCRAFT_CONFLICT");

    const free = await createFlight({
      flightNumber: "SA907", aircraftId: aircraft.id,
      departureAt: at(50, 12).toISOString(), arrivalAt: at(50, 14).toISOString(),
    });
    expect(free.status).toBe(201);

    const tooBig = await createFlight({ flightNumber: "SA908", aircraftId: aircraft.id, totalSeats: 250 });
    expect(tooBig.status).toBe(409);
    expect(tooBig.body.error.code).toBe("AIRCRAFT_CAPACITY_CONFLICT");

    const grounded = await createAircraft("TEST-011", { status: "UNDER_MAINTENANCE" });
    const unavail = await createFlight({ flightNumber: "SA908", aircraftId: grounded.id });
    expect(unavail.status).toBe(409);
    expect(unavail.body.error.code).toBe("AIRCRAFT_UNAVAILABLE");
  });

  it("walks the status lifecycle and rejects invalid transitions", async () => {
    const created = await createFlight({ flightNumber: "SA909" });
    const id = created.body.id;
    const setStatus = (status: string) =>
      key(request(app).post(`/api/admin/flights/${id}/status`)).send({ status });

    expect((await setStatus("LANDED")).status).toBe(409);
    expect((await setStatus("BOARDING")).status).toBe(200);
    expect((await setStatus("IN_TRANSIT")).status).toBe(409);
    expect((await setStatus("DEPARTED")).status).toBe(200);
    expect((await setStatus("IN_TRANSIT")).status).toBe(200);
    expect((await setStatus("LANDED")).status).toBe(200);
    const done = await setStatus("COMPLETED");
    expect(done.status).toBe(200);
    expect(done.body.status).toBe("COMPLETED");
    expect((await setStatus("SCHEDULED")).status).toBe(409);
    expect((await setStatus("NOPE")).status).toBe(400);

    // Cancellation is reachable from a pre-departure state and is terminal.
    const c = await createFlight({ flightNumber: "SA910" });
    const cancelled = await key(request(app).post(`/api/admin/flights/${c.body.id}/status`)).send({ status: "CANCELLED" });
    expect(cancelled.status).toBe(200);
    const after = await key(request(app).post(`/api/admin/flights/${c.body.id}/status`)).send({ status: "BOARDING" });
    expect(after.status).toBe(409);

    // Staff permission: a Pilot may read flights but not transition them.
    const pilot = await tokenForRole("PILOT");
    const denied = await request(app).post(`/api/admin/flights/${id}/status`)
      .set("Authorization", `Bearer ${pilot}`).send({ status: "DELAYED" });
    expect(denied.status).toBe(403);
  });
});

describe("crew assignments (Module I)", () => {
  it("assigns qualified crew and enforces qualification, captain and overlap rules", async () => {
    const pilot = await createStaff("phase3ops-pilot@example.com", "PILOT", "PILOT");
    const pilot2 = await createStaff("phase3ops-pilot2@example.com", "PILOT", "PILOT");
    const cabin = await createStaff("phase3ops-cabin@example.com", "CABIN_CREW", "CABIN_CREW");
    const ground = await createStaff("phase3ops-ground@example.com", "CHECK_IN_OFFICER", "GROUND_OPERATIONS");

    const flight = await createFlight({
      flightNumber: "SA911",
      departureAt: at(60, 8).toISOString(), arrivalAt: at(60, 10).toISOString(),
    });
    const fid = flight.body.id;
    const assign = (employeeId: string, roleOnFlight: string) =>
      key(request(app).post(`/api/admin/flights/${fid}/crew`)).send({ employeeId, roleOnFlight });

    const captain = await assign(pilot.id, "CAPTAIN");
    expect(captain.status).toBe(201);
    expect(captain.body.assignment.employee.employeeId).toBe(pilot.employeeId);

    const secondCaptain = await assign(pilot2.id, "CAPTAIN");
    expect(secondCaptain.status).toBe(409);
    expect(secondCaptain.body.error.code).toBe("ROLE_FILLED");

    const fo = await assign(pilot2.id, "FIRST_OFFICER");
    expect(fo.status).toBe(201);

    const dup = await assign(pilot.id, "FIRST_OFFICER");
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("ALREADY_ASSIGNED");

    const unqualified = await assign(ground.id, "CAPTAIN");
    expect(unqualified.status).toBe(409);
    expect(unqualified.body.error.code).toBe("NOT_QUALIFIED");

    const cabinOk = await assign(cabin.id, "CABIN_CREW");
    expect(cabinOk.status).toBe(201);

    // Overlapping flight for the same pilot → conflict.
    const overlapping = await createFlight({
      flightNumber: "SA912",
      departureAt: at(60, 9).toISOString(), arrivalAt: at(60, 11).toISOString(),
    });
    const conflict = await key(request(app).post(`/api/admin/flights/${overlapping.body.id}/crew`))
      .send({ employeeId: pilot.id, roleOnFlight: "CAPTAIN" });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("CREW_CONFLICT");

    // List + remove.
    const list = await key(request(app).get(`/api/admin/flights/${fid}/crew`));
    expect(list.body.crew).toHaveLength(3);
    const assignmentId = list.body.crew[0].id;
    const removed = await key(request(app).delete(`/api/admin/flights/${fid}/crew/${assignmentId}`));
    expect(removed.status).toBe(200);
    const listAfter = await key(request(app).get(`/api/admin/flights/${fid}/crew`));
    expect(listAfter.body.crew).toHaveLength(2);
  });

  it("enforces the internal duty-time guardrail across a 24h window", async () => {
    const pilot = await createStaff("phase3ops-duty@example.com", "PILOT", "PILOT");
    // 10-hour block, then a separate 6-hour block later the same day:
    // 16h total inside the window exceeds the 14h internal guardrail.
    const long1 = await createFlight({
      flightNumber: "SA913",
      departureAt: at(70, 6).toISOString(), arrivalAt: at(70, 16).toISOString(),
    });
    const first = await key(request(app).post(`/api/admin/flights/${long1.body.id}/crew`))
      .send({ employeeId: pilot.id, roleOnFlight: "CAPTAIN" });
    expect(first.status).toBe(201);

    const long2 = await createFlight({
      flightNumber: "SA914",
      departureAt: at(70, 18).toISOString(), arrivalAt: at(71, 0).toISOString(),
    });
    const second = await key(request(app).post(`/api/admin/flights/${long2.body.id}/crew`))
      .send({ employeeId: pilot.id, roleOnFlight: "CAPTAIN" });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("DUTY_LIMIT_EXCEEDED");
  });

  it("rejects assigning a non-active employee", async () => {
    const onLeave = await createStaff("phase3ops-leave@example.com", "PILOT", "PILOT");
    const patched = await key(request(app).patch(`/api/admin/employees/${onLeave.id}`)).send({ status: "ON_LEAVE" });
    expect(patched.status).toBe(200);
    const flight = await createFlight({ flightNumber: "SA915" });
    const res = await key(request(app).post(`/api/admin/flights/${flight.body.id}/crew`))
      .send({ employeeId: onLeave.id, roleOnFlight: "CAPTAIN" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMPLOYEE_NOT_ACTIVE");
  });
});
