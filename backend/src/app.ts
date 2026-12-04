import express, { Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { prisma } from "./prisma";
import { generateBookingReference } from "./utils/reference";
import {
  hashPassword,
  verifyPassword,
  issueToken,
  userJson,
  optionalAuth,
  requireAuth,
} from "./auth";
import { requireAdminOrPermission, canonicalRole } from "./rbac";
import { recordAudit, auditActor } from "./audit";
import {
  STAFF_ROLES,
  isStaffRole,
  isEmployeeCategory,
  isEmployeeStatus,
  generateEmployeeId,
  employeeJson,
  actorMayManageSuperAdmin,
} from "./employees";
import { openApiSpec, docsHtml } from "./openapi";

export const app = express();
// Phase 1 close-out hardening: secure headers (helmet) + CORS for the
// existing frontend (cors() defaults, unchanged behaviour) + JSON body.
app.use(helmet());
app.use(cors());
app.use(express.json());

// Rate limiting (spec §7). Limits are per-IP and env-tunable; the 429
// response uses the standard error envelope.
function rateLimitedHandler(_req: Request, res: Response) {
  return error(res, 429, "RATE_LIMITED", "Too many requests. Please wait a while and try again.");
}
function intEnv(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
}
// Strict on login: credential-stuffing protection.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: intEnv("AUTH_LOGIN_RATE_LIMIT_MAX", 20),
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitedHandler,
});
// Booking creation: generous for real users, stops inventory abuse.
const bookingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: intEnv("BOOKING_RATE_LIMIT_MAX", 30),
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitedHandler,
});

function error(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

function money(n: number): string {
  return n.toFixed(2);
}

// The schema has no aircraft column in this build, so the aircraft type is
// derived deterministically from the route (mirrors the seed's per-leg
// assignments): long-haul widebodies, A321neo on the Accra regional route,
// E195-E2 on thinner domestic routes, 737s on the trunk.
const LONG_HAUL = new Set(["LHR", "DXB", "JFK", "ATL", "JNB"]);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function aircraftFor(f: any): string {
  const { origin, destination, flightNumber } = f;
  if (LONG_HAUL.has(origin) || LONG_HAUL.has(destination)) {
    const n = parseInt(String(flightNumber).replace(/\D/g, ""), 10) || 0;
    return n % 4 < 2 ? "Airbus A330-300" : "Boeing 787-9";
  }
  if (origin === "ACC" || destination === "ACC") return "Airbus A321neo";
  if (origin === "KAN" || destination === "KAN") {
    return origin === "ABV" || destination === "ABV" ? "Embraer E195-E2" : "Boeing 737-700";
  }
  if (origin === "PHC" || destination === "PHC" || origin === "ENU" || destination === "ENU") {
    return "Embraer E195-E2";
  }
  return "Boeing 737-800";
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function flightJson(f: any) {
  return {
    id: f.id,
    flightNumber: f.flightNumber,
    airline: f.airline,
    origin: f.origin,
    destination: f.destination,
    departureAt: f.departureAt.toISOString(),
    arrivalAt: f.arrivalAt.toISOString(),
    durationMinutes: Math.round((f.arrivalAt.getTime() - f.departureAt.getTime()) / 60000),
    price: money(f.price),
    currency: f.currency,
    aircraft: aircraftFor(f),
    totalSeats: f.totalSeats,
    availableSeats: f.availableSeats,
    status: f.status,
  };
}

// Deterministic departure gate derived from the flight number, so the
// boarding pass is stable for a flight without a gate-management system.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function gateFor(f: any): string {
  const n = parseInt(String(f.flightNumber).replace(/\D/g, ""), 10) || 0;
  return `${"ABCD"[n % 4]}${(n % 12) + 1}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bookingJson(b: any) {
  const payment = b.payments?.[0] ?? null;
  return {
    reference: b.reference,
    status: b.status,
    seats: b.seats,
    totalAmount: money(b.totalAmount),
    currency: b.currency,
    // Phase 3 check-in state (null until the booking is checked in).
    checkIn: b.checkedInAt
      ? {
          seat: b.seat,
          gate: gateFor(b.flight),
          checkedInAt: b.checkedInAt.toISOString(),
          boardingAt: new Date(b.flight.departureAt.getTime() - 40 * 60000).toISOString(),
        }
      : null,
    passenger: {
      firstName: b.user.firstName,
      lastName: b.user.lastName,
      email: b.user.email,
    },
    flight: flightJson(b.flight),
    // Payment is a STUB in this build (docs/mvp-scope.md): a record is
    // created so the flow and dashboard can show its status, but no real
    // payment provider is integrated and no money is ever collected.
    payment: payment
      ? {
          status: payment.status,
          provider: payment.provider,
          amount: money(payment.amount),
          currency: payment.currency,
          collected: false,
        }
      : null,
    createdAt: b.createdAt.toISOString(),
  };
}

const bookingInclude = {
  user: true,
  flight: true,
  payments: { orderBy: { createdAt: "desc" as const }, take: 1 },
};

app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", service: "skyline-air-backend" });
});

// API documentation (Phase 2, spec §9): the OpenAPI document is built in
// src/openapi.ts and served here; /api/docs is a small landing page that
// links it. Public, like /health — the document describes the contract
// and contains no secrets or values.
app.get("/openapi.json", (_req: Request, res: Response) => {
  res.json(openApiSpec);
});

app.get("/api/docs", (_req: Request, res: Response) => {
  res.type("html").send(docsHtml());
});

// Airport directory for the network Skyline Air serves in this build.
// Codes match the seeded flight data; the frontend uses this to label
// search fields and results (and falls back to its own copy offline).
export const AIRPORTS = [
  { code: "LOS", city: "Lagos", name: "Murtala Muhammed Intl", country: "Nigeria" },
  { code: "ABV", city: "Abuja", name: "Nnamdi Azikiwe Intl", country: "Nigeria" },
  { code: "PHC", city: "Port Harcourt", name: "Port Harcourt Intl", country: "Nigeria" },
  { code: "KAN", city: "Kano", name: "Mallam Aminu Kano Intl", country: "Nigeria" },
  { code: "ENU", city: "Enugu", name: "Akanu Ibiam Intl", country: "Nigeria" },
  { code: "ACC", city: "Accra", name: "Kotoka Intl", country: "Ghana" },
  { code: "LHR", city: "London", name: "Heathrow", country: "United Kingdom" },
  { code: "DXB", city: "Dubai", name: "Dubai Intl", country: "UAE" },
  { code: "JFK", city: "New York", name: "John F. Kennedy Intl", country: "United States" },
  { code: "ATL", city: "Atlanta", name: "Hartsfield–Jackson Intl", country: "United States" },
  { code: "JNB", city: "Johannesburg", name: "O.R. Tambo Intl", country: "South Africa" },
];

app.get("/api/airports", (_req: Request, res: Response) => {
  res.json({ airports: AIRPORTS });
});

// ---------------------------------------------------------------------------
// Passenger accounts (Phase 3). Register/login issue a JWT; bookings made
// while signed in are linked to the account and listed by /api/auth/bookings.
// Guest booking (no token) is unchanged.
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

app.post("/api/auth/register", async (req: Request, res: Response) => {
  const { firstName, lastName, email, password, phone } = req.body ?? {};
  if (
    !firstName || !lastName ||
    typeof email !== "string" || !EMAIL_RE.test(email) ||
    typeof password !== "string" || password.length < 8
  ) {
    return error(res, 400, "VALIDATION_ERROR", "firstName, lastName, a valid email and a password of at least 8 characters are required.");
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing?.passwordHash) {
    return error(res, 409, "EMAIL_TAKEN", "An account with this email already exists. Please sign in instead.");
  }
  const passwordHash = await hashPassword(password);
  // A guest passenger record with this email (created by an earlier guest
  // booking) is claimed: same record, now with credentials — its bookings
  // stay attached.
  const user = existing
    ? await prisma.user.update({
        where: { id: existing.id },
        data: { firstName, lastName, phone: phone ?? existing.phone, passwordHash },
      })
    : await prisma.user.create({
        data: { firstName, lastName, email, phone: phone ?? null, passwordHash },
      });
  const u = userJson(user);
  return res.status(201).json({ token: issueToken(u), user: u });
});

app.post("/api/auth/login", loginLimiter, async (req: Request, res: Response) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    return error(res, 400, "VALIDATION_ERROR", "email and password are required.");
  }
  const user = await prisma.user.findUnique({ where: { email } });
  // One generic message: never reveal whether the email or password failed.
  if (!user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    return error(res, 401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
  }
  const u = userJson(user);
  return res.json({ token: issueToken(u), user: u });
});

app.get("/api/auth/me", requireAuth, (req: Request, res: Response) => {
  return res.json({ user: req.authUser });
});

app.get("/api/auth/bookings", requireAuth, async (req: Request, res: Response) => {
  const bookings = await prisma.booking.findMany({
    where: { userId: req.authUser!.id },
    orderBy: { createdAt: "desc" },
    include: bookingInclude,
  });
  return res.json({ bookings: bookings.map(bookingJson) });
});

function dayRange(dateStr: string): { start: Date; end: Date } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const start = new Date(`${dateStr}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

async function searchFlights(origin: string, destination: string, dateStr: string, passengers: number) {
  const range = dayRange(dateStr);
  if (!range) return null;
  const flights = await prisma.flight.findMany({
    where: {
      origin,
      destination,
      departureAt: { gte: range.start, lt: range.end },
      availableSeats: { gte: passengers },
      status: { not: "CANCELLED" },
    },
    orderBy: { departureAt: "asc" },
  });
  return flights;
}

app.get("/api/flights/search", async (req: Request, res: Response) => {
  const { origin, destination, date, returnDate } = req.query as Record<string, string | undefined>;
  const tripType = (req.query.tripType as string) || "ONE_WAY";
  const passengers = Number(req.query.passengers ?? 1);

  if (!origin || !destination || !date || !dayRange(date) || !Number.isInteger(passengers) || passengers < 1) {
    return error(res, 400, "INVALID_SEARCH_PARAMS", "origin, destination and a valid date (YYYY-MM-DD) are required, and passengers must be a positive integer.");
  }
  if (tripType !== "ONE_WAY" && tripType !== "ROUND_TRIP") {
    return error(res, 400, "INVALID_SEARCH_PARAMS", "tripType must be ONE_WAY or ROUND_TRIP.");
  }
  if (tripType === "ROUND_TRIP" && (!returnDate || !dayRange(returnDate))) {
    return error(res, 400, "INVALID_SEARCH_PARAMS", "returnDate (YYYY-MM-DD) is required for round-trip search.");
  }

  let outbound = await searchFlights(origin, destination, date, passengers);
  if (!outbound) return error(res, 400, "INVALID_SEARCH_PARAMS", "Invalid date.");

  // Optional filters (FR-S5): price, airline, duration.
  const maxPrice = req.query.maxPrice ? Number(req.query.maxPrice) : null;
  const airline = (req.query.airline as string) || null;
  const maxDuration = req.query.maxDurationMinutes ? Number(req.query.maxDurationMinutes) : null;
  const applyFilters = (list: NonNullable<typeof outbound>) =>
    list.filter((f) => {
      if (maxPrice !== null && f.price > maxPrice) return false;
      if (airline && f.airline !== airline) return false;
      if (maxDuration !== null && (f.arrivalAt.getTime() - f.departureAt.getTime()) / 60000 > maxDuration) return false;
      return true;
    });
  outbound = applyFilters(outbound);

  let ret: NonNullable<Awaited<ReturnType<typeof searchFlights>>> = [];
  if (tripType === "ROUND_TRIP") {
    const found = await searchFlights(destination, origin, returnDate as string, passengers);
    if (found) ret = applyFilters(found);
  }

  return res.json({ outbound: outbound.map(flightJson), return: (ret ?? []).map(flightJson) });
});

app.get("/api/flights/:id", async (req: Request, res: Response) => {
  const flight = await prisma.flight.findUnique({ where: { id: req.params.id } });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  return res.json(flightJson(flight));
});

app.post("/api/bookings", bookingLimiter, optionalAuth, async (req: Request, res: Response) => {
  const { flightId, seats, passenger } = req.body ?? {};
  // Signed-in passengers book under their account (passenger block may be
  // omitted — the account supplies name/email). Guests must supply it, as
  // before Phase 3.
  const account = req.authUser;
  if (
    !flightId ||
    !Number.isInteger(seats) ||
    seats < 1 ||
    (!account &&
      (!passenger?.firstName ||
        !passenger?.lastName ||
        !passenger?.email ||
        typeof passenger.email !== "string" ||
        !passenger.email.includes("@")))
  ) {
    return error(res, 400, "VALIDATION_ERROR", "flightId, a positive integer seats, and passenger firstName, lastName and a valid email are required.");
  }

  const flight = await prisma.flight.findUnique({ where: { id: flightId } });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  if (flight.status === "CANCELLED") return error(res, 409, "FLIGHT_NOT_BOOKABLE", "This flight is cancelled and cannot be booked.");
  if (flight.availableSeats < seats) return error(res, 409, "INSUFFICIENT_SEATS", "This flight does not have enough available seats.");

  const user = account
    ? await prisma.user.findUnique({ where: { id: account.id } })
    : await prisma.user.upsert({
        where: { email: passenger.email },
        update: { firstName: passenger.firstName, lastName: passenger.lastName, phone: passenger.phone ?? undefined },
        create: {
          firstName: passenger.firstName,
          lastName: passenger.lastName,
          email: passenger.email,
          phone: passenger.phone ?? null,
        },
      });
  if (!user) return error(res, 401, "INVALID_TOKEN", "Your session has expired or is invalid. Please sign in again.");

  // Generate a unique booking reference (retry on the rare collision).
  let reference = generateBookingReference();
  for (let attempt = 0; attempt < 10; attempt++) {
    const existing = await prisma.booking.findUnique({ where: { reference } });
    if (!existing) break;
    reference = generateBookingReference();
  }

  const booking = await prisma.$transaction(async (tx) => {
    const fresh = await tx.flight.findUnique({ where: { id: flightId } });
    if (!fresh || fresh.availableSeats < seats) {
      throw new Error("INSUFFICIENT_SEATS");
    }
    await tx.flight.update({
      where: { id: flightId },
      data: { availableSeats: { decrement: seats } },
    });
    const created = await tx.booking.create({
      data: {
        reference,
        userId: user.id,
        flightId,
        seats,
        totalAmount: fresh.price * seats,
        currency: fresh.currency,
        status: "CONFIRMED",
      },
    });
    // Payment STUB: record the intent only. No provider is integrated and
    // no money is collected in this build (docs/mvp-scope.md).
    await tx.payment.create({
      data: {
        bookingId: created.id,
        amount: fresh.price * seats,
        currency: fresh.currency,
        status: "PENDING",
        provider: "STUB",
      },
    });
    return tx.booking.findUnique({
      where: { id: created.id },
      include: bookingInclude,
    });
  }).catch((e: Error) => {
    if (e.message === "INSUFFICIENT_SEATS") return null;
    throw e;
  });

  if (!booking) return error(res, 409, "INSUFFICIENT_SEATS", "This flight does not have enough available seats.");
  return res.status(201).json(bookingJson(booking));
});

app.get("/api/bookings/:reference", async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  return res.json(bookingJson(booking));
});

app.post("/api/bookings/:reference/cancel", async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");

  if (booking.status === "CANCELLED") {
    return res.json(bookingJson(booking)); // idempotent (FR-B7)
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.flight.update({
      where: { id: booking.flightId },
      data: { availableSeats: { increment: booking.seats } },
    });
    // Void the payment stub alongside the booking (nothing was collected,
    // so this is a status change only — never a refund).
    await tx.payment.updateMany({
      where: { bookingId: booking.id, status: "PENDING" },
      data: { status: "CANCELLED" },
    });
    // Cancel rule (Phase 3): cancelling a CHECKED_IN booking cancels its
    // check-in in the same action — the assigned seat is released and the
    // check-in timestamp cleared, so no separate "undo check-in" step is
    // needed before cancelling.
    return tx.booking.update({
      where: { id: booking.id },
      data: { status: "CANCELLED", seat: null, checkedInAt: null },
      include: bookingInclude,
    });
  });

  return res.json(bookingJson(updated));
});

// ---------------------------------------------------------------------------
// Online check-in (Phase 3). Window: for this demo build, check-in is open
// from booking until departure (stated in the UI) — a production build
// would open 24–48h before departure. One seat is assigned per booking
// (the booking's named passenger), deterministically and unique per flight
// among checked-in bookings.
// ---------------------------------------------------------------------------

function seatLabel(index: number): string {
  const row = Math.floor(index / 6) + 1;
  return `${row}${"ABCDEF"[index % 6]}`;
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

app.post("/api/bookings/:reference/check-in", async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  if (booking.status === "CHECKED_IN") {
    return error(res, 409, "ALREADY_CHECKED_IN", "This booking is already checked in.");
  }
  if (booking.status !== "CONFIRMED") {
    return error(res, 409, "NOT_CHECKABLE", `A ${booking.status.toLowerCase()} booking cannot be checked in.`);
  }
  if (booking.flight.departureAt.getTime() <= Date.now()) {
    return error(res, 409, "FLIGHT_DEPARTED", "This flight has already departed; check-in is closed.");
  }

  // Pick a seat: start from a reference-derived offset in the cabin and
  // walk forward until a seat not held by another checked-in booking on
  // this flight is found.
  const taken = new Set(
    (
      await prisma.booking.findMany({
        where: { flightId: booking.flightId, status: "CHECKED_IN", seat: { not: null } },
        select: { seat: true },
      })
    ).map((b) => b.seat as string),
  );
  const capacity = booking.flight.totalSeats;
  const start = hashCode(booking.reference) % capacity;
  let seat: string | null = null;
  for (let i = 0; i < capacity; i++) {
    const candidate = seatLabel((start + i) % capacity);
    if (!taken.has(candidate)) {
      seat = candidate;
      break;
    }
  }
  if (!seat) return error(res, 409, "NO_SEATS_AVAILABLE", "No seats remain for check-in on this flight.");

  const updated = await prisma.booking.update({
    where: { id: booking.id },
    data: { status: "CHECKED_IN", seat, checkedInAt: new Date() },
    include: bookingInclude,
  });
  return res.json(bookingJson(updated));
});

// ---------------------------------------------------------------------------
// Admin read endpoints (pro-polish pass). Read-only views over the same data
// the booking flow writes, for the operations dashboard. Phase 3: every
// /api/admin/* route requires the admin API key (x-admin-key header,
// ADMIN_API_KEY env — see src/auth.ts). Phase 2 (roadmap §4.3 step 1):
// each route ALSO accepts a staff JWT whose role holds the route's
// permission (requireAdminOrPermission in src/rbac.ts) — the admin key
// keeps working exactly as before, and per-role staff accounts are now
// possible alongside it. The shared key should still be retired in
// favour of staff accounts before production exposure (roadmap §4.3
// step 4).
// ---------------------------------------------------------------------------

app.get("/api/admin/stats", requireAdminOrPermission("admin:dashboard"), async (_req: Request, res: Response) => {
  const now = new Date();
  const [flights, bookings, passengers, revenueAgg, seatsAgg, byStatus, routeGroups] =
    await Promise.all([
      prisma.flight.findMany(),
      prisma.booking.count(),
      prisma.user.count({ where: { role: "PASSENGER" } }),
      prisma.booking.aggregate({
        _sum: { totalAmount: true },
        // Checked-in bookings were confirmed first — still booked value.
        where: { status: { in: ["CONFIRMED", "CHECKED_IN"] } },
      }),
      prisma.booking.aggregate({
        _sum: { seats: true },
        where: { status: { not: "CANCELLED" } },
      }),
      prisma.booking.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.booking.groupBy({
        by: ["flightId"],
        _count: { _all: true },
        _sum: { seats: true },
        where: { status: { not: "CANCELLED" } },
        orderBy: { _count: { flightId: "desc" } },
        take: 5,
      }),
    ]);

  const totalCapacity = flights.reduce((s, f) => s + f.totalSeats, 0);
  const totalAvailable = flights.reduce((s, f) => s + f.availableSeats, 0);
  const seatsSold = seatsAgg._sum.seats ?? 0;

  const topFlights = await prisma.flight.findMany({
    where: { id: { in: routeGroups.map((g) => g.flightId) } },
  });
  const topRoutes = routeGroups.map((g) => {
    const f = topFlights.find((x) => x.id === g.flightId);
    return {
      route: f ? `${f.origin} → ${f.destination}` : g.flightId,
      bookings: g._count._all,
      seats: g._sum.seats ?? 0,
    };
  });

  return res.json({
    totals: {
      flights: flights.length,
      upcomingFlights: flights.filter((f) => f.departureAt >= now && f.status !== "CANCELLED").length,
      bookings,
      passengers,
      seatsSold,
      // Booked value of CONFIRMED bookings. Payments are a stub in this
      // build — this is booking value, not collected revenue.
      bookedRevenue: money(revenueAgg._sum.totalAmount ?? 0),
      currency: flights[0]?.currency ?? "NGN",
    },
    occupancy: {
      capacity: totalCapacity,
      available: totalAvailable,
      soldPercent:
        totalCapacity > 0 ? Math.round(((totalCapacity - totalAvailable) / totalCapacity) * 10000) / 100 : 0,
    },
    bookingsByStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
    topRoutes,
  });
});

app.get("/api/admin/flights", requireAdminOrPermission("admin:dashboard"), async (_req: Request, res: Response) => {
  const flights = await prisma.flight.findMany({
    orderBy: { departureAt: "asc" },
    include: { _count: { select: { bookings: true } } },
  });
  return res.json({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    flights: flights.map((f: any) => ({
      ...flightJson(f),
      bookingsCount: f._count.bookings,
      seatsSold: f.totalSeats - f.availableSeats,
      occupancyPercent:
        f.totalSeats > 0 ? Math.round(((f.totalSeats - f.availableSeats) / f.totalSeats) * 1000) / 10 : 0,
    })),
  });
});

app.get("/api/admin/bookings", requireAdminOrPermission("admin:dashboard"), async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const bookings = await prisma.booking.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    include: bookingInclude,
  });
  return res.json({ bookings: bookings.map(bookingJson) });
});

// ---------------------------------------------------------------------------
// Admin passenger list/search (Phase 2, Module D gap). Permission-gated
// read of passenger data (passengers:read): the admin key is accepted as
// on all /api/admin/* routes, and staff roles holding passengers:read
// (e.g. Check-in Officer, Customer Service Representative) can use their
// own sign-in. This is a permission-gated read of personal data, so it
// is recorded in the audit log (roadmap §4.3 step 3). passwordHash is
// never returned.
// ---------------------------------------------------------------------------

app.get("/api/admin/passengers", requireAdminOrPermission("passengers:read"), async (req: Request, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const passengers = await prisma.user.findMany({
    where: q
      ? {
          OR: [
            { firstName: { contains: q } },
            { lastName: { contains: q } },
            { email: { contains: q } },
          ],
        }
      : undefined,
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { _count: { select: { bookings: true } } },
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({
    actor,
    actorRole,
    action: "passengers.list",
    entity: "User",
    metadata: { query: q || null, returned: passengers.length },
  });
  return res.json({
    passengers: passengers.map((u) => ({
      ...userJson(u),
      phone: u.phone,
      bookingsCount: u._count.bookings,
      hasAccount: Boolean(u.passwordHash),
      createdAt: u.createdAt.toISOString(),
    })),
  });
});

// Admin per-passenger bookings (Phase 2 remainder, Module D: "admin view
// of a passenger's bookings"). Same gate as the passenger list
// (passengers:read, admin key also accepted) and, like that read of
// personal data, audit-logged. Bookings use the standard bookingJson
// shape — the same formatting (money strings, flight block, payment stub
// state) the rest of the API returns. 404 when the passenger id does not
// exist, so a mistyped id cannot be mistaken for "no bookings".
app.get("/api/admin/passengers/:id/bookings", requireAdminOrPermission("passengers:read"), async (req: Request, res: Response) => {
  const passenger = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!passenger) return error(res, 404, "PASSENGER_NOT_FOUND", "No passenger exists with that id.");
  const bookings = await prisma.booking.findMany({
    where: { userId: passenger.id },
    orderBy: { createdAt: "desc" },
    include: bookingInclude,
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({
    actor,
    actorRole,
    action: "passengers.bookings",
    entity: "User",
    entityId: passenger.id,
    metadata: { returned: bookings.length },
  });
  return res.json({
    passenger: {
      ...userJson(passenger),
      phone: passenger.phone,
      hasAccount: Boolean(passenger.passwordHash),
      createdAt: passenger.createdAt.toISOString(),
    },
    bookings: bookings.map(bookingJson),
  });
});

// Audit log view (Phase 2). Gated by admin:audit (admin key also
// accepted). Returns newest first; metadata is parsed back to an object.
app.get("/api/admin/audit-logs", requireAdminOrPermission("admin:audit"), async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const logs = await prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: limit });
  return res.json({
    auditLogs: logs.map((l) => ({
      id: l.id,
      actor: l.actor,
      actorRole: l.actorRole,
      action: l.action,
      entity: l.entity,
      entityId: l.entityId,
      metadata: l.metadata ? JSON.parse(l.metadata) : null,
      createdAt: l.createdAt.toISOString(),
    })),
  });
});

// ---------------------------------------------------------------------------
// Staff accounts & employee management (Phase 2 completion; spec Module I,
// roadmap §4.3 step 2 + §5 Phase 2 items 3–4).
//
// A staff account is a User row with a staff role (any of the 15 spec
// roles except PASSENGER) and a bcrypt password hash, plus a 1:1 Employee
// profile (src/employees.ts). Staff sign in via the existing
// POST /api/auth/login — the JWT carries the role and RBAC enforces it —
// so no separate staff login exists. Account creation/updates are gated
// by employees:write, reads by employees:read (admin key also accepted,
// as on all /api/admin/* routes), and every mutation is audit-logged.
//
// Policy (roadmap §4.2): only a Super Administrator may create a Super
// Administrator account or modify an existing one; the shared admin key
// is the documented break-glass credential and is exempt. An
// ADMINISTRATOR therefore holds admin:users/employees:write for all
// other roles, exactly as the roadmap's role table specifies.
// ---------------------------------------------------------------------------

const employeeInclude = { user: true };

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

app.post("/api/admin/employees", requireAdminOrPermission("employees:write"), async (req: Request, res: Response) => {
  const { firstName, lastName, email, password, phone, role, department, position, category, status } = req.body ?? {};
  if (
    !isNonEmptyString(firstName) ||
    !isNonEmptyString(lastName) ||
    typeof email !== "string" ||
    !EMAIL_RE.test(email) ||
    typeof password !== "string" ||
    password.length < 8 ||
    !isStaffRole(role) ||
    !isNonEmptyString(department) ||
    !isNonEmptyString(position) ||
    !isEmployeeCategory(category) ||
    (status !== undefined && !isEmployeeStatus(status))
  ) {
    return error(
      res, 400, "VALIDATION_ERROR",
      `firstName, lastName, a valid email, a password of at least 8 characters, a staff role (one of: ${STAFF_ROLES.join(", ")}), department, position and a valid category are required.`,
    );
  }
  if (role === "SUPER_ADMINISTRATOR" && !actorMayManageSuperAdmin(req)) {
    return error(res, 403, "SUPER_ADMIN_GRANT_DENIED", "Only a Super Administrator can create a Super Administrator account.");
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return error(res, 409, "EMAIL_TAKEN", "An account with this email already exists.");
  }

  const passwordHash = await hashPassword(password);
  // Generate a unique public employee ID (retry on the rare collision).
  let employeeId = generateEmployeeId();
  for (let attempt = 0; attempt < 10; attempt++) {
    const clash = await prisma.employee.findUnique({ where: { employeeId } });
    if (!clash) break;
    employeeId = generateEmployeeId();
  }

  const employee = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { firstName, lastName, email, phone: phone ?? null, passwordHash, role },
    });
    return tx.employee.create({
      data: {
        userId: user.id,
        employeeId,
        department,
        position,
        category,
        status: status ?? "ACTIVE",
      },
      include: employeeInclude,
    });
  });

  const { actor, actorRole } = auditActor(req);
  await recordAudit({
    actor,
    actorRole,
    action: "staff.create",
    entity: "Employee",
    entityId: employee.id,
    metadata: { employeeId: employee.employeeId, role, category, department },
  });
  return res.status(201).json({ employee: employeeJson(employee) });
});

app.get("/api/admin/employees", requireAdminOrPermission("employees:read"), async (req: Request, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const employees = await prisma.employee.findMany({
    where: q
      ? {
          OR: [
            { employeeId: { contains: q } },
            { department: { contains: q } },
            { user: { firstName: { contains: q } } },
            { user: { lastName: { contains: q } } },
            { user: { email: { contains: q } } },
          ],
        }
      : undefined,
    orderBy: { createdAt: "desc" },
    take: limit,
    include: employeeInclude,
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({
    actor,
    actorRole,
    action: "employees.list",
    entity: "Employee",
    metadata: { query: q || null, returned: employees.length },
  });
  return res.json({ employees: employees.map(employeeJson) });
});

app.get("/api/admin/employees/:id", requireAdminOrPermission("employees:read"), async (req: Request, res: Response) => {
  const employee = await prisma.employee.findUnique({
    where: { id: req.params.id },
    include: employeeInclude,
  });
  if (!employee) return error(res, 404, "EMPLOYEE_NOT_FOUND", "No employee exists with that id.");
  return res.json({ employee: employeeJson(employee) });
});

app.patch("/api/admin/employees/:id", requireAdminOrPermission("employees:write"), async (req: Request, res: Response) => {
  const existing = await prisma.employee.findUnique({
    where: { id: req.params.id },
    include: employeeInclude,
  });
  if (!existing) return error(res, 404, "EMPLOYEE_NOT_FOUND", "No employee exists with that id.");

  const body = req.body ?? {};
  const { firstName, lastName, email, password, phone, role, department, position, category, status } = body;
  if (
    (firstName !== undefined && !isNonEmptyString(firstName)) ||
    (lastName !== undefined && !isNonEmptyString(lastName)) ||
    (email !== undefined && (typeof email !== "string" || !EMAIL_RE.test(email))) ||
    (password !== undefined && (typeof password !== "string" || password.length < 8)) ||
    (role !== undefined && !isStaffRole(role)) ||
    (department !== undefined && !isNonEmptyString(department)) ||
    (position !== undefined && !isNonEmptyString(position)) ||
    (category !== undefined && !isEmployeeCategory(category)) ||
    (status !== undefined && !isEmployeeStatus(status))
  ) {
    return error(res, 400, "VALIDATION_ERROR", "Provided fields must be valid: names/department/position non-empty, email valid, password at least 8 characters, role a staff role, category and status from the defined lists.");
  }

  // Super Administrator protection: neither the account's current role
  // nor a newly assigned role may be SUPER_ADMINISTRATOR unless the
  // actor is a Super Administrator (or the break-glass admin key).
  const touchesSuperAdmin =
    canonicalRole(existing.user.role) === "SUPER_ADMINISTRATOR" || role === "SUPER_ADMINISTRATOR";
  if (touchesSuperAdmin && !actorMayManageSuperAdmin(req)) {
    return error(res, 403, "SUPER_ADMIN_GRANT_DENIED", "Only a Super Administrator can modify a Super Administrator account or assign that role.");
  }

  if (email !== undefined && email !== existing.user.email) {
    const clash = await prisma.user.findUnique({ where: { email } });
    if (clash) return error(res, 409, "EMAIL_TAKEN", "An account with this email already exists.");
  }

  const changed: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const userData: Record<string, any> = {};
  if (firstName !== undefined) { userData.firstName = firstName; changed.push("firstName"); }
  if (lastName !== undefined) { userData.lastName = lastName; changed.push("lastName"); }
  if (email !== undefined) { userData.email = email; changed.push("email"); }
  if (phone !== undefined) { userData.phone = phone; changed.push("phone"); }
  if (role !== undefined) { userData.role = role; changed.push("role"); }
  if (password !== undefined) { userData.passwordHash = await hashPassword(password); changed.push("password"); }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const employeeData: Record<string, any> = {};
  if (department !== undefined) { employeeData.department = department; changed.push("department"); }
  if (position !== undefined) { employeeData.position = position; changed.push("position"); }
  if (category !== undefined) { employeeData.category = category; changed.push("category"); }
  if (status !== undefined) { employeeData.status = status; changed.push("status"); }

  if (changed.length === 0) {
    return error(res, 400, "VALIDATION_ERROR", "No updatable fields were provided.");
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (Object.keys(userData).length > 0) {
      await tx.user.update({ where: { id: existing.userId }, data: userData });
    }
    if (Object.keys(employeeData).length > 0) {
      await tx.employee.update({ where: { id: existing.id }, data: employeeData });
    }
    return tx.employee.findUnique({ where: { id: existing.id }, include: employeeInclude });
  });

  const { actor, actorRole } = auditActor(req);
  await recordAudit({
    actor,
    actorRole,
    action: "staff.update",
    entity: "Employee",
    entityId: existing.id,
    // Field names only — never values, and never the password itself.
    metadata: { employeeId: existing.employeeId, fields: changed },
  });
  return res.json({ employee: employeeJson(updated!) });
});
