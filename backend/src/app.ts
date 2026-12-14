import express, { Request, Response } from "express";
import { Prisma, type PaymentStatus, type RefundStatus } from "@prisma/client";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { prisma, TX_OPTIONS } from "./prisma";
import { generateBookingReference } from "./utils/reference";
import {
  hashPassword,
  verifyPassword,
  issueToken,
  userJson,
  optionalAuth,
  requireAuth,
  hasValidAdminKey,
} from "./auth";
import { requireAdminOrPermission, canonicalRole, hasPermission } from "./rbac";
import {
  providerDef,
  providerConfig,
  configuredProviders,
  buildAuthorizationUrl,
  verifyState,
  exchangeCodeForProfile,
  resolveOAuthAccount,
  frontendCallbackUrl,
} from "./oauth";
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
import {
  checkinWindow,
  checkinWindowJson,
  signQrPayload,
  verifyQrPayload,
  verifyTicketQr,
  qrDataUrl,
  ticketJson,
  boardingPassJson,
  createTicketsForPassengers,
  ensureTickets,
  reissueTickets,
  boardingGroupFor,
  buildTicketPdf,
  buildBookingTicketsPdf,
  buildBoardingPassPdf,
} from "./tickets";
import { deliverTickets, deliverBoardingPass, verifyDownloadToken } from "./delivery";
import { randomUUID } from "crypto";
import {
  FARE_CLASSES,
  isFareClass,
  type FareClass,
  fareFor,
  classCapacities,
  classSeatRange,
  classSoldMap,
  fareClassesForFlight,
  fareClassesForFlights,
  takenSeats,
  seatMapForFlight,
  seatLabel,
  seatIndex,
  normalizeSeatLabel,
  farePolicyJson,
  validateTravellers,
  seatedCount,
  totalFare,
  fareBreakdown,
  roundMoney,
  findDuplicateBooking,
  type TravellerInput,
} from "./reservations";
import {
  activeProvider,
  providerForPayment,
  providerReferenceFor,
  applyVerifiedPayment,
  refundableAmount,
  refreshPaymentRefundState,
  paystackConfigured,
  flutterwaveConfigured,
  ProviderNotConfiguredError,
} from "./payments";
import {
  notify,
  notifyBooking,
  notificationJson,
  dispatchCheckInOpenedNotifications,
  isNotificationEvent,
  NOTIFICATION_EVENTS,
} from "./notifications";
import {
  SUPPORT_TICKET_TYPES,
  SUPPORT_TICKET_STATUSES,
  isSupportTicketType,
  isSupportTicketStatus,
  generateSupportReference,
  supportTicketJson,
  parseCrmTags,
  validateCrmTags,
} from "./support";
import {
  REPORT_NAMES,
  REPORT_BUILDERS,
  ReportValidationError,
  parseReportPeriod,
  type ReportName,
} from "./reports";
import { renderReportPdf, renderReportXlsx } from "./reportExport";
import {
  FLIGHT_STATUSES,
  isFlightStatus,
  canTransitionFlight,
  isAircraftStatus,
  AIRCRAFT_UNASSIGNABLE,
  isMaintenanceKind,
  normalizeAirportCode,
  FLIGHT_NUMBER_RE,
  isCrewRole,
  CREW_QUALIFICATIONS,
  MAX_DUTY_MINUTES_PER_24H,
  airportJson,
  routeJson,
  aircraftJson,
  maintenanceJson,
  crewAssignmentJson,
} from "./operations";

export const app = express();
// Render terminates TLS and forwards requests through its proxy, so
// exactly one proxy hop is trusted: the rate limiters then key on the
// real client IP from X-Forwarded-For. Without this, express-rate-limit
// raises ERR_ERL_UNEXPECTED_X_FORWARDED_FOR and limits would key on the
// proxy instead of the client. Keep it at 1 — trusting more hops would
// let clients spoof their IP through extra forwarded entries.
app.set("trust proxy", 1);
// Phase 1 close-out hardening: secure headers (helmet) + CORS for the
// existing frontend (cors() defaults, unchanged behaviour) + JSON body.
// Phase 9: when CORS_ORIGIN is set (comma-separated allowlist), only
// those origins are allowed; production must set it (see
// docs/production-checklist.md). Unset keeps the permissive default
// the demo and the test-suite rely on.
const corsAllowlist = (process.env.CORS_ORIGIN ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
app.use(helmet());
app.use(cors(corsAllowlist.length > 0 ? { origin: corsAllowlist } : undefined));
// Phase 6: the Paystack webhook must see the RAW request body — its
// signature is an HMAC of the exact bytes — so this path gets the raw
// parser before the JSON parser below (body-parser marks the request
// as read, and express.json() then skips it). The handler itself is
// registered in the Phase 6 payments section.
app.use("/api/payments/webhook", express.raw({ type: "*/*", limit: "1mb" }));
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

// Money is Decimal(10,2) in the database (Phase 6); the API has
// always formatted amounts as strings, so every money value funnels
// through here. Accepts a JS number (computed fares) or a Prisma
// Decimal (stored amounts) and renders exactly two decimal places.
function money(n: number | Prisma.Decimal): string {
  return Number(n).toFixed(2);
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
    // Phase 3: an assigned aircraft (fleet registry) wins; flights with
    // no assignment keep the route-derived type string for display.
    aircraft: f.aircraft ? `${f.aircraft.manufacturer} ${f.aircraft.model}` : aircraftFor(f),
    aircraftId: f.aircraftId ?? null,
    aircraftRegistration: f.aircraft?.registration ?? null,
    routeId: f.routeId ?? null,
    totalSeats: f.totalSeats,
    availableSeats: f.availableSeats,
    status: f.status,
    // Phase 4: per-class fares + remaining class inventory, attached
    // by the handlers that serve flights (search, detail, bookings,
    // admin list) via fareClassesForFlight(s) — see src/reservations.ts
    // for the fare policy. Absent (null) on responses that did not
    // compute it (e.g. flight create/edit confirmations).
    fareClasses: f.__fareClasses ?? null,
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
    // Phase 4: the booking's cabin/fare class and its named travellers
    // (BookingPassenger rows) with per-traveller fare snapshots and
    // seats. `passenger` below remains the booker/contact (lead).
    fareClass: b.fareClass ?? "ECONOMY",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    passengers: (b.passengers ?? []).map((p: any) => ({
      id: p.id,
      firstName: p.firstName,
      lastName: p.lastName,
      type: p.type,
      fareClass: p.fareClass,
      fareAmount: money(p.fareAmount),
      seat: p.seat ?? null,
      gender: p.gender ?? null,
      nationality: p.nationality ?? null,
      frequentFlyerNumber: p.frequentFlyerNumber ?? null,
      specialAssistance: p.specialAssistance ?? null,
      // passportNumber deliberately never served in booking JSON;
      // the ticket document shows it masked.
    })),
    channel: b.channel ?? "WEB",
    fareBreakdown: {
      baseFare: b.baseFareAmount != null ? money(b.baseFareAmount) : money(b.totalAmount),
      taxesAndCharges: b.taxAmount != null ? money(b.taxAmount) : null,
      serviceCharge: b.serviceChargeAmount != null ? money(b.serviceChargeAmount) : null,
      total: money(b.totalAmount),
      currency: b.currency,
    },
    emergencyContact: b.emergencyContactName
      ? { name: b.emergencyContactName, phone: b.emergencyContactPhone ?? null }
      : null,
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
    // Phase 5: the production check-in window for this booking's
    // flight (opens 48h before departure, closes 60 minutes before —
    // src/tickets.ts), so clients can show exactly when check-in is
    // available instead of guessing.
    checkInWindow: checkinWindowJson(b.flight.departureAt),
    // Phase 5: one e-ticket per traveller (Module E) and, once a
    // traveller has checked in, their boarding pass (Module F). The
    // QR image itself is served by the boarding-pass endpoint — only
    // the payload string travels with the booking.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tickets: (b.tickets ?? []).map((t: any) => ticketJson(t, b, money)),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    boardingPasses: (b.passengers ?? [])
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .filter((p: any) => p.boardingPass)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((p: any) => boardingPassJson(p.boardingPass, p.ticket, b)),
    passenger: {
      firstName: b.user.firstName,
      lastName: b.user.lastName,
      email: b.user.email,
    },
    flight: flightJson(b.flight),
    // Payment state (Phase 6, src/payments.ts): `collected` is the
    // real state — true only when the payment's provider has verified
    // the money (status PAID). With the default STUB provider nothing
    // is ever collected, exactly as before Phase 6.
    payment: payment
      ? {
          status: payment.status,
          provider: payment.provider,
          providerReference: payment.providerReference ?? null,
          amount: money(payment.amount),
          currency: payment.currency,
          collected: payment.status === "PAID",
        }
      : null,
    createdAt: b.createdAt.toISOString(),
  };
}

const bookingInclude = {
  user: true,
  flight: { include: { aircraft: true, route: { include: { origin: true, destination: true } } } },
  payments: { orderBy: { createdAt: "desc" as const }, take: 1 },
  // Phase 4: travellers in booking order (lead first).
  // Phase 5: each traveller's ticket and boarding pass ride along so
  // bookingJson can serve the wallet views without extra queries.
  passengers: {
    orderBy: { createdAt: "asc" as const },
    include: { ticket: true, boardingPass: true },
  },
  tickets: true,
};

// Phase 4: attach computed fare-class data to a booking's flight so
// bookingJson → flightJson can carry it (search → booking → admin use
// the same shape). Mutates and returns the booking for chaining.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function bookingWithClasses<T extends { flight: any }>(b: T): Promise<T> {
  if (b?.flight) b.flight.__fareClasses = await fareClassesForFlight(b.flight, money);
  return b;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function bookingsWithClasses<T extends { flight: any }>(list: T[]): Promise<T[]> {
  const flights = [...new Map(list.map((b) => [b.flight.id, b.flight])).values()];
  const map = await fareClassesForFlights(flights, money);
  for (const b of list) b.flight.__fareClasses = map.get(b.flight.id) ?? null;
  return list;
}

// Flight reads that feed flightJson include the assigned aircraft so
// the fleet assignment is visible wherever a flight is displayed.
const flightInclude = { aircraft: true };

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

// Airport directory (Phase 3, Module H): served from the Airport table
// (seeded with the same 11 airports the hard-coded directory listed).
// The frontend uses this to label search fields and results (and falls
// back to its own copy offline).
app.get("/api/airports", async (_req: Request, res: Response) => {
  const airports = await prisma.airport.findMany({ orderBy: { code: "asc" } });
  res.json({ airports: airports.map(airportJson) });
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
  // P0 (audit v2): never let public registration claim a staff record.
  // Passwordless staff fixtures (e.g. seeded ops ADMIN) must only get
  // credentials via admin provisioning / initial-admin bootstrap.
  if (existing && existing.role && existing.role !== "PASSENGER") {
    return error(res, 409, "EMAIL_TAKEN", "An account with this email already exists. Please sign in instead.");
  }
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

// ---------------------------------------------------------------------------
// Social login (passenger accounts) — OAuth 2.0 authorization-code flow
// for Google, Facebook and Microsoft (src/oauth.ts). Providers are
// configured independently by env vars; an unconfigured provider is
// absent from /api/auth/providers and its routes answer 404, so the
// frontend only ever renders buttons that actually work. All callback
// failures redirect to the frontend with one generic error code — no
// provider detail and no account detail is exposed (no enumeration).
// ---------------------------------------------------------------------------

app.get("/api/auth/providers", (_req: Request, res: Response) => {
  return res.json({ providers: configuredProviders() });
});

function oauthReqBase(req: Request): string {
  return `${req.protocol}://${req.get("host") ?? ""}`;
}

app.get("/api/auth/oauth/:provider/start", loginLimiter, (req: Request, res: Response) => {
  const def = providerDef(req.params.provider);
  const cfg = def ? providerConfig(def) : null;
  if (!def || !cfg) {
    return error(res, 404, "OAUTH_NOT_CONFIGURED", "That sign-in option is not available.");
  }
  return res.redirect(buildAuthorizationUrl(cfg, oauthReqBase(req)));
});

app.get("/api/auth/oauth/:provider/callback", loginLimiter, async (req: Request, res: Response) => {
  const def = providerDef(req.params.provider);
  const cfg = def ? providerConfig(def) : null;
  if (!def || !cfg) {
    return error(res, 404, "OAUTH_NOT_CONFIGURED", "That sign-in option is not available.");
  }
  const fail = (code: string) => res.redirect(frontendCallbackUrl(`auth_error=${code}`));
  const { code, state, error: providerError } = req.query as Record<string, string | undefined>;
  if (providerError || !code || !state) return fail("oauth_failed");
  const statePayload = verifyState(state, def.id);
  if (!statePayload) return fail("oauth_failed");
  const profile = await exchangeCodeForProfile(cfg, code, statePayload, oauthReqBase(req));
  if (!profile) return fail("oauth_failed");
  const result = await resolveOAuthAccount(profile);
  if (!result.ok) return fail("oauth_failed");
  return res.redirect(frontendCallbackUrl(`token=${encodeURIComponent(result.token)}`));
});

app.get("/api/auth/me", requireAuth, async (req: Request, res: Response) => {
  const user = await prisma.user.findUnique({ where: { id: req.authUser!.id } });
  if (!user) return error(res, 401, "AUTH_REQUIRED", "Sign in is required for this endpoint.");
  // Phase 5 (portal completion): the profile carries the phone number
  // alongside the standard user shape.
  return res.json({ user: { ...userJson(user), phone: user.phone } });
});

// Phase 5 — profile self-update (roadmap §5 Phase 5 item 3, Module D
// "permitted updates"): a signed-in passenger may update their own
// name and phone. Email is the account identity (and the guest-claim
// key) and role is staff-managed, so neither is changeable here.
app.patch("/api/auth/me", requireAuth, async (req: Request, res: Response) => {
  const { firstName, lastName, phone } = req.body ?? {};
  if (
    (firstName !== undefined && !isNonEmptyString(firstName)) ||
    (lastName !== undefined && !isNonEmptyString(lastName)) ||
    (phone !== undefined && phone !== null && typeof phone !== "string")
  ) {
    return error(res, 400, "VALIDATION_ERROR", "firstName and lastName must be non-empty strings and phone a string when provided.");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: Record<string, any> = {};
  if (firstName !== undefined) data.firstName = firstName;
  if (lastName !== undefined) data.lastName = lastName;
  if (phone !== undefined) data.phone = phone;
  if (Object.keys(data).length === 0) {
    return error(res, 400, "VALIDATION_ERROR", "No updatable fields were provided.");
  }
  const user = await prisma.user.update({ where: { id: req.authUser!.id }, data });
  return res.json({ user: { ...userJson(user), phone: user.phone } });
});

app.get("/api/auth/bookings", requireAuth, async (req: Request, res: Response) => {
  const bookings = await prisma.booking.findMany({
    where: { userId: req.authUser!.id },
    orderBy: { createdAt: "desc" },
    include: bookingInclude,
  });
  return res.json({ bookings: (await bookingsWithClasses(bookings)).map(bookingJson) });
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
    include: flightInclude,
  });
  return flights;
}

// Public flight information board: every flight departing or arriving
// on one day (default: today, UTC) with its live operational status.
// This feeds the public live status board — rows come straight from the
// flights Skyline operates (never a static sample), and `generatedAt`
// is the moment this snapshot was produced server-side.
app.get("/api/flights/board", async (req: Request, res: Response) => {
  const dateParam = (req.query.date as string | undefined) ?? new Date().toISOString().slice(0, 10);
  const range = dayRange(dateParam);
  if (!range) {
    return error(res, 400, "INVALID_BOARD_PARAMS", "date must be a valid YYYY-MM-DD date.");
  }
  const [departures, arrivals] = await Promise.all([
    prisma.flight.findMany({
      where: { departureAt: { gte: range.start, lt: range.end } },
      orderBy: { departureAt: "asc" },
      include: flightInclude,
    }),
    prisma.flight.findMany({
      where: { arrivalAt: { gte: range.start, lt: range.end } },
      orderBy: { arrivalAt: "asc" },
      include: flightInclude,
    }),
  ]);
  return res.json({
    date: dateParam,
    generatedAt: new Date().toISOString(),
    departures: departures.map(flightJson),
    arrivals: arrivals.map(flightJson),
  });
});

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
      if (maxPrice !== null && Number(f.price) > maxPrice) return false;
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

  // Phase 4: search results carry per-class fares and class inventory
  // so the booking flow can offer classes without another round-trip.
  const classMap = await fareClassesForFlights([...outbound, ...(ret ?? [])], money);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const f of [...outbound, ...(ret ?? [])]) (f as any).__fareClasses = classMap.get(f.id) ?? null;

  return res.json({ outbound: outbound.map(flightJson), return: (ret ?? []).map(flightJson) });
});

app.get("/api/flights/:id", async (req: Request, res: Response) => {
  const flight = await prisma.flight.findUnique({ where: { id: req.params.id }, include: flightInclude });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (flight as any).__fareClasses = await fareClassesForFlight(flight, money);
  return res.json(flightJson(flight));
});

// Phase 4 — the flight's seat map (Module C seat selection): every
// seat with its cabin class and whether it is already held, plus the
// fare classes and the fare policy verbatim, so a caller can render a
// seat picker and price it without hidden rules.
app.get("/api/flights/:id/seats", async (req: Request, res: Response) => {
  const flight = await prisma.flight.findUnique({ where: { id: req.params.id }, include: flightInclude });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  return res.json({
    flightId: flight.id,
    flightNumber: flight.flightNumber,
    totalSeats: flight.totalSeats,
    seatsPerRow: 6,
    fareClasses: await fareClassesForFlight(flight, money),
    policy: farePolicyJson(),
    seats: await seatMapForFlight(flight),
  });
});

// ---------------------------------------------------------------------------
// Booking creation (Phase 4 reservation engine). Two request shapes:
//  - Current: { flightId, fareClass?, passengers: [{ firstName, lastName,
//    type: ADULT|CHILD|INFANT, seat? }], passenger?: {contact}, allowDuplicate? }
//    The booker/contact is `passenger` for guests (required) or the
//    signed-in account. Travellers are stored as BookingPassenger rows
//    with per-traveller fare snapshots; chosen seats become
//    SeatReservations inside the same transaction.
//  - Legacy (pre-Phase-4 clients, kept working): { flightId, seats,
//    passenger } — one ECONOMY booking for `seats` seats under the lead
//    passenger, exactly as before; a single ADULT BookingPassenger row
//    records the lead with the whole fare (no other traveller names
//    exist in this shape and none are fabricated).
// Fare policy (class multipliers, child/infant pricing, infant lap
// rule) lives in src/reservations.ts and is exposed by
// GET /api/flights/:id/seats.
// ---------------------------------------------------------------------------

function duplicateError(res: Response, reference: string) {
  return res.status(409).json({
    error: {
      code: "DUPLICATE_BOOKING",
      message:
        `This looks like a duplicate of booking ${reference}: the same booker already holds an active booking for one of these travellers on this flight. ` +
        "If booking again is intentional, resubmit with allowDuplicate set to true.",
      duplicateOf: reference,
    },
  });
}

app.post("/api/bookings", bookingLimiter, optionalAuth, async (req: Request, res: Response) => {
  const { flightId, passenger } = req.body ?? {};
  // Signed-in passengers book under their account (passenger block may be
  // omitted — the account supplies name/email). Guests must supply it, as
  // before Phase 3.
  const account = req.authUser;
  if (
    !flightId ||
    (!account &&
      (!passenger?.firstName ||
        !passenger?.lastName ||
        !passenger?.email ||
        typeof passenger.email !== "string" ||
        !passenger.email.includes("@")))
  ) {
    return error(res, 400, "VALIDATION_ERROR", "flightId and passenger firstName, lastName and a valid email are required (guests).");
  }

  const fareClass: FareClass = req.body?.fareClass ?? "ECONOMY";
  if (!isFareClass(fareClass)) {
    return error(res, 400, "VALIDATION_ERROR", `fareClass must be one of: ${FARE_CLASSES.join(", ")}.`);
  }

  const flight = await prisma.flight.findUnique({ where: { id: flightId } });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  if (flight.status === "CANCELLED") return error(res, 409, "FLIGHT_NOT_BOOKABLE", "This flight is cancelled and cannot be booked.");

  // Travellers: the current shape lists them; the legacy shape derives
  // the seat count from `seats` and records only the lead.
  let travellers: TravellerInput[] | null = null;
  if (req.body?.passengers !== undefined) {
    const v = validateTravellers(req.body.passengers, flight, fareClass);
    if ("error" in v) return error(res, 400, "VALIDATION_ERROR", v.error);
    travellers = v.travellers;
    if (req.body.seats !== undefined && req.body.seats !== seatedCount(travellers)) {
      return error(res, 400, "VALIDATION_ERROR", "seats, when given alongside passengers, must equal the number of seated passengers (adults + children; infants hold no seat).");
    }
  } else if (!Number.isInteger(req.body?.seats) || req.body.seats < 1) {
    return error(res, 400, "VALIDATION_ERROR", "Either passengers (the travellers list) or a positive integer seats is required.");
  }
  const seatsNeeded = travellers ? seatedCount(travellers) : (req.body.seats as number);

  if (flight.availableSeats < seatsNeeded) return error(res, 409, "INSUFFICIENT_SEATS", "This flight does not have enough available seats.");

  // Latency (round-up pass, 2026-12-05): the class-sales map, the
  // taken-seat set and the first booking-reference uniqueness probe
  // are independent read-only queries. Against the pooled production
  // database each sequential round trip dominates this handler's
  // wall time, so they now run as ONE parallel batch. The checks
  // below still evaluate in the original order (error precedence is
  // unchanged), nothing in the batch writes, and the side-effecting
  // user upsert below still happens only after the inventory checks
  // pass — a rejected booking has exactly the same lack of side
  // effects as before.
  const wantedSeats = travellers
    ? travellers.map((t) => t.seat).filter((s): s is string => Boolean(s))
    : [];
  let reference = generateBookingReference();
  const [soldByClass, taken, firstProbe] = await Promise.all([
    classSoldMap(flight.id),
    wantedSeats.length > 0 ? takenSeats(flight.id) : Promise.resolve<Set<string> | null>(null),
    prisma.booking.findUnique({ where: { reference }, select: { id: true } }),
  ]);
  if (classCapacities(flight.totalSeats)[fareClass] - soldByClass[fareClass] < seatsNeeded) {
    return error(res, 409, "CLASS_UNAVAILABLE", `The ${fareClass} cabin does not have ${seatsNeeded} seat${seatsNeeded === 1 ? "" : "s"} left on this flight.`);
  }
  // Early seat-hold check for a friendly error; the SeatReservation
  // unique constraint inside the transaction is the real guarantee.
  if (taken) {
    const clash = wantedSeats.find((s) => taken.has(s));
    if (clash) return error(res, 409, "SEAT_TAKEN", `Seat ${clash} has just been taken on this flight. Please pick another seat.`);
  }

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

  // Duplicate detection (spec Module C): same booker + a traveller with
  // the same name already holding an active booking on this flight.
  if (!req.body?.allowDuplicate) {
    const dup = await findDuplicateBooking({
      flightId: flight.id,
      bookerEmail: user.email,
      travellers: travellers ?? [{ firstName: user.firstName, lastName: user.lastName }],
    });
    if (dup) return duplicateError(res, dup.reference);
  }

  // Booking-reference uniqueness: the first probe already ran in the
  // parallel batch above; only the (astronomically rare) collision
  // path pays for further sequential probes.
  let probe: { id: string } | null = firstProbe;
  for (let attempt = 0; probe && attempt < 10; attempt++) {
    reference = generateBookingReference();
    probe = await prisma.booking.findUnique({ where: { reference }, select: { id: true } });
  }

  let failure: string | null = null;
  const createdId = await prisma.$transaction(async (tx) => {
    const fresh = await tx.flight.findUnique({ where: { id: flightId } });
    if (!fresh || fresh.availableSeats < seatsNeeded) {
      throw new Error("INSUFFICIENT_SEATS");
    }
    // Re-check class inventory inside the transaction so concurrent
    // bookings cannot oversell a cabin (roadmap Phase 4 exit test).
    const groups = await tx.booking.groupBy({
      by: ["fareClass"],
      where: { flightId, status: { not: "CANCELLED" } },
      _sum: { seats: true },
    });
    const soldNow = groups.find((g) => g.fareClass === fareClass)?._sum.seats ?? 0;
    if (classCapacities(fresh.totalSeats)[fareClass] - soldNow < seatsNeeded) {
      throw new Error("CLASS_UNAVAILABLE");
    }
    await tx.flight.update({
      where: { id: flightId },
      data: { availableSeats: { decrement: seatsNeeded } },
    });
    const baseTotal = travellers
      ? totalFare(Number(fresh.price), fareClass, travellers)
      : Math.round(Number(fresh.price) * seatsNeeded * 100) / 100;
    // Fare breakdown snapshot (e-ticket spec §7): taxes/service are
    // env-configured policy, default zero — totals unchanged unless
    // the operator configures rates.
    const breakdown = fareBreakdown(baseTotal);
    const total = breakdown.total;
    const emergency = req.body?.emergencyContact ?? {};
    const created = await tx.booking.create({
      data: {
        reference,
        userId: user.id,
        flightId,
        seats: seatsNeeded,
        totalAmount: total,
        currency: fresh.currency,
        status: "CONFIRMED",
        fareClass,
        channel: account ? "WEB_ACCOUNT" : "WEB_GUEST",
        baseFareAmount: breakdown.baseFare,
        taxAmount: breakdown.taxesAndCharges,
        serviceChargeAmount: breakdown.serviceCharge,
        emergencyContactName: typeof emergency.name === "string" ? emergency.name.trim().slice(0, 80) || null : null,
        emergencyContactPhone: typeof emergency.phone === "string" ? emergency.phone.trim().slice(0, 30) || null : null,
      },
    });
    // Phase 5: the created traveller rows, collected so their
    // e-tickets can be issued in the same transaction (Module E:
    // automatic e-ticket generation on a confirmed booking).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const createdPassengers: any[] = [];
    if (travellers) {
      for (const t of travellers) {
        const bp = await tx.bookingPassenger.create({
          data: {
            bookingId: created.id,
            firstName: t.firstName,
            lastName: t.lastName,
            type: t.type,
            fareClass,
            fareAmount: fareFor(Number(fresh.price), fareClass, t.type),
            seat: t.seat ?? null,
            gender: t.gender ?? null,
            nationality: t.nationality ?? null,
            passportNumber: t.passportNumber ?? null,
            frequentFlyerNumber: t.frequentFlyerNumber ?? null,
            specialAssistance: t.specialAssistance ?? null,
          },
        });
        createdPassengers.push(bp);
        if (t.seat) {
          await tx.seatReservation.create({
            data: { flightId, seat: t.seat, bookingId: created.id, bookingPassengerId: bp.id },
          });
        }
      }
    } else {
      // Legacy shape: a single lead row carrying the whole fare.
      const bp = await tx.bookingPassenger.create({
        data: {
          bookingId: created.id,
          firstName: user.firstName,
          lastName: user.lastName,
          type: "ADULT",
          fareClass,
          fareAmount: baseTotal,
          seat: null,
        },
      });
      createdPassengers.push(bp);
    }
    await createTicketsForPassengers(tx, created, createdPassengers);
    // Payment record (Phase 6, src/payments.ts): created under the
    // ACTIVE provider — Flutterwave when FLUTTERWAVE_SECRET_KEY is
    // configured (Skyline's active provider, Samuel 2026-12-04),
    // otherwise the STUB, which records intent only and collects
    // nothing. The row starts PENDING; it can only reach PAID
    // through a verified provider event (see /pay + webhooks).
    await tx.payment.create({
      data: {
        bookingId: created.id,
        amount: total,
        currency: fresh.currency,
        status: "PENDING",
        provider: activeProvider().name,
      },
    });
    // The transaction returns just the new booking's id. The full
    // booking shape (bookingInclude fans out to several more queries)
    // is loaded AFTER commit, below — keeping those round trips out of
    // the transaction is part of what keeps it inside its time bound.
    return created.id;
  }, TX_OPTIONS).catch((e: Error & { code?: string }) => {
    if (e.message === "INSUFFICIENT_SEATS" || e.message === "CLASS_UNAVAILABLE") {
      failure = e.message;
      return null;
    }
    // SeatReservation @@unique([flightId, seat]) fired: a concurrent
    // request took one of the chosen seats first.
    if (e.code === "P2002") {
      failure = "SEAT_TAKEN";
      return null;
    }
    // ANY other failure — above all a transaction timeout (Prisma
    // P2028), which is what expired at the old 5s default in
    // production on 2026-12-05 — becomes an error RESPONSE below.
    // It must never be rethrown: Express 4 does not catch async
    // handler rejections, so a rethrow here is an unhandled rejection
    // that kills the whole Node process (the 2026-12-05 outage:
    // ~10s hang, Render 502, service down until restart).
    console.error("booking transaction failed:", e);
    failure = "TRANSACTION_FAILED";
    return null;
  });

  if (!createdId) {
    if (failure === "TRANSACTION_FAILED") {
      return error(res, 500, "TRANSACTION_FAILED", "The booking could not be completed because its database transaction failed. No booking was made — please try again.");
    }
    if (failure === "CLASS_UNAVAILABLE") {
      return error(res, 409, "CLASS_UNAVAILABLE", `The ${fareClass} cabin sold out on this flight.`);
    }
    if (failure === "SEAT_TAKEN") {
      return error(res, 409, "SEAT_TAKEN", "One of the selected seats has just been taken on this flight. Please pick another seat.");
    }
    return error(res, 409, "INSUFFICIENT_SEATS", "This flight does not have enough available seats.");
  }
  const booking = await prisma.booking.findUnique({
    where: { id: createdId },
    include: bookingInclude,
  }).catch((e: Error) => {
    // The booking COMMITTED; only the read-back failed. Report it as
    // an error (never crash) — the booking stands and can be retrieved
    // by reference once the database responds again.
    console.error("booking load after commit failed:", e);
    return null;
  });
  if (!booking) {
    return error(res, 500, "TRANSACTION_FAILED", "Your booking was recorded but could not be loaded. Please retrieve it with your booking reference before booking again.");
  }
  // Phase 7 (Module L): booking-confirmed + ticket-issued events.
  // The TICKET_ISSUED email is the Phase 5 ticket delivery, wired
  // through this engine: it carries the ticket numbers and activates
  // the day an email provider is configured (until then its delivery
  // record honestly reads NOT_CONFIGURED). notify() never throws.
  // The two events write independent rows, so they run in parallel —
  // one round-trip batch instead of two sequential ones (round-up
  // latency pass, 2026-12-05). They stay awaited before the response
  // so the delivery records exist by the time the client is told the
  // booking succeeded.
  await Promise.all([
    notifyBooking(booking, "BOOKING_CONFIRMED"),
    // E-ticket delivery (Samuel 2026-12-10): email with PDF attached
    // + WhatsApp to the booking phone, recorded per ticket.
    deliverTickets(booking, "TICKET_ISSUED", money),
  ]);
  return res.status(201).json(bookingJson(await bookingWithClasses(booking)));
});


// ---------------------------------------------------------------------------
// Secure booking access (e-ticket spec, 2026-12-10). A booking
// reference alone no longer reads a booking: the caller must be the
// signed-in owner, staff/admin, hold a signed ticket-download token
// for this booking's current ticket versions, or supply the lead
// passenger surname (PNR + surname, the airline-standard lookup).
// Surname may arrive as ?lastName=, x-passenger-lastname header, or
// body.lastName. Mismatches answer 404 so references cannot be
// probed for existence.
// ---------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function surnameMatches(booking: any, surname: unknown): boolean {
  if (typeof surname !== "string" || surname.trim().length === 0) return false;
  const want = surname.trim().toLowerCase();
  const names = [
    booking.user?.lastName,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ...(booking.passengers ?? []).map((p: any) => p.lastName),
  ].filter(Boolean).map((n: string) => n.trim().toLowerCase());
  return names.includes(want);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bookingAccessAllowed(req: Request, booking: any): boolean {
  if (hasValidAdminKey(req)) return true;
  const auth = req.authUser;
  if (auth && (auth.id === booking.userId || auth.role !== "PASSENGER")) return true;
  const surname = req.query.lastName ?? req.header("x-passenger-lastname") ?? req.body?.lastName;
  if (surnameMatches(booking, surname)) return true;
  const token = typeof req.query.token === "string" ? req.query.token : null;
  if (token) {
    const payload = verifyDownloadToken(token);
    if (payload && payload.reference === booking.reference) {
      // Link dies on reissue: every ticket version must still match.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const current = (booking.tickets ?? []).filter((t: any) => t.status === "ISSUED");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (current.every((t: any) => payload.versions[t.ticketNumber] === (t.version ?? 1))) return true;
    }
  }
  return false;
}

function denyBookingAccess(res: Response) {
  return error(res, 404, "BOOKING_NOT_FOUND",
    "No booking matches that reference and surname. Check both and try again.");
}

app.get("/api/bookings/:reference", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  return res.json(bookingJson(await bookingWithClasses(booking)));
});

// PNR lookup (e-ticket spec): reference + surname, rate-limited.
app.post("/api/bookings/lookup", bookingLimiter, optionalAuth, async (req: Request, res: Response) => {
  const reference = typeof req.body?.reference === "string" ? req.body.reference.trim().toUpperCase() : "";
  if (!reference) return error(res, 400, "VALIDATION_ERROR", "reference is required.");
  const booking = await prisma.booking.findUnique({ where: { reference }, include: bookingInclude });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  return res.json(bookingJson(await bookingWithClasses(booking)));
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
    // Void an unpaid payment alongside the booking (nothing was
    // collected on it, so this is a status change only — never a
    // refund).
    await tx.payment.updateMany({
      where: { bookingId: booking.id, status: "PENDING" },
      data: { status: "CANCELLED" },
    });
    // Phase 6: a PAID payment on a cancelled booking is real money
    // owed back. Cancellation raises a refund request for the
    // un-refunded remainder; finance approves/executes it through
    // the refund workflow (POST /api/admin/refunds/:id/approve).
    // With the stub provider no payment is ever PAID, so this loop
    // is empty and cancellation stays refund-free, as before.
    const paidPayments = await tx.payment.findMany({ where: { bookingId: booking.id, status: "PAID" } });
    for (const p of paidPayments) {
      const held = await tx.refund.aggregate({
        _sum: { amount: true },
        where: { paymentId: p.id, status: { in: ["REQUESTED", "APPROVED", "PROCESSED"] } },
      });
      const remaining = roundMoney(Number(p.amount) - Number(held._sum.amount ?? 0));
      if (remaining > 0) {
        await tx.refund.create({
          data: {
            paymentId: p.id,
            bookingId: booking.id,
            amount: remaining,
            currency: p.currency,
            reason: "Booking cancelled",
            requestedBy: "system:booking-cancelled",
          },
        });
      }
    }
    // Phase 5: void every ticket on the booking and remove any
    // boarding passes — a cancelled booking's QR must never validate.
    // The ticket rows stay (status VOID) as the record of what was
    // issued; the passes go, so staff verification finds nothing
    // boardable for this booking.
    const voidable = await tx.ticket.findMany({ where: { bookingId: booking.id }, select: { id: true } });
    if (voidable.length > 0) {
      await tx.boardingPass.deleteMany({ where: { ticketId: { in: voidable.map((t) => t.id) } } });
      await tx.ticket.updateMany({
        where: { bookingId: booking.id, status: "ISSUED" },
        data: { status: "VOID", voidedAt: new Date() },
      });
    }
    // Phase 4: release every seat hold — SeatReservation rows are
    // deleted (the audit trail of the hold lives in the booking's
    // history, and deleting is what makes the seat reservable again)
    // and the travellers' seat labels are cleared.
    await tx.seatReservation.deleteMany({ where: { bookingId: booking.id } });
    await tx.bookingPassenger.updateMany({
      where: { bookingId: booking.id },
      data: { seat: null },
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
  }, TX_OPTIONS).catch((e: Error) => {
    // Same containment as booking creation (2026-12-05): a failed
    // transaction (e.g. a P2028 timeout) is an error response, never
    // an unhandled rejection that kills the process.
    console.error("booking cancellation transaction failed:", e);
    return null;
  });
  if (!updated) {
    return error(res, 500, "TRANSACTION_FAILED", "The cancellation could not be completed because its database transaction failed. The booking was not changed — please try again.");
  }

  // Phase 7 (Module L): cancellation event to the booker.
  await notifyBooking(updated, "BOOKING_CANCELLED");
  return res.json(bookingJson(await bookingWithClasses(updated)));
});

// ---------------------------------------------------------------------------
// Online check-in (Phase 3, extended in Phase 4, completed in Phase 5).
//
// Phase 5 changes:
//  - Production window (roadmap §5 Phase 5 item 4): check-in opens
//    48h before departure and closes 60 minutes before (env-tunable,
//    src/tickets.ts) — the Phase 3 demo window is gone. The window is
//    reported on every booking (checkInWindow) and enforced here.
//  - Per-passenger check-in (Module F): each traveller checks in
//    individually and receives a BoardingPass record with a real QR
//    payload. The booking-level endpoint below checks in every
//    traveller who has not yet checked in and keeps its original
//    contract (the booking JSON); the per-passenger endpoint is
//    POST /api/bookings/:reference/passengers/:passengerId/check-in.
//  - The booking flips to CHECKED_IN when every seated traveller
//    holds a pass; Booking.seat/checkedInAt then mirror the lead
//    seated traveller, exactly as the Phase 3/4 responses presented.
//  - Seat behaviour is unchanged from Phase 4: booked seats are kept,
//    unseated travellers are assigned inside their booked cabin class
//    and the assignment is recorded as a SeatReservation.
// ---------------------------------------------------------------------------

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

// The window gate shared by both check-in endpoints. Returns true
// when the request may proceed; otherwise the error has been sent.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function enforceCheckinWindow(booking: any, res: Response): boolean {
  const w = checkinWindow(booking.flight.departureAt);
  if (w.state === "NOT_OPEN") {
    res.status(409).json({
      error: {
        code: "CHECK_IN_NOT_OPEN",
        message: `Check-in for this flight opens at ${w.opensAt.toISOString()} (48 hours before departure).`,
        opensAt: w.opensAt.toISOString(),
        closesAt: w.closesAt.toISOString(),
      },
    });
    return false;
  }
  if (w.state === "CLOSED") {
    if (booking.flight.departureAt.getTime() <= Date.now()) {
      error(res, 409, "FLIGHT_DEPARTED", "This flight has already departed; check-in is closed.");
    } else {
      res.status(409).json({
        error: {
          code: "CHECK_IN_CLOSED",
          message: `Check-in for this flight closed at ${w.closesAt.toISOString()} (60 minutes before departure).`,
          opensAt: w.opensAt.toISOString(),
          closesAt: w.closesAt.toISOString(),
        },
      });
    }
    return false;
  }
  return true;
}

// Spec Modules E/F payment gate (completion pass, 2026-12-05): a
// ticket is valid for travel only once a verified provider payment
// is PAID (the same rule tickets.ts applies for validForTravel), so
// check-in — the act that issues boarding passes — requires the
// booking's newest payment to be PAID. Booking, pricing and paying
// later stay open to unpaid bookings; travel documents do not.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bookingIsPaid(booking: any): boolean {
  return booking?.payments?.[0]?.status === "PAID";
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function enforcePaidForCheckIn(booking: any, res: Response): boolean {
  if (bookingIsPaid(booking)) return true;
  error(
    res,
    402,
    "PAYMENT_REQUIRED",
    "Payment must be completed before check-in: this booking has not been paid for yet. Complete payment first, then check in.",
  );
  return false;
}

type PassengerCheckInOutcome =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

// Check in ONE traveller: assign a seat when needed, create the
// BoardingPass with its signed QR payload, and flip the booking to
// CHECKED_IN once every seated traveller holds a pass. Assumes the
// caller has already validated booking status and the window.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function performPassengerCheckIn(booking: any, passenger: any): Promise<PassengerCheckInOutcome> {
  const existing = await prisma.boardingPass.findUnique({ where: { bookingPassengerId: passenger.id } });
  if (existing) {
    return { ok: false, status: 409, code: "ALREADY_CHECKED_IN", message: `${passenger.firstName} ${passenger.lastName} is already checked in.` };
  }
  // The traveller's ticket must exist before a pass can reference it
  // (bookings created before Phase 5 are issued lazily here).
  await ensureTickets(booking);
  const ticket = await prisma.ticket.findUnique({ where: { bookingPassengerId: passenger.id } });
  if (!ticket || ticket.status === "VOID") {
    return { ok: false, status: 409, code: "NOT_CHECKABLE", message: "This traveller's ticket is not in a checkable state." };
  }

  // Seat: booked seats are kept; unseated seated travellers are
  // assigned inside their booked cabin class (Phase 4 walk). Infants
  // hold no seat — their pass records seat null (lap infant).
  let seat: string | null = passenger.seat ?? null;
  let newlyAssigned = false;
  if (passenger.type !== "INFANT" && !seat) {
    const taken = await takenSeats(booking.flightId);
    const fareClass = isFareClass(passenger.fareClass) ? passenger.fareClass : "ECONOMY";
    const range = classSeatRange(booking.flight.totalSeats, fareClass);
    const zoneSize = Math.max(range.end - range.start, 1);
    const start = range.start + (hashCode(`${booking.reference}:${passenger.id}`) % zoneSize);
    for (let i = 0; i < zoneSize; i++) {
      const idx = range.start + ((start - range.start + i) % zoneSize);
      const candidate = seatLabel(idx);
      if (!taken.has(candidate)) {
        seat = candidate;
        break;
      }
    }
    if (!seat) {
      return { ok: false, status: 409, code: "NO_SEATS_AVAILABLE", message: `No seats remain in the ${fareClass} cabin for check-in on this flight.` };
    }
    newlyAssigned = true;
  }

  const passId = randomUUID();
  const qrPayload = signQrPayload(
    {
      typ: "BOARDING_PASS",
      ticketNumber: ticket.ticketNumber,
      reference: booking.reference,
      boardingPassId: passId,
      flightId: booking.flightId,
    },
    booking.flight.arrivalAt,
  );

  let txFailure = false;
  const created = await prisma.$transaction(async (tx) => {
    if (newlyAssigned && seat) {
      await tx.bookingPassenger.update({ where: { id: passenger.id }, data: { seat } });
      await tx.seatReservation.create({
        data: { flightId: booking.flightId, seat, bookingId: booking.id, bookingPassengerId: passenger.id },
      });
    }
    const pass = await tx.boardingPass.create({
      data: {
        id: passId,
        bookingPassengerId: passenger.id,
        ticketId: ticket.id,
        seat,
        boardingGroup: boardingGroupFor(passenger.fareClass ?? booking.fareClass, seat),
        gate: gateFor(booking.flight),
        boardingAt: new Date(booking.flight.departureAt.getTime() - 40 * 60000),
        qrPayload,
      },
    });
    // Booking-level completion: when every seated traveller now holds
    // a pass, the booking itself is CHECKED_IN (the Phase 3/4 state),
    // with the lead seated traveller's seat mirrored onto the booking.
    const travellers = await tx.bookingPassenger.findMany({
      where: { bookingId: booking.id },
      orderBy: { createdAt: "asc" },
      include: { boardingPass: true },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const seated = travellers.filter((p: any) => p.type !== "INFANT");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (seated.every((p: any) => p.boardingPass)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const lead = seated.find((p: any) => p.id === passenger.id) ?? seated[0];
      const leadSeat = lead.id === passenger.id ? seat : (lead.seat ?? null);
      await tx.booking.update({
        where: { id: booking.id },
        data: { status: "CHECKED_IN", seat: leadSeat, checkedInAt: new Date() },
      });
    }
    return pass;
  }, TX_OPTIONS).catch((e: Error & { code?: string }) => {
    if (e.code === "P2002") return null; // concurrent check-in for this traveller, or a seat race
    // Same containment as booking creation (2026-12-05): any other
    // transaction failure (e.g. a P2028 timeout) becomes a 500
    // outcome below — never a rethrow, which Express 4 would turn
    // into a process-killing unhandled rejection.
    console.error("check-in transaction failed:", e);
    txFailure = true;
    return null;
  });
  if (txFailure) {
    return { ok: false, status: 500, code: "TRANSACTION_FAILED", message: "Check-in could not be completed because its database transaction failed. Please try again." };
  }
  if (!created) {
    return { ok: false, status: 409, code: "SEAT_TAKEN", message: "A seat was just taken by another check-in. Please try again." };
  }
  return { ok: true };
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
  if (!enforceCheckinWindow(booking, res)) return;
  if (!enforcePaidForCheckIn(booking, res)) return;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const travellers: any[] = booking.passengers ?? [];

  if (travellers.length === 0) {
    // Legacy booking (no traveller rows — created before Phase 4):
    // original Phase 3 behaviour, one seat for the booking walked
    // over the whole cabin. No BoardingPass can be issued: there is
    // no traveller row to attach it to.
    const taken = await takenSeats(booking.flightId);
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
    return res.json(bookingJson(await bookingWithClasses(updated)));
  }

  // Phase 5: check in every traveller who has not yet checked in.
  // Travellers already holding a pass (from a per-passenger check-in)
  // are skipped, so a mixed flow still completes the booking.
  for (const p of travellers) {
    if (p.boardingPass) continue;
    const outcome = await performPassengerCheckIn(booking, p);
    if (!outcome.ok) return error(res, outcome.status, outcome.code, outcome.message);
  }
  const updated = await prisma.booking.findUnique({ where: { id: booking.id }, include: bookingInclude });
  // Boarding-pass delivery by email + WhatsApp (never blocks check-in).
  for (const p of updated!.passengers ?? []) {
    if (p.boardingPass) await deliverBoardingPass(updated!, p);
  }
  return res.json(bookingJson(await bookingWithClasses(updated!)));
});

// Per-passenger check-in (Phase 5, Module F): one traveller checks in
// and receives their own boarding pass. Access follows the other
// booking-scoped routes: the booking reference is the credential
// (guest flow), with an optional account token accepted.
app.post("/api/bookings/:reference/passengers/:passengerId/check-in", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const passenger = (booking.passengers ?? []).find((p: any) => p.id === req.params.passengerId);
  if (!passenger) return error(res, 404, "PASSENGER_NOT_FOUND", "No traveller with that id exists on this booking.");
  if (booking.status === "CANCELLED" || booking.status === "PENDING") {
    return error(res, 409, "NOT_CHECKABLE", `A ${booking.status.toLowerCase()} booking cannot be checked in.`);
  }
  if (passenger.boardingPass) {
    return error(res, 409, "ALREADY_CHECKED_IN", `${passenger.firstName} ${passenger.lastName} is already checked in.`);
  }
  if (!enforceCheckinWindow(booking, res)) return;
  if (!enforcePaidForCheckIn(booking, res)) return;

  const outcome = await performPassengerCheckIn(booking, passenger);
  if (!outcome.ok) return error(res, outcome.status, outcome.code, outcome.message);

  const updated = await prisma.booking.findUnique({ where: { id: booking.id }, include: bookingInclude });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updatedPassenger = (updated!.passengers ?? []).find((p: any) => p.id === passenger.id)!;
  await deliverBoardingPass(updated!, updatedPassenger);
  return res.status(201).json({
    boardingPass: boardingPassJson(updatedPassenger.boardingPass, updatedPassenger.ticket, updated!),
    booking: bookingJson(await bookingWithClasses(updated!)),
  });
});

// One traveller's boarding pass, including the QR image (a data URL
// rendering of the signed payload — a real, scannable QR code).
app.get("/api/bookings/:reference/passengers/:passengerId/boarding-pass", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const passenger = (booking.passengers ?? []).find((p: any) => p.id === req.params.passengerId);
  if (!passenger) return error(res, 404, "PASSENGER_NOT_FOUND", "No traveller with that id exists on this booking.");
  if (!passenger.boardingPass) {
    return error(res, 404, "NOT_CHECKED_IN", "This traveller has not checked in yet, so no boarding pass exists.");
  }
  // A pass issued earlier does not survive the payment gate: if the
  // booking's payment is not PAID (e.g. it was refunded after
  // check-in), the pass is not valid for travel and is not served.
  if (!enforcePaidForCheckIn(booking, res)) return;
  return res.json({
    boardingPass: {
      ...boardingPassJson(passenger.boardingPass, passenger.ticket, booking),
      qrImage: await qrDataUrl(passenger.boardingPass.qrPayload),
    },
  });
});

// Boarding-pass PDF (distinct document; secure link / surname / owner).
app.get("/api/bookings/:reference/passengers/:passengerId/boarding-pass/pdf", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const passenger = (booking.passengers ?? []).find((p: any) => p.id === req.params.passengerId);
  if (!passenger) return error(res, 404, "PASSENGER_NOT_FOUND", "No traveller with that id exists on this booking.");
  if (!passenger.boardingPass) {
    return error(res, 404, "NOT_CHECKED_IN", "This traveller has not checked in yet, so no boarding pass exists.");
  }
  if (!enforcePaidForCheckIn(booking, res)) return;
  const pdf = await buildBoardingPassPdf(passenger.boardingPass, passenger.ticket, booking);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="skyline-boarding-pass-${booking.reference}.pdf"`);
  return res.send(pdf);
});

// ---------------------------------------------------------------------------
// Booking modification (Phase 4, Module C). Moves a CONFIRMED booking
// to a different flight and/or fare class: the old flight's seats and
// seat holds are released, the new flight is decremented, and every
// traveller is re-priced at the new flight/class fares. The response
// carries the fare difference — with the payment STUB no money moves
// in either direction (nothing was ever collected), so the difference
// is informational until the Phase 6 gateway exists. Checked-in
// bookings cannot be modified (there is no undo-check-in; cancel and
// rebook instead). Seat holds do not transfer: travellers re-pick via
// the optional seatAssignments array (aligned with the seated
// travellers, in booking order) or are assigned at check-in.
// The change is audit-logged.
// ---------------------------------------------------------------------------

app.post("/api/bookings/:reference/modify", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  if (booking.status === "CHECKED_IN") {
    return error(res, 409, "NOT_MODIFIABLE", "A checked-in booking cannot be modified. Cancel it and make a new booking instead.");
  }
  if (booking.status !== "CONFIRMED") {
    return error(res, 409, "NOT_MODIFIABLE", `A ${booking.status.toLowerCase()} booking cannot be modified.`);
  }

  const { flightId, seatAssignments, allowDuplicate } = req.body ?? {};
  if (!flightId || typeof flightId !== "string") {
    return error(res, 400, "VALIDATION_ERROR", "flightId (the new flight) is required.");
  }
  const targetClass: FareClass = req.body?.fareClass ?? booking.fareClass;
  if (!isFareClass(targetClass)) {
    return error(res, 400, "VALIDATION_ERROR", `fareClass must be one of: ${FARE_CLASSES.join(", ")}.`);
  }
  const newFlight = await prisma.flight.findUnique({ where: { id: flightId } });
  if (!newFlight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  if (newFlight.status === "CANCELLED") return error(res, 409, "FLIGHT_NOT_BOOKABLE", "This flight is cancelled and cannot be booked.");
  if (newFlight.departureAt.getTime() <= Date.now()) {
    return error(res, 409, "FLIGHT_DEPARTED", "This flight has already departed and cannot be booked.");
  }
  const sameFlight = newFlight.id === booking.flightId;
  if (sameFlight && targetClass === booking.fareClass) {
    return error(res, 400, "NO_CHANGE", "The booking is already on that flight in that class — nothing to change.");
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const travellers: any[] = booking.passengers ?? [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seatedTravellers: any[] = travellers.filter((p: any) => p.type !== "INFANT");
  // Legacy-shape bookings carry one lead row for several seats; pricing
  // then follows the legacy rule (seats × adult fare). Normal bookings
  // price per traveller type.
  const legacyShape = seatedTravellers.length !== booking.seats;
  const pricingTypes: ("ADULT" | "CHILD" | "INFANT")[] = legacyShape
    ? Array.from({ length: booking.seats }, () => "ADULT" as const)
    : // eslint-disable-next-line @typescript-eslint/no-explicit-any
      travellers.map((p: any) => p.type);

  // Optional seat re-selection on the new flight.
  let newSeats: (string | null)[] = seatedTravellers.map(() => null);
  if (seatAssignments !== undefined) {
    if (!Array.isArray(seatAssignments) || seatAssignments.length !== seatedTravellers.length) {
      return error(res, 400, "VALIDATION_ERROR", `seatAssignments must be an array with one entry per seated passenger (${seatedTravellers.length}).`);
    }
    const seen = new Set<string>();
    newSeats = [];
    for (const raw of seatAssignments) {
      if (raw === null || raw === undefined) {
        newSeats.push(null);
        continue;
      }
      const label = normalizeSeatLabel(raw);
      const idx = label ? seatIndex(label) : null;
      if (!label || idx === null) return error(res, 400, "VALIDATION_ERROR", `Seat ${String(raw)} is not a valid seat label.`);
      if (idx >= newFlight.totalSeats) {
        return error(res, 400, "VALIDATION_ERROR", `Seat ${label} does not exist on the new flight.`);
      }
      const range = classSeatRange(newFlight.totalSeats, targetClass);
      if (idx < range.start || idx >= range.end) {
        return error(res, 400, "VALIDATION_ERROR", `Seat ${label} is not in the ${targetClass} cabin.`);
      }
      if (seen.has(label)) return error(res, 400, "VALIDATION_ERROR", `Seat ${label} was selected more than once.`);
      seen.add(label);
      newSeats.push(label);
    }
    const wanted = newSeats.filter((s): s is string => Boolean(s));
    if (wanted.length > 0) {
      const taken = await takenSeats(newFlight.id);
      const clash = wanted.find((s) => taken.has(s));
      if (clash) return error(res, 409, "SEAT_TAKEN", `Seat ${clash} is already taken on the new flight. Please pick another seat.`);
    }
  }

  // Availability on the target: when the flight is unchanged the
  // booking's own seats are already held, so they are added back.
  const effectiveAvailable = newFlight.availableSeats + (sameFlight ? booking.seats : 0);
  if (effectiveAvailable < booking.seats) {
    return error(res, 409, "INSUFFICIENT_SEATS", "The new flight does not have enough available seats.");
  }
  const soldTarget = await classSoldMap(newFlight.id);
  const ownInTarget = sameFlight && booking.fareClass === targetClass ? booking.seats : 0;
  if (classCapacities(newFlight.totalSeats)[targetClass] - (soldTarget[targetClass] - ownInTarget) < booking.seats) {
    return error(res, 409, "CLASS_UNAVAILABLE", `The ${targetClass} cabin does not have enough seats left on the new flight.`);
  }

  if (!allowDuplicate) {
    const dup = await findDuplicateBooking({
      flightId: newFlight.id,
      bookerEmail: booking.user.email,
      travellers: travellers.length > 0 ? travellers : [{ firstName: booking.user.firstName, lastName: booking.user.lastName }],
      excludeBookingId: booking.id,
    });
    if (dup) return duplicateError(res, dup.reference);
  }

  const oldTotal = Number(booking.totalAmount);
  const newBaseTotal = Math.round(
    pricingTypes.reduce((s, t) => s + fareFor(Number(newFlight.price), targetClass, t), 0) * 100,
  ) / 100;
  const newBreakdown = fareBreakdown(newBaseTotal);
  const newTotal = newBreakdown.total;

  let failure: string | null = null;
  const updated = await prisma.$transaction(async (tx) => {
    if (!sameFlight) {
      const freshNew = await tx.flight.findUnique({ where: { id: newFlight.id } });
      if (!freshNew || freshNew.availableSeats < booking.seats) throw new Error("INSUFFICIENT_SEATS");
      await tx.flight.update({ where: { id: booking.flightId }, data: { availableSeats: { increment: booking.seats } } });
      await tx.flight.update({ where: { id: newFlight.id }, data: { availableSeats: { decrement: booking.seats } } });
    }
    // Release old holds; create the new ones (if seats were re-picked).
    await tx.seatReservation.deleteMany({ where: { bookingId: booking.id } });
    for (let i = 0; i < seatedTravellers.length; i++) {
      const p = seatedTravellers[i];
      const seat = newSeats[i] ?? null;
      await tx.bookingPassenger.update({
        where: { id: p.id },
        data: {
          seat,
          fareClass: targetClass,
          fareAmount: legacyShape ? newBaseTotal : fareFor(Number(newFlight.price), targetClass, p.type),
        },
      });
      if (seat) {
        await tx.seatReservation.create({
          data: { flightId: newFlight.id, seat, bookingId: booking.id, bookingPassengerId: p.id },
        });
      }
    }
    // Infants keep no seat but their fare snapshot follows the change.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const p of travellers.filter((t: any) => t.type === "INFANT")) {
      await tx.bookingPassenger.update({
        where: { id: p.id },
        data: { fareClass: targetClass, fareAmount: fareFor(Number(newFlight.price), targetClass, "INFANT") },
      });
    }
    // An unpaid (PENDING) payment follows the new total. A PAID
    // payment is deliberately NOT rewritten: the fare difference on a
    // paid booking is settled through the payment/refund flow
    // (Phase 6), and the response reports it below.
    await tx.payment.updateMany({
      where: { bookingId: booking.id, status: "PENDING" },
      data: { amount: newTotal, currency: newFlight.currency },
    });
    // Phase 5: tickets follow the modification. Their displayed
    // flight/class/seat content is derived from the booking at read
    // time, so only the stored fare snapshot needs re-syncing — from
    // the travellers' just-updated fare rows, so the ticket can never
    // show a fare the booking no longer carries.
    const repriced = await tx.bookingPassenger.findMany({ where: { bookingId: booking.id } });
    for (const p of repriced) {
      await tx.ticket.updateMany({
        where: { bookingPassengerId: p.id, status: "ISSUED" },
        data: { fareAmount: p.fareAmount, currency: newFlight.currency },
      });
    }
    // E-ticket reissue (spec): version+1, verificationId rotated —
    // every previously issued copy fails verification from here.
    await reissueTickets(tx, booking.id);
    return tx.booking.update({
      where: { id: booking.id },
      data: {
        flightId: newFlight.id,
        fareClass: targetClass,
        totalAmount: newTotal,
        baseFareAmount: newBreakdown.baseFare,
        taxAmount: newBreakdown.taxesAndCharges,
        serviceChargeAmount: newBreakdown.serviceCharge,
        currency: newFlight.currency,
        seat: null, // booking-level check-in seat mirror no longer applies
      },
      include: bookingInclude,
    });
  }, TX_OPTIONS).catch((e: Error & { code?: string }) => {
    if (e.message === "INSUFFICIENT_SEATS") { failure = "INSUFFICIENT_SEATS"; return null; }
    if (e.code === "P2002") { failure = "SEAT_TAKEN"; return null; }
    // Same containment as booking creation (2026-12-05): any other
    // transaction failure (e.g. a P2028 timeout) becomes a 500
    // response below — never a process-killing rethrow.
    console.error("booking modification transaction failed:", e);
    failure = "TRANSACTION_FAILED";
    return null;
  });
  if (!updated) {
    if (failure === "TRANSACTION_FAILED") {
      return error(res, 500, "TRANSACTION_FAILED", "The modification could not be completed because its database transaction failed. The booking was not changed — please try again.");
    }
    if (failure === "SEAT_TAKEN") {
      return error(res, 409, "SEAT_TAKEN", "One of the selected seats has just been taken on the new flight. Please pick another seat.");
    }
    return error(res, 409, "INSUFFICIENT_SEATS", "The new flight does not have enough available seats.");
  }

  const fareDifference = Math.round((newTotal - oldTotal) * 100) / 100;
  await recordAudit({
    actor: req.authUser?.id ?? booking.userId,
    actorRole: req.authUser?.role ?? "PASSENGER",
    action: "bookings.modify",
    entity: "Booking",
    entityId: booking.id,
    metadata: {
      reference: booking.reference,
      fromFlightId: booking.flightId,
      toFlightId: newFlight.id,
      fareClass: targetClass,
      previousTotal: oldTotal,
      newTotal,
      fareDifference,
    },
  });

  await deliverTickets(updated, "TICKET_REISSUED", money);
  return res.json({
    ...bookingJson(await bookingWithClasses(updated)),
    modification: {
      previousFlightId: booking.flightId,
      previousTotal: money(oldTotal),
      fareDifference: money(fareDifference),
      seatsReleased: true,
      // The fare difference is reported, not silently settled: on an
      // unpaid booking the PENDING payment now carries the new total;
      // on a PAID booking the difference is payable (positive) or
      // refundable through the refund workflow (negative) — this
      // endpoint never charges a card itself.
      paymentNote:
        fareDifference === 0
          ? "No fare difference: the payment state is unchanged."
          : "The fare difference is recorded on the booking. Unpaid bookings pay the new total; for paid bookings the difference is settled via the payment/refund workflow — no card is charged by this action.",
    },
  });
});

// ---------------------------------------------------------------------------
// Ticketing & boarding (Phase 5, Modules E + F).
//
// Passenger-facing access follows the existing booking-scoped
// pattern: the booking reference (or the unguessable ticket number)
// is the credential, exactly as GET /api/bookings/:reference has
// always worked for guests; signed-in owners see the same data via
// /api/auth/bookings. Staff endpoints sit behind the usual admin
// gates (boarding:validate for gate work, tickets:read for ticket
// search — admin key also accepted, as on all /api/admin/* routes).
// ---------------------------------------------------------------------------

// All tickets for one booking. Tickets are issued in the booking
// transaction; ensureTickets covers bookings created before Phase 5.
app.get("/api/bookings/:reference/tickets", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  const tickets = await ensureTickets(booking);
  const fresh = await prisma.booking.findUnique({ where: { id: booking.id }, include: bookingInclude });
  // Delivery audit per ticket (email/WhatsApp attempts + status).
  const deliveries = await prisma.notification.findMany({
    where: { bookingId: booking.id, ticketId: { not: null } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return res.json({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tickets: tickets.map((t: any) => ticketJson(t, fresh!, money)),
    deliveries: deliveries.map(notificationJson),
  });
});

// Combined multi-passenger e-ticket PDF (one page per traveller).
// This is the secure link sent by email/WhatsApp (signed token), and
// also answers to surname/owner/staff access like every read here.
app.get("/api/bookings/:reference/tickets/pdf", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  const tickets = await ensureTickets(booking);
  const fresh = await prisma.booking.findUnique({ where: { id: booking.id }, include: bookingInclude });
  const pdf = await buildBookingTicketsPdf(tickets, fresh!, money);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="skyline-ticket-${booking.reference}.pdf"`);
  return res.send(pdf);
});

// Resend tickets by email + WhatsApp (passenger, surname/owner auth).
app.post("/api/bookings/:reference/tickets/resend", bookingLimiter, optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  if (booking.status === "CANCELLED") {
    return error(res, 409, "BOOKING_CANCELLED", "This booking is cancelled; its tickets are void and cannot be resent.");
  }
  await ensureTickets(booking);
  const fresh = await prisma.booking.findUnique({ where: { id: booking.id }, include: bookingInclude });
  await deliverTickets(fresh!, "TICKET_ISSUED", money);
  const deliveries = await prisma.notification.findMany({
    where: { bookingId: booking.id, ticketId: { not: null } },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return res.json({ resent: true, deliveries: deliveries.map(notificationJson) });
});

// Admin resend (staff).
app.post("/api/admin/bookings/:reference/tickets/resend", requireAdminOrPermission("tickets:read"), async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  if (booking.status === "CANCELLED") {
    return error(res, 409, "BOOKING_CANCELLED", "This booking is cancelled; its tickets are void and cannot be resent.");
  }
  await ensureTickets(booking);
  const fresh = await prisma.booking.findUnique({ where: { id: booking.id }, include: bookingInclude });
  await deliverTickets(fresh!, "TICKET_ISSUED", money);
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "tickets.resend", entity: "Booking", entityId: booking.id, metadata: { reference: booking.reference } });
  const deliveries = await prisma.notification.findMany({
    where: { bookingId: booking.id, ticketId: { not: null } },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return res.json({ resent: true, deliveries: deliveries.map(notificationJson) });
});

// One ticket by number, with its full derived content.
app.get("/api/tickets/:ticketNumber", optionalAuth, async (req: Request, res: Response) => {
  const ticket = await prisma.ticket.findUnique({ where: { ticketNumber: req.params.ticketNumber } });
  if (!ticket) return error(res, 404, "TICKET_NOT_FOUND", "No ticket exists with that number.");
  const booking = await prisma.booking.findUnique({ where: { id: ticket.bookingId }, include: bookingInclude });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  return res.json({ ticket: ticketJson(ticket, booking, money) });
});

// The downloadable PDF e-ticket for one ticket (generated on demand
// with pdfkit; the traveller's boarding-pass QR is embedded once
// they have checked in).
app.get("/api/tickets/:ticketNumber/pdf", optionalAuth, async (req: Request, res: Response) => {
  const ticket = await prisma.ticket.findUnique({ where: { ticketNumber: req.params.ticketNumber } });
  if (!ticket) return error(res, 404, "TICKET_NOT_FOUND", "No ticket exists with that number.");
  const booking = await prisma.booking.findUnique({ where: { id: ticket.bookingId }, include: bookingInclude });
  if (!booking || !bookingAccessAllowed(req, booking)) return denyBookingAccess(res);
  const pdf = await buildTicketPdf(ticket, booking, money);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="skyline-ticket-${ticket.ticketNumber}.pdf"`);
  return res.send(pdf);
});

// ---------------------------------------------------------------------------
// Payments, refunds & finance (Phase 6, Module J).
//
// Flow: a booking is created with a PENDING payment under the active
// provider (src/payments.ts). POST /pay initializes the gateway
// checkout (the provider's hosted page — Flutterwave, Skyline's
// active provider since 2026-12-04; Paystack dormant) and returns
// its URL; the payment
// becomes PAID only through the signature-verified webhook or the
// server-side /pay/verify call — applyVerifiedPayment is the single
// funnel, and tickets derive validForTravel from the payment state,
// so nothing else needs to change when money lands. With no gateway
// configured the STUB provider keeps every payment PENDING and
// /pay honestly reports that nothing is being collected.
//
// Refunds: staff request (refunds:request) or auto-request on
// cancellation of a PAID booking → approve (refunds:approve) executes
// through the provider → PROCESSED/FAILED (Paystack may settle
// asynchronously; the refund webhook completes a PENDING execution).
//
// Finance views (finance:read / payments:read) are computed from the
// Payment/Refund/Expense rows at request time — no stored aggregates,
// no hardcoded figures (spec §12 rule 2).
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function paymentStateJson(booking: any, payment: any, extra?: Record<string, unknown>) {
  return {
    reference: booking.reference,
    bookingStatus: booking.status,
    payment: payment
      ? {
          id: payment.id,
          status: payment.status,
          provider: payment.provider,
          providerReference: payment.providerReference ?? null,
          amount: money(payment.amount),
          currency: payment.currency,
          collected: payment.status === "PAID",
          paidAt: payment.paidAt ? payment.paidAt.toISOString() : null,
        }
      : null,
    ...(extra ?? {}),
  };
}

// The booking's current (newest) payment row, or null.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function newestPayment(bookingId: string): Promise<any> {
  return prisma.payment.findFirst({ where: { bookingId }, orderBy: { createdAt: "desc" } });
}

// Start (or resume) payment for a booking. Access follows the other
// booking-scoped endpoints: the reference is the credential.
app.post("/api/bookings/:reference/pay", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  if (booking.status === "CANCELLED") {
    return error(res, 409, "PAYMENT_NOT_AVAILABLE", "A cancelled booking cannot be paid.");
  }
  let payment = await newestPayment(booking.id);
  if (!payment) return error(res, 409, "PAYMENT_NOT_AVAILABLE", "This booking has no payment record.");
  if (payment.status === "PAID") {
    return res.json(paymentStateJson(booking, payment, { note: "This booking is already paid." }));
  }
  if (payment.status === "FAILED") {
    // A failed transaction's reference is spent at the gateway; a
    // retry is a NEW payment row for the same booking total (the
    // booking's current payment is always its newest row).
    payment = await prisma.payment.create({
      data: {
        bookingId: booking.id,
        amount: booking.totalAmount,
        currency: booking.currency,
        status: "PENDING",
        provider: activeProvider().name,
      },
    });
  }
  if (payment.status !== "PENDING") {
    return error(res, 409, "PAYMENT_NOT_AVAILABLE", `A ${payment.status.toLowerCase()} payment cannot be paid again.`);
  }

  // An initialized transaction continues with its own provider; a
  // not-yet-initialized one uses the currently active provider (so a
  // booking made under the stub can be paid once a gateway is
  // configured — the row adopts the active provider at initialize).
  const provider = payment.providerReference ? providerForPayment(payment) : activeProvider();
  if (provider.name === "STUB") {
    return res.json(
      paymentStateJson(booking, payment, {
        authorizationUrl: null,
        note: "Payments are not being collected: no payment gateway is configured, so this payment stays pending and no money is taken. Configure FLUTTERWAVE_SECRET_KEY to enable Flutterwave checkout (Skyline's active provider).",
      }),
    );
  }
  if (!provider.isConfigured()) {
    return error(res, 503, "PAYMENT_PROVIDER_NOT_CONFIGURED", "The payment provider is not configured on the server.");
  }
  const reference = payment.providerReference ?? providerReferenceFor(payment.id);
  try {
    const init = await provider.initialize({
      paymentId: payment.id,
      bookingReference: booking.reference,
      amount: Number(payment.amount),
      currency: payment.currency,
      email: booking.user.email,
      reference,
    });
    const updated = await prisma.payment.update({
      where: { id: payment.id },
      data: { provider: provider.name, providerReference: init.providerReference ?? reference },
    });
    return res.json(
      paymentStateJson(booking, updated, {
        authorizationUrl: init.authorizationUrl,
        note: "Complete payment on the provider's hosted checkout page. The booking is marked paid only after the provider confirms it (webhook or verification) — never on return from checkout alone.",
      }),
    );
  } catch (e) {
    if (e instanceof ProviderNotConfiguredError) {
      return error(res, 503, "PAYMENT_PROVIDER_NOT_CONFIGURED", e.message);
    }
    return error(res, 502, "PAYMENT_PROVIDER_ERROR", e instanceof Error ? e.message : "The payment provider could not initialize the transaction.");
  }
});

// Server-side verification: ask the provider what actually happened
// to this transaction and apply the answer. This is the return-from-
// checkout path — the client's word is never taken.
app.post("/api/bookings/:reference/pay/verify", optionalAuth, async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  const payment = await newestPayment(booking.id);
  if (!payment) return error(res, 409, "PAYMENT_NOT_AVAILABLE", "This booking has no payment record.");
  if (payment.status === "PAID") {
    return res.json(paymentStateJson(booking, payment, { applied: false, duplicate: true, note: "This booking is already paid." }));
  }
  const provider = providerForPayment(payment);
  if (provider.name === "STUB" || !payment.providerReference) {
    return res.json(
      paymentStateJson(booking, payment, {
        applied: false,
        note: "Nothing to verify: no gateway transaction exists for this payment (the stub provider collects no money).",
      }),
    );
  }
  if (!provider.isConfigured()) {
    return error(res, 503, "PAYMENT_PROVIDER_NOT_CONFIGURED", "The payment provider is not configured on the server.");
  }
  try {
    const verified = await provider.verify(payment.providerReference);
    const result = await applyVerifiedPayment(payment, verified, "verify");
    const fresh = await newestPayment(booking.id);
    if (result.mismatch) {
      return res.status(409).json({
        error: {
          code: "PAYMENT_AMOUNT_MISMATCH",
          message: "The provider reported a different amount or currency than this booking's payment. Nothing was applied; finance has been notified via the audit log.",
        },
      });
    }
    return res.json(paymentStateJson(booking, fresh, { applied: result.applied, duplicate: result.duplicate ?? false }));
  } catch (e) {
    if (e instanceof ProviderNotConfiguredError) {
      return error(res, 503, "PAYMENT_PROVIDER_NOT_CONFIGURED", e.message);
    }
    return error(res, 502, "PAYMENT_PROVIDER_ERROR", e instanceof Error ? e.message : "The payment provider could not verify the transaction.");
  }
});

// Current payment state for a booking (no side effects).
app.get("/api/bookings/:reference/payment", async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: bookingInclude,
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  const payment = await newestPayment(booking.id);
  return res.json(paymentStateJson(booking, payment));
});

// Paystack webhook. The raw-body parser for this path is registered
// before express.json() at the top of this file. Signature first:
// an unsigned or badly-signed event changes nothing. Responses are
// 200 for every authentic event (applied or not) so the provider
// does not retry events we have deliberately recorded as handled;
// replays are safe because applyVerifiedPayment is idempotent.
app.post("/api/payments/webhook/paystack", async (req: Request, res: Response) => {
  const provider = providerForPayment({ provider: "PAYSTACK" });
  const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  const signature = req.header("x-paystack-signature");
  if (!provider.verifyWebhookSignature(rawBody, signature)) {
    return error(res, 401, "INVALID_WEBHOOK_SIGNATURE", "The webhook signature did not verify.");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let event: any;
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return error(res, 400, "INVALID_WEBHOOK_BODY", "The webhook body was not valid JSON.");
  }
  const data = event?.data ?? {};

  if (event?.event === "charge.success") {
    const reference = typeof data.reference === "string" ? data.reference : null;
    const payment = reference ? await prisma.payment.findUnique({ where: { providerReference: reference } }) : null;
    if (!payment) {
      await recordAudit({
        actor: "system:payment-webhook",
        action: "payments.webhook_unmatched",
        entity: "Payment",
        metadata: { reference, event: event.event },
      });
      return res.json({ received: true, applied: false, reason: "unknown reference" });
    }
    const result = await applyVerifiedPayment(
      payment,
      { outcome: "PAID", amount: roundMoney(Number(data.amount ?? 0) / 100), currency: String(data.currency ?? "") },
      "webhook",
    );
    return res.json({ received: true, applied: result.applied, duplicate: result.duplicate ?? false, mismatch: result.mismatch ?? false });
  }

  if (event?.event === "refund.processed" || event?.event === "refund.failed") {
    // Paystack refund events carry the refund object: its id is the
    // reference we stored at execution time; fall back to the newest
    // in-flight refund for the transaction reference.
    const refundId = data?.id !== undefined ? String(data.id) : null;
    const txReference = typeof data?.transaction === "string" ? data.transaction : typeof data?.reference === "string" ? data.reference : null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const refund: any =
      (refundId ? await prisma.refund.findFirst({ where: { providerReference: refundId } }) : null) ??
      (txReference
        ? await prisma.refund.findFirst({
            where: { payment: { providerReference: txReference }, status: "APPROVED" },
            orderBy: { createdAt: "desc" },
          })
        : null);
    if (!refund) return res.json({ received: true, applied: false, reason: "unknown refund" });
    if (refund.status === "PROCESSED" || refund.status === "FAILED") {
      return res.json({ received: true, applied: false, duplicate: true });
    }
    if (event.event === "refund.processed") {
      await prisma.refund.update({
        where: { id: refund.id },
        data: { status: "PROCESSED", processedAt: new Date() },
      });
      await refreshPaymentRefundState(refund.paymentId);
      await recordAudit({
        actor: "system:payment-webhook",
        action: "refunds.processed",
        entity: "Refund",
        entityId: refund.id,
        metadata: { paymentId: refund.paymentId },
      });
      // Phase 7 (Module L): refund-processed event to the booker.
      const refundedBooking = await prisma.booking.findUnique({
        where: { id: refund.bookingId },
        include: bookingInclude,
      });
      if (refundedBooking) {
        await notifyBooking(refundedBooking, "REFUND_PROCESSED", { amount: money(refund.amount), currency: refund.currency });
      }
      return res.json({ received: true, applied: true });
    }
    await prisma.refund.update({ where: { id: refund.id }, data: { status: "FAILED" } });
    await recordAudit({
      actor: "system:payment-webhook",
      action: "refunds.failed",
      entity: "Refund",
      entityId: refund.id,
      metadata: { paymentId: refund.paymentId },
    });
    return res.json({ received: true, applied: true });
  }

  return res.json({ received: true, ignored: true });
});

// Flutterwave webhook (Skyline's active provider, Samuel 2026-12-04).
//
// Authentication — TWO schemes, by account API version (see
// FlutterwaveProvider): v3 deliveries carry a "verif-hash" header
// whose value must equal the secret hash configured in the
// Flutterwave dashboard (FLUTTERWAVE_WEBHOOK_SECRET); v4 deliveries
// carry a "flutterwave-signature" header instead (base64
// HMAC-SHA256 of the raw body, same secret). When the signature
// header is present it is the ONLY check — a failed signature never
// falls back to verif-hash.
//
// Envelope — the shapes differ by version too, and the handler
// normalises them: the event name sits in "event" (v3) or "type"
// (v4); the charge reference in data.tx_ref (v3) or data.reference
// (v4); data.status is lowercase under v3 and uppercase under v4,
// so it is compared case-insensitively. A delivery carrying only
// Flutterwave's transaction id is resolved through the provider's
// own verify-by-id record before anything is applied.
//
// HISTORY (2026-12-05): the first two live test payments' webhooks
// were delivered and answered 200, yet neither booking flipped —
// the deliveries used the current envelope (event name in "type",
// uppercase status), which the original handler did not recognise,
// so both fell through to the silent {ignored:true} branch and only
// the /pay/verify path applied them. Every branch below now logs
// (scheme, event, reference, status, outcome — never secrets or
// header values) so a future delivery is diagnosable from the
// server log alone.
//
// charge.completed completes the payment through the same
// idempotent applyVerifiedPayment funnel, keyed by the tx_ref
// stored as the payment's providerReference; a "failed" charge
// closes a still-PENDING payment as FAILED so the customer can
// retry. Everything else is acknowledged. Flutterwave refund
// webhook events are NOT handled here: their payload shape could
// not be confirmed against Flutterwave's documentation when this
// was written, so refunds settle through the provider refund call
// itself rather than a guessed webhook contract.
app.post("/api/payments/webhook/flutterwave", async (req: Request, res: Response) => {
  const provider = providerForPayment({ provider: "FLUTTERWAVE" });
  const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  const log = (msg: string) => console.log(`[payments/flutterwave-webhook] ${msg}`);

  // Authenticate first, under whichever scheme the delivery uses.
  const signature = req.header("flutterwave-signature");
  const verifHash = req.header("verif-hash");
  let scheme: "v4-signature" | "v3-verif-hash" | null = null;
  if (signature) {
    if (provider.verifyWebhookBodySignature?.(rawBody, signature)) scheme = "v4-signature";
  } else if (provider.verifyWebhookSignature(rawBody, verifHash)) {
    scheme = "v3-verif-hash";
  }
  if (!scheme) {
    log(`rejected: authentication failed (signature header ${signature ? "present" : "absent"}, verif-hash header ${verifHash ? "present" : "absent"})`);
    return error(res, 401, "INVALID_WEBHOOK_SIGNATURE", "The webhook authentication did not verify.");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let event: any;
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    log(`rejected: body was not valid JSON (scheme ${scheme})`);
    return error(res, 400, "INVALID_WEBHOOK_BODY", "The webhook body was not valid JSON.");
  }
  const data = event?.data ?? {};
  const eventName = typeof event?.event === "string" ? event.event : typeof event?.type === "string" ? event.type : null;
  const txRef =
    typeof data.tx_ref === "string" ? data.tx_ref : typeof data.reference === "string" ? data.reference : null;
  const status = typeof data.status === "string" ? data.status.toLowerCase() : "";
  log(
    `received: scheme=${scheme} event=${eventName ?? "(none)"} txRef=${txRef ?? "(none)"} status=${status || "(none)"} dataKeys=${Object.keys(data).join(",") || "(none)"}`,
  );

  if (eventName === "charge.completed") {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let payment: any = txRef ? await prisma.payment.findUnique({ where: { providerReference: txRef } }) : null;
    // A delivery carrying only Flutterwave's transaction id: ask
    // the provider for the transaction and take the reference (and
    // the outcome) from ITS record, never from the body's claims.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let verifiedById: any = null;
    if (!payment && data.id !== undefined && data.id !== null && provider.verifyByTransactionId) {
      try {
        const verified = await provider.verifyByTransactionId(String(data.id));
        if (verified.txRef) {
          payment = await prisma.payment.findUnique({ where: { providerReference: verified.txRef } });
          if (payment) verifiedById = verified;
        }
      } catch (e) {
        log(`verify-by-id failed for transaction ${String(data.id)}: ${e instanceof Error ? e.message : "unknown error"}`);
      }
    }
    if (!payment) {
      log(`not applied: no payment matches txRef=${txRef ?? "(none)"} (transaction id ${data.id ?? "(none)"})`);
      await recordAudit({
        actor: "system:payment-webhook",
        action: "payments.webhook_unmatched",
        entity: "Payment",
        metadata: { reference: txRef, event: eventName, provider: "FLUTTERWAVE" },
      });
      return res.json({ received: true, applied: false, reason: "unknown tx_ref" });
    }
    if (verifiedById) {
      const result = await applyVerifiedPayment(payment, verifiedById, "webhook");
      log(`verify-by-id outcome: applied=${result.applied} duplicate=${result.duplicate ?? false} mismatch=${result.mismatch ?? false} paymentStatus=${result.status}`);
      return res.json({ received: true, applied: result.applied, duplicate: result.duplicate ?? false, mismatch: result.mismatch ?? false });
    }
    if (status === "successful") {
      const result = await applyVerifiedPayment(
        payment,
        { outcome: "PAID", amount: roundMoney(Number(data.amount ?? 0)), currency: String(data.currency ?? "") },
        "webhook",
      );
      log(`charge successful: applied=${result.applied} duplicate=${result.duplicate ?? false} mismatch=${result.mismatch ?? false} paymentStatus=${result.status}`);
      return res.json({ received: true, applied: result.applied, duplicate: result.duplicate ?? false, mismatch: result.mismatch ?? false });
    }
    if (status === "failed") {
      const failed = await applyVerifiedPayment(payment, { outcome: "FAILED", amount: 0, currency: "" }, "webhook");
      log(`charge failed: applied=${failed.applied} duplicate=${failed.duplicate ?? false} paymentStatus=${failed.status}`);
      return res.json({ received: true, applied: failed.applied, duplicate: failed.duplicate ?? false });
    }
    log(`not applied: unrecognised charge status "${status || "(missing)"}" for txRef=${txRef ?? "(none)"}`);
    return res.json({ received: true, ignored: true });
  }

  log(`ignored: event ${eventName ?? "(none)"} is not handled`);
  return res.json({ received: true, ignored: true });
});

// --- Refunds (admin) ---------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function refundJson(r: any) {
  return {
    id: r.id,
    paymentId: r.paymentId,
    bookingId: r.bookingId,
    bookingReference: r.booking?.reference ?? null,
    amount: money(r.amount),
    currency: r.currency,
    reason: r.reason,
    status: r.status,
    requestedBy: r.requestedBy,
    approvedBy: r.approvedBy ?? null,
    providerReference: r.providerReference ?? null,
    processedAt: r.processedAt ? r.processedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const refundInclude = { booking: { select: { reference: true } } };

app.get("/api/admin/refunds", requireAdminOrPermission("finance:read"), async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const status = typeof req.query.status === "string" ? req.query.status : null;
  const REFUND_STATUSES = ["REQUESTED", "APPROVED", "REJECTED", "PROCESSED", "FAILED"];
  if (status && !REFUND_STATUSES.includes(status)) {
    return error(res, 400, "VALIDATION_ERROR", `status must be one of: ${REFUND_STATUSES.join(", ")}.`);
  }
  const refunds = await prisma.refund.findMany({
    where: { ...(status ? { status: status as RefundStatus } : {}) },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: refundInclude,
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "refunds.list", entity: "Refund", metadata: { count: refunds.length } });
  return res.json({ refunds: refunds.map(refundJson) });
});

// Request a refund against a booking's current payment. Only a PAID
// payment holds money that can go back — for anything else the honest
// answer is that there is nothing to refund.
app.post("/api/admin/refunds", requireAdminOrPermission("refunds:request"), async (req: Request, res: Response) => {
  const { bookingReference, reason, amount } = req.body ?? {};
  if (typeof bookingReference !== "string" || typeof reason !== "string" || reason.trim().length === 0) {
    return error(res, 400, "VALIDATION_ERROR", "bookingReference and a non-empty reason are required.");
  }
  const booking = await prisma.booking.findUnique({ where: { reference: bookingReference } });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  const payment = await newestPayment(booking.id);
  if (!payment || payment.status !== "PAID") {
    return error(res, 409, "REFUND_NOT_AVAILABLE", "This booking has no collected payment to refund — no money was taken for it.");
  }
  const available = await refundableAmount(payment.id);
  const requested = amount === undefined ? available : Number(amount);
  if (!Number.isFinite(requested) || requested <= 0 || roundMoney(requested) > available) {
    return error(res, 400, "VALIDATION_ERROR", `amount must be a positive number no greater than the refundable remainder (${money(available)} ${payment.currency}).`);
  }
  const { actor, actorRole } = auditActor(req);
  const refund = await prisma.refund.create({
    data: {
      paymentId: payment.id,
      bookingId: booking.id,
      amount: roundMoney(requested),
      currency: payment.currency,
      reason: reason.trim(),
      requestedBy: actor,
    },
    include: refundInclude,
  });
  await recordAudit({
    actor, actorRole, action: "refunds.request", entity: "Refund", entityId: refund.id,
    metadata: { bookingReference, amount: roundMoney(requested), currency: payment.currency },
  });
  return res.status(201).json({ refund: refundJson(refund) });
});

// Approve a requested refund and execute it through the provider.
// Execution outcomes: PROCESSED (money on its way back / settled),
// PENDING at the gateway (row stays APPROVED; the refund webhook
// completes it), FAILED (gateway refused — row records it), or
// NOT_REQUIRED (provider collected nothing — only reachable with
// inconsistent hand-seeded data, since refunds require PAID).
app.post("/api/admin/refunds/:id/approve", requireAdminOrPermission("refunds:approve"), async (req: Request, res: Response) => {
  const refund = await prisma.refund.findUnique({ where: { id: req.params.id }, include: refundInclude });
  if (!refund) return error(res, 404, "REFUND_NOT_FOUND", "No refund exists with that id.");
  if (refund.status !== "REQUESTED") {
    return error(res, 409, "REFUND_NOT_ACTIONABLE", `A ${refund.status.toLowerCase()} refund cannot be approved.`);
  }
  const payment = await prisma.payment.findUnique({ where: { id: refund.paymentId } });
  if (!payment) return error(res, 409, "REFUND_NOT_AVAILABLE", "The refund's payment record no longer exists.");
  const { actor, actorRole } = auditActor(req);
  const provider = providerForPayment(payment);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let result: any;
  try {
    result = await provider.refund({
      providerReference: payment.providerReference ?? "",
      amount: Number(refund.amount),
      currency: refund.currency,
    });
  } catch (e) {
    if (e instanceof ProviderNotConfiguredError) {
      return error(res, 503, "PAYMENT_PROVIDER_NOT_CONFIGURED", e.message);
    }
    await prisma.refund.update({ where: { id: refund.id }, data: { status: "FAILED", approvedBy: actor } });
    await recordAudit({
      actor, actorRole, action: "refunds.failed", entity: "Refund", entityId: refund.id,
      metadata: { error: e instanceof Error ? e.message : "provider error" },
    });
    return error(res, 502, "PAYMENT_PROVIDER_ERROR", e instanceof Error ? e.message : "The payment provider could not execute the refund.");
  }

  if (result.outcome === "PROCESSED") {
    const updated = await prisma.refund.update({
      where: { id: refund.id },
      data: { status: "PROCESSED", approvedBy: actor, providerReference: result.providerReference, processedAt: new Date() },
      include: refundInclude,
    });
    await refreshPaymentRefundState(refund.paymentId);
    await recordAudit({ actor, actorRole, action: "refunds.processed", entity: "Refund", entityId: refund.id, metadata: { amount: Number(refund.amount) } });
    // Phase 7 (Module L): refund-processed event to the booker.
    const refundedBooking = await prisma.booking.findUnique({
      where: { id: refund.bookingId },
      include: bookingInclude,
    });
    if (refundedBooking) {
      await notifyBooking(refundedBooking, "REFUND_PROCESSED", { amount: money(refund.amount), currency: refund.currency });
    }
    return res.json({ refund: refundJson(updated), execution: result });
  }
  if (result.outcome === "PENDING") {
    const updated = await prisma.refund.update({
      where: { id: refund.id },
      data: { status: "APPROVED", approvedBy: actor, providerReference: result.providerReference },
      include: refundInclude,
    });
    await recordAudit({ actor, actorRole, action: "refunds.approved", entity: "Refund", entityId: refund.id, metadata: { gatewayState: "pending", note: result.message } });
    return res.json({ refund: refundJson(updated), execution: result });
  }
  // FAILED or NOT_REQUIRED at the gateway.
  const updated = await prisma.refund.update({
    where: { id: refund.id },
    data: { status: "FAILED", approvedBy: actor },
    include: refundInclude,
  });
  await recordAudit({ actor, actorRole, action: "refunds.failed", entity: "Refund", entityId: refund.id, metadata: { note: result.message } });
  return res.json({ refund: refundJson(updated), execution: result });
});

app.post("/api/admin/refunds/:id/reject", requireAdminOrPermission("refunds:approve"), async (req: Request, res: Response) => {
  const refund = await prisma.refund.findUnique({ where: { id: req.params.id }, include: refundInclude });
  if (!refund) return error(res, 404, "REFUND_NOT_FOUND", "No refund exists with that id.");
  if (refund.status !== "REQUESTED") {
    return error(res, 409, "REFUND_NOT_ACTIONABLE", `A ${refund.status.toLowerCase()} refund cannot be rejected.`);
  }
  const { actor, actorRole } = auditActor(req);
  const updated = await prisma.refund.update({
    where: { id: refund.id },
    data: { status: "REJECTED", approvedBy: actor },
    include: refundInclude,
  });
  await recordAudit({ actor, actorRole, action: "refunds.reject", entity: "Refund", entityId: refund.id, metadata: {} });
  return res.json({ refund: refundJson(updated) });
});

// --- Payments ledger + finance reports (admin) -------------------------------

app.get("/api/admin/payments", requireAdminOrPermission("payments:read"), async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const status = typeof req.query.status === "string" ? req.query.status : null;
  const provider = typeof req.query.provider === "string" ? req.query.provider : null;
  const PAYMENT_STATUSES = ["PENDING", "PAID", "FAILED", "REFUNDED", "CANCELLED"];
  if (status && !PAYMENT_STATUSES.includes(status)) {
    return error(res, 400, "VALIDATION_ERROR", `status must be one of: ${PAYMENT_STATUSES.join(", ")}.`);
  }
  const payments = await prisma.payment.findMany({
    where: {
      ...(status ? { status: status as PaymentStatus } : {}),
      ...(provider ? { provider } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: {
      booking: {
        include: {
          flight: { select: { flightNumber: true, origin: true, destination: true, departureAt: true } },
          user: { select: { email: true, firstName: true, lastName: true } },
        },
      },
    },
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "payments.list", entity: "Payment", metadata: { count: payments.length } });
  return res.json({
    payments: payments.map((p) => ({
      id: p.id,
      bookingReference: p.booking.reference,
      passenger: { name: `${p.booking.user.firstName} ${p.booking.user.lastName}`, email: p.booking.user.email },
      flight: {
        flightNumber: p.booking.flight.flightNumber,
        route: `${p.booking.flight.origin} → ${p.booking.flight.destination}`,
        departureAt: p.booking.flight.departureAt.toISOString(),
      },
      amount: money(p.amount),
      currency: p.currency,
      status: p.status,
      provider: p.provider,
      providerReference: p.providerReference ?? null,
      paidAt: p.paidAt ? p.paidAt.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    })),
  });
});

// Period parsing shared by the finance reports: ?from=YYYY-MM-DD and
// ?to=YYYY-MM-DD (both optional; defaults: all time up to now).
function financePeriod(req: Request): { from: Date | null; to: Date | null } | null {
  const parse = (v: unknown): Date | null | undefined => {
    if (v === undefined) return null;
    if (typeof v !== "string") return undefined;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? undefined : d;
  };
  const from = parse(req.query.from);
  const toRaw = parse(req.query.to);
  if (from === undefined || toRaw === undefined) return null;
  // `to` is inclusive of its whole day when a bare date is given.
  const to = toRaw && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to)) ? new Date(toRaw.getTime() + 24 * 60 * 60000 - 1) : toRaw;
  return { from, to };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function inPeriod(d: Date | null, period: { from: Date | null; to: Date | null }): boolean {
  if (!d) return false;
  if (period.from && d.getTime() < period.from.getTime()) return false;
  if (period.to && d.getTime() > period.to.getTime()) return false;
  return true;
}

app.get("/api/admin/finance/summary", requireAdminOrPermission("finance:read"), async (req: Request, res: Response) => {
  const period = financePeriod(req);
  if (!period) return error(res, 400, "VALIDATION_ERROR", "from/to must be valid dates (YYYY-MM-DD).");
  const [paidPayments, processedRefunds, expenses, outstanding] = await Promise.all([
    prisma.payment.findMany({ where: { status: { in: ["PAID", "REFUNDED"] }, paidAt: { not: null } } }),
    prisma.refund.findMany({ where: { status: "PROCESSED", processedAt: { not: null } } }),
    prisma.expense.findMany(),
    prisma.payment.findMany({
      where: { status: "PENDING", booking: { status: { in: ["CONFIRMED", "CHECKED_IN"] } } },
    }),
  ]);
  interface Bucket { collectedRevenue: number; refundsProcessed: number; expenses: number; outstandingCount: number; outstandingAmount: number }
  const buckets = new Map<string, Bucket>();
  const bucket = (currency: string): Bucket => {
    const b = buckets.get(currency) ?? { collectedRevenue: 0, refundsProcessed: 0, expenses: 0, outstandingCount: 0, outstandingAmount: 0 };
    buckets.set(currency, b);
    return b;
  };
  for (const p of paidPayments) if (inPeriod(p.paidAt, period)) bucket(p.currency).collectedRevenue += Number(p.amount);
  for (const r of processedRefunds) if (inPeriod(r.processedAt, period)) bucket(r.currency).refundsProcessed += Number(r.amount);
  for (const e of expenses) if (inPeriod(e.date, period)) bucket(e.currency).expenses += Number(e.amount);
  // Outstanding is a snapshot of what is owed right now, not a period
  // figure: unpaid payments on live bookings.
  for (const p of outstanding) {
    const b = bucket(p.currency);
    b.outstandingCount += 1;
    b.outstandingAmount += Number(p.amount);
  }
  const currencies: Record<string, unknown> = {};
  for (const [currency, b] of buckets) {
    currencies[currency] = {
      collectedRevenue: money(roundMoney(b.collectedRevenue)),
      refundsProcessed: money(roundMoney(b.refundsProcessed)),
      expenses: money(roundMoney(b.expenses)),
      net: money(roundMoney(b.collectedRevenue - b.refundsProcessed - b.expenses)),
      outstanding: { count: b.outstandingCount, amount: money(roundMoney(b.outstandingAmount)) },
    };
  }
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "finance.summary", entity: "Payment", metadata: {} });
  return res.json({
    period: { from: period.from ? period.from.toISOString() : null, to: period.to ? period.to.toISOString() : null },
    currencies,
    provider: { active: activeProvider().name, flutterwaveConfigured: flutterwaveConfigured(), paystackConfigured: paystackConfigured() },
  });
});

app.get("/api/admin/finance/revenue", requireAdminOrPermission("finance:read"), async (req: Request, res: Response) => {
  const period = financePeriod(req);
  if (!period) return error(res, 400, "VALIDATION_ERROR", "from/to must be valid dates (YYYY-MM-DD).");
  const groupBy = typeof req.query.groupBy === "string" ? req.query.groupBy : "route";
  if (!["route", "flight", "day", "month"].includes(groupBy)) {
    return error(res, 400, "VALIDATION_ERROR", "groupBy must be one of: route, flight, day, month.");
  }
  const payments = await prisma.payment.findMany({
    where: { status: { in: ["PAID", "REFUNDED"] }, paidAt: { not: null } },
    include: { booking: { include: { flight: { select: { flightNumber: true, origin: true, destination: true } } } } },
    orderBy: { paidAt: "asc" },
  });
  interface Row { key: string; label: string; currency: string; payments: number; amount: number }
  const rows = new Map<string, Row>();
  for (const p of payments) {
    if (!inPeriod(p.paidAt, period)) continue;
    const f = p.booking.flight;
    const paid = p.paidAt as Date;
    const { key, label } =
      groupBy === "route"
        ? { key: `${f.origin}-${f.destination}`, label: `${f.origin} → ${f.destination}` }
        : groupBy === "flight"
          ? { key: f.flightNumber, label: `${f.flightNumber} (${f.origin} → ${f.destination})` }
          : groupBy === "day"
            ? { key: paid.toISOString().slice(0, 10), label: paid.toISOString().slice(0, 10) }
            : { key: paid.toISOString().slice(0, 7), label: paid.toISOString().slice(0, 7) };
    const mapKey = `${p.currency}|${key}`;
    const row = rows.get(mapKey) ?? { key, label, currency: p.currency, payments: 0, amount: 0 };
    row.payments += 1;
    row.amount += Number(p.amount);
    rows.set(mapKey, row);
  }
  const out = [...rows.values()]
    .sort((a, b) => (groupBy === "day" || groupBy === "month" ? a.key.localeCompare(b.key) : b.amount - a.amount))
    .map((r) => ({ ...r, amount: money(roundMoney(r.amount)) }));
  return res.json({ groupBy, period: { from: period.from ? period.from.toISOString() : null, to: period.to ? period.to.toISOString() : null }, rows: out });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function expenseJson(e: any) {
  return {
    id: e.id,
    date: e.date.toISOString(),
    category: e.category,
    amount: money(e.amount),
    currency: e.currency,
    note: e.note ?? null,
    createdBy: e.createdBy,
    createdAt: e.createdAt.toISOString(),
  };
}

app.get("/api/admin/finance/expenses", requireAdminOrPermission("finance:read"), async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const expenses = await prisma.expense.findMany({ orderBy: { date: "desc" }, take: limit });
  return res.json({ expenses: expenses.map(expenseJson) });
});

// Expense creation is gated by finance:read — the Module J permission
// atom set has no separate finance:write (roadmap §4.1), and the
// roles holding finance:read are exactly the finance staff.
app.post("/api/admin/finance/expenses", requireAdminOrPermission("finance:read"), async (req: Request, res: Response) => {
  const { date, category, amount, currency, note } = req.body ?? {};
  const parsedDate = date === undefined ? new Date() : new Date(date);
  if (
    typeof category !== "string" || category.trim().length === 0 ||
    typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 ||
    Number.isNaN(parsedDate.getTime()) ||
    (currency !== undefined && typeof currency !== "string") ||
    (note !== undefined && note !== null && typeof note !== "string")
  ) {
    return error(res, 400, "VALIDATION_ERROR", "category (non-empty), a positive numeric amount and a valid date are required.");
  }
  const { actor, actorRole } = auditActor(req);
  const expense = await prisma.expense.create({
    data: {
      date: parsedDate,
      category: category.trim().toUpperCase(),
      amount: roundMoney(amount),
      currency: (currency ?? "NGN").toUpperCase(),
      note: note ?? null,
      createdBy: actor,
    },
  });
  await recordAudit({
    actor, actorRole, action: "finance.expense.create", entity: "Expense", entityId: expense.id,
    metadata: { category: expense.category, amount: Number(expense.amount), currency: expense.currency },
  });
  return res.status(201).json({ expense: expenseJson(expense) });
});

// --- Reports & analytics (Phase 8, Module M) ---------------------------------
// One JSON endpoint per report family in src/reports.ts (permission
// reports:read), each computed from the live rows at request time, and
// a PDF/XLSX export per report (permission reports:export) rendered
// from the SAME report object by src/reportExport.ts, so an export can
// never disagree with the JSON. Routes are registered per report name
// (not as a :param route) so the OpenAPI inventory stays concrete.
for (const reportName of REPORT_NAMES) {
  app.get(`/api/admin/reports/${reportName}`, requireAdminOrPermission("reports:read"), async (req: Request, res: Response) => {
    const period = parseReportPeriod(req.query as Record<string, unknown>);
    if (!period) return error(res, 400, "VALIDATION_ERROR", "from/to must be valid dates (YYYY-MM-DD).");
    try {
      const data = await REPORT_BUILDERS[reportName](req.query as Record<string, unknown>, period);
      const { actor, actorRole } = auditActor(req);
      await recordAudit({ actor, actorRole, action: "reports.read", entity: "Report", entityId: reportName, metadata: {} });
      return res.json(data);
    } catch (err) {
      if (err instanceof ReportValidationError) return error(res, 400, "VALIDATION_ERROR", err.message);
      throw err;
    }
  });

  app.get(`/api/admin/reports/${reportName}/export`, requireAdminOrPermission("reports:export"), async (req: Request, res: Response) => {
    const format = typeof req.query.format === "string" ? req.query.format.toLowerCase() : "pdf";
    if (format !== "pdf" && format !== "xlsx") {
      return error(res, 400, "VALIDATION_ERROR", "format must be pdf or xlsx.");
    }
    const period = parseReportPeriod(req.query as Record<string, unknown>);
    if (!period) return error(res, 400, "VALIDATION_ERROR", "from/to must be valid dates (YYYY-MM-DD).");
    try {
      const data = await REPORT_BUILDERS[reportName](req.query as Record<string, unknown>, period);
      const { actor, actorRole } = auditActor(req);
      await recordAudit({
        actor, actorRole, action: "reports.export", entity: "Report", entityId: reportName,
        metadata: { format },
      });
      const filename = `skyline-${reportName}-report.${format}`;
      if (format === "pdf") {
        const buffer = await renderReportPdf(reportName as ReportName, data);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        return res.send(buffer);
      }
      const buffer = renderReportXlsx(reportName as ReportName, data);
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      return res.send(buffer);
    } catch (err) {
      if (err instanceof ReportValidationError) return error(res, 400, "VALIDATION_ERROR", err.message);
      throw err;
    }
  });
}

// Staff boarding validation (Module F): a gate agent scans the QR
// (its signed payload) or keys in ticket number + booking reference.
// The signature is verified, the pass is loaded, and boardedAt is set
// exactly once — a second scan is a 409, which is what prevents
// duplicate boarding. Every outcome is audit-logged.
app.post("/api/admin/boarding/validate", requireAdminOrPermission("boarding:validate"), async (req: Request, res: Response) => {
  const { payload, ticketNumber, reference } = req.body ?? {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pass: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ticket: any = null;

  if (typeof payload === "string" && payload.length > 0) {
    const decoded = verifyQrPayload(payload);
    if (!decoded) {
      return error(res, 400, "INVALID_QR", "This QR code could not be verified. It may be forged, damaged or expired.");
    }
    pass = await prisma.boardingPass.findUnique({ where: { id: decoded.boardingPassId } });
    if (!pass) return error(res, 404, "BOARDING_PASS_NOT_FOUND", "No boarding pass matches this QR code.");
    ticket = await prisma.ticket.findUnique({ where: { id: pass.ticketId } });
    if (!ticket || ticket.ticketNumber !== decoded.ticketNumber) {
      return error(res, 400, "INVALID_QR", "This QR code does not match the ticket it claims to belong to.");
    }
  } else if (typeof ticketNumber === "string" && typeof reference === "string") {
    ticket = await prisma.ticket.findUnique({ where: { ticketNumber } });
    if (!ticket) return error(res, 404, "TICKET_NOT_FOUND", "No ticket exists with that number.");
    const booking = await prisma.booking.findUnique({ where: { id: ticket.bookingId } });
    if (!booking || booking.reference !== reference) {
      return error(res, 400, "REFERENCE_MISMATCH", "That ticket number and booking reference do not belong together.");
    }
    if (ticket.status === "VOID" || booking.status === "CANCELLED") {
      const { actor, actorRole } = auditActor(req);
      await recordAudit({ actor, actorRole, action: "boarding.validate.rejected", entity: "Ticket", entityId: ticket.id, metadata: { ticketNumber: ticket.ticketNumber, reason: "TICKET_VOID" } });
      return error(res, 409, "TICKET_VOID", "This ticket was voided when its booking was cancelled. The passenger must not board.");
    }
    pass = await prisma.boardingPass.findUnique({ where: { ticketId: ticket.id } });
    if (!pass) return error(res, 404, "NOT_CHECKED_IN", "This traveller has not checked in yet, so there is no boarding pass to validate.");
  } else {
    return error(res, 400, "VALIDATION_ERROR", "Provide either payload (the scanned QR content) or ticketNumber + reference.");
  }

  const booking = await prisma.booking.findUnique({ where: { id: ticket.bookingId }, include: bookingInclude });
  const { actor, actorRole } = auditActor(req);

  if (ticket.status === "VOID" || booking!.status === "CANCELLED") {
    await recordAudit({ actor, actorRole, action: "boarding.validate.rejected", entity: "Ticket", entityId: ticket.id, metadata: { ticketNumber: ticket.ticketNumber, reason: "TICKET_VOID" } });
    return error(res, 409, "TICKET_VOID", "This ticket was voided when its booking was cancelled. The passenger must not board.");
  }
  if (!bookingIsPaid(booking)) {
    await recordAudit({ actor, actorRole, action: "boarding.validate.rejected", entity: "Ticket", entityId: ticket.id, metadata: { ticketNumber: ticket.ticketNumber, reason: "PAYMENT_REQUIRED" } });
    return error(res, 409, "PAYMENT_REQUIRED", "This booking's payment has not been completed. The passenger must not board.");
  }
  if (pass.boardedAt) {
    await recordAudit({ actor, actorRole, action: "boarding.validate.rejected", entity: "BoardingPass", entityId: pass.id, metadata: { ticketNumber: ticket.ticketNumber, reason: "ALREADY_BOARDED", boardedAt: pass.boardedAt.toISOString() } });
    return res.status(409).json({
      error: {
        code: "ALREADY_BOARDED",
        message: `This boarding pass was already validated at ${pass.boardedAt.toISOString()}. The passenger must not board twice.`,
      },
      boardingPass: boardingPassJson(pass, ticket, booking!),
    });
  }

  const updated = await prisma.boardingPass.update({ where: { id: pass.id }, data: { boardedAt: new Date() } });
  await recordAudit({ actor, actorRole, action: "boarding.validate", entity: "BoardingPass", entityId: pass.id, metadata: { ticketNumber: ticket.ticketNumber, reference: booking!.reference, flightId: booking!.flightId } });
  const fresh = await prisma.booking.findUnique({ where: { id: ticket.bookingId }, include: bookingInclude });
  return res.json({ validated: true, boardingPass: boardingPassJson(updated, ticket, fresh!) });
});


// Staff e-ticket verification (spec §8): scan the ticket QR (or type
// ticketNumber + reference). Signature AND database row must agree —
// cancelled (VOID) and reissued (old version/verificationId) tickets
// fail. This verifies the ticket; boarding itself stays with
// /api/admin/boarding/validate.
app.post("/api/admin/tickets/verify", requireAdminOrPermission("boarding:validate"), async (req: Request, res: Response) => {
  const { payload, ticketNumber, reference } = req.body ?? {};
  const { actor, actorRole } = auditActor(req);
  const reject = async (status: number, code: string, message: string, entityId?: string) => {
    await recordAudit({ actor, actorRole, action: "tickets.verify.rejected", entity: "Ticket", entityId, metadata: { reason: code } });
    return error(res, status, code, message);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ticket: any = null;
  if (typeof payload === "string" && payload.length > 0) {
    const decoded = verifyTicketQr(payload);
    if (!decoded) return reject(400, "INVALID_QR", "This ticket QR could not be verified. It may be forged, damaged or expired.");
    ticket = await prisma.ticket.findUnique({ where: { ticketNumber: decoded.ticketNumber } });
    if (!ticket) return reject(404, "TICKET_NOT_FOUND", "No ticket matches this QR code.");
    if (ticket.verificationId !== decoded.verificationId || (ticket.version ?? 1) !== decoded.version) {
      return reject(409, "TICKET_REISSUED", "This copy of the ticket was superseded by a reissue and is no longer valid. Ask the passenger for the current ticket.", ticket.id);
    }
    const booking0 = await prisma.booking.findUnique({ where: { id: ticket.bookingId } });
    if (!booking0 || booking0.reference !== decoded.reference) {
      return reject(400, "REFERENCE_MISMATCH", "This QR code does not match the booking it claims to belong to.", ticket.id);
    }
  } else if (typeof ticketNumber === "string" && typeof reference === "string") {
    ticket = await prisma.ticket.findUnique({ where: { ticketNumber } });
    if (!ticket) return reject(404, "TICKET_NOT_FOUND", "No ticket exists with that number.");
    const booking0 = await prisma.booking.findUnique({ where: { id: ticket.bookingId } });
    if (!booking0 || booking0.reference !== reference) {
      return reject(400, "REFERENCE_MISMATCH", "That ticket number and booking reference do not belong together.", ticket.id);
    }
  } else {
    return error(res, 400, "VALIDATION_ERROR", "Provide either payload (the scanned ticket QR) or ticketNumber + reference.");
  }
  const booking = await prisma.booking.findUnique({ where: { id: ticket.bookingId }, include: bookingInclude });
  if (ticket.status === "VOID" || booking!.status === "CANCELLED") {
    return reject(409, "TICKET_VOID", "This ticket was voided when its booking was cancelled. It is not valid for travel.", ticket.id);
  }
  const json = ticketJson(ticket, booking!, money);
  await recordAudit({ actor, actorRole, action: "tickets.verify", entity: "Ticket", entityId: ticket.id, metadata: { ticketNumber: ticket.ticketNumber, validForTravel: json.validForTravel } });
  return res.json({ verified: true, validForTravel: json.validForTravel, ticket: json });
});

// Staff monitoring list for one flight (Module F: checked-in/boarded
// monitoring): every boarding pass issued for the flight, with its
// boarded state, plus the counts. A permission-gated read of
// passenger data, so it is audit-logged like the passenger list.
app.get("/api/admin/flights/:id/boarding", requireAdminOrPermission("boarding:validate"), async (req: Request, res: Response) => {
  const flight = await prisma.flight.findUnique({ where: { id: req.params.id } });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  const bookings = await prisma.booking.findMany({
    where: { flightId: flight.id, status: { not: "CANCELLED" } },
    include: bookingInclude,
    orderBy: { createdAt: "asc" },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const passes: any[] = [];
  for (const b of bookings) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const p of b.passengers ?? []) {
      if (p.boardingPass) passes.push(boardingPassJson(p.boardingPass, p.ticket, b));
    }
  }
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "boarding.list", entity: "Flight", entityId: flight.id, metadata: { flightNumber: flight.flightNumber, returned: passes.length } });
  return res.json({
    flight: { id: flight.id, flightNumber: flight.flightNumber, origin: flight.origin, destination: flight.destination, departureAt: flight.departureAt.toISOString(), status: flight.status },
    counts: { checkedIn: passes.length, boarded: passes.filter((p) => p.boardedAt).length },
    boardingPasses: passes,
  });
});

// Admin ticket search (Module E/F back office): by ticket number,
// booking reference, passenger name or booker email. Gated by
// tickets:read and audit-logged, like the other passenger-data reads.
app.get("/api/admin/tickets", requireAdminOrPermission("tickets:read"), async (req: Request, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const tickets = await prisma.ticket.findMany({ orderBy: { issuedAt: "desc" }, take: 500 });
  const bookingIds = [...new Set(tickets.map((t) => t.bookingId))];
  const bookings = await prisma.booking.findMany({ where: { id: { in: bookingIds } }, include: bookingInclude });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byId = new Map(bookings.map((b: any) => [b.id, b]));
  const matched = tickets.filter((t) => {
    if (!q) return true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b: any = byId.get(t.bookingId);
    if (!b) return false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = (b.passengers ?? []).find((x: any) => x.id === t.bookingPassengerId);
    const haystack = [
      t.ticketNumber,
      b.reference,
      b.user.email,
      p ? `${p.firstName} ${p.lastName}` : "",
    ].join(" ").toLowerCase();
    return haystack.includes(q);
  }).slice(0, limit);
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "tickets.list", entity: "Ticket", metadata: { query: q || null, returned: matched.length } });
  return res.json({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tickets: matched.map((t: any) => ticketJson(t, byId.get(t.bookingId), money)),
  });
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
  const [flights, bookings, passengers, revenueAgg, seatsAgg, byStatus, routeGroups, aircraftCounts] =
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
      prisma.aircraft.groupBy({ by: ["status"], _count: { _all: true } }),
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
      // Fleet (Module A/G): real counts from the aircraft registry.
      aircraft: aircraftCounts.reduce((s, g) => s + g._count._all, 0),
      aircraftAvailable: aircraftCounts.find((g) => g.status === "AVAILABLE")?._count._all ?? 0,
      aircraftUnderMaintenance: aircraftCounts.find((g) => g.status === "UNDER_MAINTENANCE")?._count._all ?? 0,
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
    include: { _count: { select: { bookings: true } }, aircraft: true },
  });
  // Phase 4: the admin list carries the same fare-class data as search.
  const classMap = await fareClassesForFlights(flights, money);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const f of flights) (f as any).__fareClasses = classMap.get(f.id) ?? null;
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

// ---------------------------------------------------------------------------
// Airline operations (Phase 3): airports & routes as data (Module H),
// aircraft fleet + maintenance (Module G), flight CRUD + status
// transitions (Module B), and crew assignments (Module I).
//
// All routes sit behind requireAdminOrPermission with the module's own
// permission (airports:write / routes:write / fleet:* / maintenance:* /
// flights:write / flights:status / crew:assign); the shared admin key
// is accepted as on every /api/admin/* route. Mutations are
// audit-logged. Flight statuses are schedule records entered by staff —
// NOT live aircraft tracking (spec Module B).
// ---------------------------------------------------------------------------

async function auditOps(req: Request, action: string, entity: string, entityId: string | null, metadata?: Record<string, unknown>) {
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action, entity, entityId, metadata: metadata ?? null });
}

// --- Airports (Module H) ---------------------------------------------------

app.get("/api/admin/airports", requireAdminOrPermission("airports:write"), async (_req: Request, res: Response) => {
  const airports = await prisma.airport.findMany({ orderBy: { code: "asc" } });
  return res.json({ airports: airports.map(airportJson) });
});

app.post("/api/admin/airports", requireAdminOrPermission("airports:write"), async (req: Request, res: Response) => {
  const code = normalizeAirportCode(req.body?.code);
  const { city, name, country } = req.body ?? {};
  if (!code || !isNonEmptyString(city) || !isNonEmptyString(name) || !isNonEmptyString(country)) {
    return error(res, 400, "VALIDATION_ERROR", "code (a valid 3-letter IATA code), city, name and country are required.");
  }
  const existing = await prisma.airport.findUnique({ where: { code } });
  if (existing) return error(res, 409, "AIRPORT_CODE_TAKEN", `An airport with code ${code} already exists.`);
  const airport = await prisma.airport.create({ data: { code, city, name, country } });
  await auditOps(req, "airports.create", "Airport", airport.id, { code });
  return res.status(201).json({ airport: airportJson(airport) });
});

app.patch("/api/admin/airports/:id", requireAdminOrPermission("airports:write"), async (req: Request, res: Response) => {
  const existing = await prisma.airport.findUnique({ where: { id: req.params.id } });
  if (!existing) return error(res, 404, "AIRPORT_NOT_FOUND", "No airport exists with that id.");
  const { city, name, country } = req.body ?? {};
  // The code itself is immutable: it is the natural key flights and
  // routes reference, so renaming it would silently re-point history.
  if (req.body?.code !== undefined && normalizeAirportCode(req.body.code) !== existing.code) {
    return error(res, 400, "VALIDATION_ERROR", "Airport codes cannot be changed; create a new airport instead.");
  }
  if (
    (city !== undefined && !isNonEmptyString(city)) ||
    (name !== undefined && !isNonEmptyString(name)) ||
    (country !== undefined && !isNonEmptyString(country))
  ) {
    return error(res, 400, "VALIDATION_ERROR", "city, name and country must be non-empty strings when provided.");
  }
  const data: Record<string, string> = {};
  if (city !== undefined) data.city = city;
  if (name !== undefined) data.name = name;
  if (country !== undefined) data.country = country;
  if (Object.keys(data).length === 0) return error(res, 400, "VALIDATION_ERROR", "No updatable fields were provided.");
  const airport = await prisma.airport.update({ where: { id: existing.id }, data });
  await auditOps(req, "airports.update", "Airport", airport.id, { code: airport.code, fields: Object.keys(data) });
  return res.json({ airport: airportJson(airport) });
});

app.delete("/api/admin/airports/:id", requireAdminOrPermission("airports:write"), async (req: Request, res: Response) => {
  const existing = await prisma.airport.findUnique({ where: { id: req.params.id } });
  if (!existing) return error(res, 404, "AIRPORT_NOT_FOUND", "No airport exists with that id.");
  const [routeCount, flightCount] = await Promise.all([
    prisma.route.count({ where: { OR: [{ originCode: existing.code }, { destinationCode: existing.code }] } }),
    prisma.flight.count({ where: { OR: [{ origin: existing.code }, { destination: existing.code }] } }),
  ]);
  if (routeCount > 0 || flightCount > 0) {
    return error(res, 409, "AIRPORT_IN_USE", "This airport is referenced by routes or flights and cannot be deleted.");
  }
  await prisma.airport.delete({ where: { id: existing.id } });
  await auditOps(req, "airports.delete", "Airport", existing.id, { code: existing.code });
  return res.json({ deleted: true, code: existing.code });
});

// --- Routes (Module H) -----------------------------------------------------

async function validateRoutePair(originCode: string | null, destinationCode: string | null, res: Response) {
  if (!originCode || !destinationCode) {
    error(res, 400, "VALIDATION_ERROR", "origin and destination must be valid 3-letter IATA codes.");
    return null;
  }
  if (originCode === destinationCode) {
    error(res, 400, "INVALID_ROUTE", "A route's origin and destination must be different airports.");
    return null;
  }
  const [origin, destination] = await Promise.all([
    prisma.airport.findUnique({ where: { code: originCode } }),
    prisma.airport.findUnique({ where: { code: destinationCode } }),
  ]);
  if (!origin || !destination) {
    error(res, 400, "VALIDATION_ERROR", "Both origin and destination must be airports that exist in the directory.");
    return null;
  }
  return { origin, destination };
}

app.get("/api/admin/routes", requireAdminOrPermission("routes:write"), async (_req: Request, res: Response) => {
  const routes = await prisma.route.findMany({ orderBy: [{ originCode: "asc" }, { destinationCode: "asc" }] });
  return res.json({ routes: routes.map(routeJson) });
});

app.post("/api/admin/routes", requireAdminOrPermission("routes:write"), async (req: Request, res: Response) => {
  const originCode = normalizeAirportCode(req.body?.origin);
  const destinationCode = normalizeAirportCode(req.body?.destination);
  const pair = await validateRoutePair(originCode, destinationCode, res);
  if (!pair) return;
  const { distanceKm, estimatedDurationMinutes, departureTerminal, arrivalTerminal } = req.body ?? {};
  if (
    !Number.isInteger(estimatedDurationMinutes) || estimatedDurationMinutes <= 0 ||
    (distanceKm !== undefined && distanceKm !== null && (typeof distanceKm !== "number" || distanceKm <= 0)) ||
    (departureTerminal !== undefined && departureTerminal !== null && typeof departureTerminal !== "string") ||
    (arrivalTerminal !== undefined && arrivalTerminal !== null && typeof arrivalTerminal !== "string")
  ) {
    return error(res, 400, "VALIDATION_ERROR", "estimatedDurationMinutes must be a positive integer and distanceKm, when given, a positive number.");
  }
  const existing = await prisma.route.findUnique({
    where: { originCode_destinationCode: { originCode: originCode!, destinationCode: destinationCode! } },
  });
  if (existing) return error(res, 409, "ROUTE_EXISTS", `A route ${originCode} → ${destinationCode} already exists.`);
  const route = await prisma.route.create({
    data: {
      originCode: originCode!,
      destinationCode: destinationCode!,
      distanceKm: distanceKm ?? null,
      estimatedDurationMinutes,
      departureTerminal: departureTerminal ?? null,
      arrivalTerminal: arrivalTerminal ?? null,
      isInternational: pair.origin.country !== pair.destination.country,
    },
  });
  await auditOps(req, "routes.create", "Route", route.id, { origin: originCode, destination: destinationCode });
  return res.status(201).json({ route: routeJson(route) });
});

app.patch("/api/admin/routes/:id", requireAdminOrPermission("routes:write"), async (req: Request, res: Response) => {
  const existing = await prisma.route.findUnique({ where: { id: req.params.id } });
  if (!existing) return error(res, 404, "ROUTE_NOT_FOUND", "No route exists with that id.");
  const body = req.body ?? {};
  let originCode = existing.originCode;
  let destinationCode = existing.destinationCode;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pairCountries: { origin: any; destination: any } | null = null;
  if (body.origin !== undefined || body.destination !== undefined) {
    const pair = await validateRoutePair(
      body.origin !== undefined ? normalizeAirportCode(body.origin) : existing.originCode,
      body.destination !== undefined ? normalizeAirportCode(body.destination) : existing.destinationCode,
      res,
    );
    if (!pair) return;
    originCode = pair.origin.code;
    destinationCode = pair.destination.code;
    const clash = await prisma.route.findUnique({
      where: { originCode_destinationCode: { originCode, destinationCode } },
    });
    if (clash && clash.id !== existing.id) {
      return error(res, 409, "ROUTE_EXISTS", `A route ${originCode} → ${destinationCode} already exists.`);
    }
    pairCountries = { origin: pair.origin, destination: pair.destination };
  }
  const { distanceKm, estimatedDurationMinutes, departureTerminal, arrivalTerminal } = body;
  if (
    (estimatedDurationMinutes !== undefined && (!Number.isInteger(estimatedDurationMinutes) || estimatedDurationMinutes <= 0)) ||
    (distanceKm !== undefined && distanceKm !== null && (typeof distanceKm !== "number" || distanceKm <= 0)) ||
    (departureTerminal !== undefined && departureTerminal !== null && typeof departureTerminal !== "string") ||
    (arrivalTerminal !== undefined && arrivalTerminal !== null && typeof arrivalTerminal !== "string")
  ) {
    return error(res, 400, "VALIDATION_ERROR", "estimatedDurationMinutes must be a positive integer and distanceKm, when given, a positive number.");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: Record<string, any> = {};
  if (body.origin !== undefined || body.destination !== undefined) {
    data.originCode = originCode;
    data.destinationCode = destinationCode;
    data.isInternational = pairCountries!.origin.country !== pairCountries!.destination.country;
  }
  if (distanceKm !== undefined) data.distanceKm = distanceKm;
  if (estimatedDurationMinutes !== undefined) data.estimatedDurationMinutes = estimatedDurationMinutes;
  if (departureTerminal !== undefined) data.departureTerminal = departureTerminal;
  if (arrivalTerminal !== undefined) data.arrivalTerminal = arrivalTerminal;
  if (Object.keys(data).length === 0) return error(res, 400, "VALIDATION_ERROR", "No updatable fields were provided.");
  const route = await prisma.route.update({ where: { id: existing.id }, data });
  await auditOps(req, "routes.update", "Route", route.id, { fields: Object.keys(data) });
  return res.json({ route: routeJson(route) });
});

app.delete("/api/admin/routes/:id", requireAdminOrPermission("routes:write"), async (req: Request, res: Response) => {
  const existing = await prisma.route.findUnique({ where: { id: req.params.id } });
  if (!existing) return error(res, 404, "ROUTE_NOT_FOUND", "No route exists with that id.");
  // Flights keep their own origin/destination codes, so deleting a
  // catalogue entry only unlinks them (routeId is set null by the
  // update below) — it never deletes flight history.
  const routeDeleted = await prisma.$transaction(async (tx) => {
    await tx.flight.updateMany({ where: { routeId: existing.id }, data: { routeId: null } });
    await tx.route.delete({ where: { id: existing.id } });
    return true;
  }, TX_OPTIONS).catch((e: Error) => {
    // Containment (2026-12-05): a failed transaction is an error
    // response, never a process-killing unhandled rejection.
    console.error("route delete transaction failed:", e);
    return null;
  });
  if (!routeDeleted) {
    return error(res, 500, "TRANSACTION_FAILED", "The route could not be deleted because its database transaction failed. Please try again.");
  }
  await auditOps(req, "routes.delete", "Route", existing.id, { origin: existing.originCode, destination: existing.destinationCode });
  return res.json({ deleted: true, id: existing.id });
});

// --- Aircraft & maintenance (Module G) -------------------------------------

const aircraftInclude = { maintenance: { orderBy: { dueAt: "asc" as const } } };

app.get("/api/admin/aircraft", requireAdminOrPermission("fleet:read"), async (_req: Request, res: Response) => {
  const aircraft = await prisma.aircraft.findMany({ orderBy: { registration: "asc" }, include: aircraftInclude });
  return res.json({ aircraft: aircraft.map(aircraftJson) });
});

app.get("/api/admin/aircraft/:id", requireAdminOrPermission("fleet:read"), async (req: Request, res: Response) => {
  const aircraft = await prisma.aircraft.findUnique({ where: { id: req.params.id }, include: aircraftInclude });
  if (!aircraft) return error(res, 404, "AIRCRAFT_NOT_FOUND", "No aircraft exists with that id.");
  return res.json({ aircraft: aircraftJson(aircraft), maintenance: (aircraft.maintenance ?? []).map(maintenanceJson) });
});

app.post("/api/admin/aircraft", requireAdminOrPermission("fleet:write"), async (req: Request, res: Response) => {
  const { registration, model, manufacturer, category, totalSeats, cabinConfig, status } = req.body ?? {};
  if (
    !isNonEmptyString(registration) || !isNonEmptyString(model) || !isNonEmptyString(manufacturer) ||
    !isNonEmptyString(category) || !Number.isInteger(totalSeats) || totalSeats <= 0 ||
    (cabinConfig !== undefined && cabinConfig !== null && typeof cabinConfig !== "string") ||
    (status !== undefined && !isAircraftStatus(status))
  ) {
    return error(res, 400, "VALIDATION_ERROR", "registration, model, manufacturer, category and a positive integer totalSeats are required; status must be a valid aircraft status when given.");
  }
  const reg = registration.trim().toUpperCase();
  const existing = await prisma.aircraft.findUnique({ where: { registration: reg } });
  if (existing) return error(res, 409, "REGISTRATION_TAKEN", `An aircraft with registration ${reg} already exists.`);
  const aircraft = await prisma.aircraft.create({
    data: { registration: reg, model, manufacturer, category, totalSeats, cabinConfig: cabinConfig ?? null, status: status ?? "AVAILABLE" },
    include: aircraftInclude,
  });
  await auditOps(req, "fleet.create", "Aircraft", aircraft.id, { registration: reg });
  return res.status(201).json({ aircraft: aircraftJson(aircraft) });
});

app.patch("/api/admin/aircraft/:id", requireAdminOrPermission("fleet:write"), async (req: Request, res: Response) => {
  const existing = await prisma.aircraft.findUnique({ where: { id: req.params.id } });
  if (!existing) return error(res, 404, "AIRCRAFT_NOT_FOUND", "No aircraft exists with that id.");
  const { model, manufacturer, category, totalSeats, cabinConfig, status } = req.body ?? {};
  if (req.body?.registration !== undefined && String(req.body.registration).trim().toUpperCase() !== existing.registration) {
    return error(res, 400, "VALIDATION_ERROR", "Aircraft registration cannot be changed; register a new aircraft instead.");
  }
  if (
    (model !== undefined && !isNonEmptyString(model)) ||
    (manufacturer !== undefined && !isNonEmptyString(manufacturer)) ||
    (category !== undefined && !isNonEmptyString(category)) ||
    (totalSeats !== undefined && (!Number.isInteger(totalSeats) || totalSeats <= 0)) ||
    (cabinConfig !== undefined && cabinConfig !== null && typeof cabinConfig !== "string") ||
    (status !== undefined && !isAircraftStatus(status))
  ) {
    return error(res, 400, "VALIDATION_ERROR", "Provided fields must be valid: model/manufacturer/category non-empty, totalSeats a positive integer, status a valid aircraft status.");
  }
  // Capacity guard: an aircraft cannot shrink below the largest flight
  // already assigned to it.
  if (totalSeats !== undefined && totalSeats !== existing.totalSeats) {
    const biggest = await prisma.flight.findFirst({
      where: { aircraftId: existing.id },
      orderBy: { totalSeats: "desc" },
      select: { totalSeats: true },
    });
    if (biggest && totalSeats < biggest.totalSeats) {
      return error(res, 409, "AIRCRAFT_CAPACITY_CONFLICT", `This aircraft is assigned to a flight with ${biggest.totalSeats} seats and cannot shrink below that.`);
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: Record<string, any> = {};
  if (model !== undefined) data.model = model;
  if (manufacturer !== undefined) data.manufacturer = manufacturer;
  if (category !== undefined) data.category = category;
  if (totalSeats !== undefined) data.totalSeats = totalSeats;
  if (cabinConfig !== undefined) data.cabinConfig = cabinConfig;
  if (status !== undefined) data.status = status;
  if (Object.keys(data).length === 0) return error(res, 400, "VALIDATION_ERROR", "No updatable fields were provided.");
  const aircraft = await prisma.aircraft.update({ where: { id: existing.id }, data, include: aircraftInclude });
  await auditOps(req, "fleet.update", "Aircraft", aircraft.id, { registration: aircraft.registration, fields: Object.keys(data) });
  return res.json({ aircraft: aircraftJson(aircraft) });
});

app.get("/api/admin/aircraft/:id/maintenance", requireAdminOrPermission("maintenance:read"), async (req: Request, res: Response) => {
  const aircraft = await prisma.aircraft.findUnique({ where: { id: req.params.id } });
  if (!aircraft) return error(res, 404, "AIRCRAFT_NOT_FOUND", "No aircraft exists with that id.");
  const records = await prisma.aircraftMaintenanceRecord.findMany({
    where: { aircraftId: aircraft.id },
    orderBy: { dueAt: "asc" },
  });
  return res.json({ aircraft: aircraftJson({ ...aircraft, maintenance: records }), maintenance: records.map(maintenanceJson) });
});

app.post("/api/admin/aircraft/:id/maintenance", requireAdminOrPermission("maintenance:write"), async (req: Request, res: Response) => {
  const aircraft = await prisma.aircraft.findUnique({ where: { id: req.params.id } });
  if (!aircraft) return error(res, 404, "AIRCRAFT_NOT_FOUND", "No aircraft exists with that id.");
  const { title, kind, dueAt, notes } = req.body ?? {};
  const due = typeof dueAt === "string" ? new Date(dueAt) : null;
  if (!isNonEmptyString(title) || !isMaintenanceKind(kind) || !due || Number.isNaN(due.getTime()) ||
      (notes !== undefined && notes !== null && typeof notes !== "string")) {
    return error(res, 400, "VALIDATION_ERROR", "title, a valid kind (SCHEDULED, INSPECTION or REPAIR) and a valid dueAt date are required.");
  }
  const record = await prisma.aircraftMaintenanceRecord.create({
    data: { aircraftId: aircraft.id, title, kind, dueAt: due, notes: notes ?? null },
  });
  await auditOps(req, "maintenance.create", "AircraftMaintenanceRecord", record.id, { aircraftId: aircraft.id, registration: aircraft.registration });
  return res.status(201).json({ maintenance: maintenanceJson(record) });
});

app.patch("/api/admin/maintenance/:id", requireAdminOrPermission("maintenance:write"), async (req: Request, res: Response) => {
  const existing = await prisma.aircraftMaintenanceRecord.findUnique({ where: { id: req.params.id } });
  if (!existing) return error(res, 404, "MAINTENANCE_NOT_FOUND", "No maintenance record exists with that id.");
  const { title, kind, dueAt, notes, completed } = req.body ?? {};
  const due = dueAt !== undefined ? (typeof dueAt === "string" ? new Date(dueAt) : null) : undefined;
  if (
    (title !== undefined && !isNonEmptyString(title)) ||
    (kind !== undefined && !isMaintenanceKind(kind)) ||
    (due !== undefined && (!due || Number.isNaN(due.getTime()))) ||
    (notes !== undefined && notes !== null && typeof notes !== "string") ||
    (completed !== undefined && typeof completed !== "boolean")
  ) {
    return error(res, 400, "VALIDATION_ERROR", "Provided fields must be valid: title non-empty, kind a valid maintenance kind, dueAt a valid date, completed a boolean.");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: Record<string, any> = {};
  if (title !== undefined) data.title = title;
  if (kind !== undefined) data.kind = kind;
  if (due !== undefined) data.dueAt = due;
  if (notes !== undefined) data.notes = notes;
  if (completed !== undefined) data.completedAt = completed ? (existing.completedAt ?? new Date()) : null;
  if (Object.keys(data).length === 0) return error(res, 400, "VALIDATION_ERROR", "No updatable fields were provided.");
  const record = await prisma.aircraftMaintenanceRecord.update({ where: { id: existing.id }, data });
  await auditOps(req, "maintenance.update", "AircraftMaintenanceRecord", record.id, { fields: Object.keys(data) });
  return res.json({ maintenance: maintenanceJson(record) });
});

// --- Flight CRUD + status transitions (Module B) ---------------------------

// Shared create/edit validation. Returns either an error (already sent)
// or the normalised values. `existing` is the flight being edited, or
// null on create; fields left undefined on edit keep their values.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function validateFlightInput(req: Request, res: Response, existing: any) {
  const body = req.body ?? {};
  const merged = {
    flightNumber: body.flightNumber !== undefined ? body.flightNumber : existing?.flightNumber,
    airline: body.airline !== undefined ? body.airline : existing?.airline,
    origin: body.origin !== undefined ? normalizeAirportCode(body.origin) : existing?.origin,
    destination: body.destination !== undefined ? normalizeAirportCode(body.destination) : existing?.destination,
    departureAt: body.departureAt !== undefined ? body.departureAt : existing?.departureAt?.toISOString(),
    arrivalAt: body.arrivalAt !== undefined ? body.arrivalAt : existing?.arrivalAt?.toISOString(),
    // Stored prices are Decimal on PostgreSQL; normalise to a JS
    // number so the typeof validation below sees one shape.
    price: body.price !== undefined ? body.price : existing ? Number(existing.price) : undefined,
    currency: body.currency !== undefined ? body.currency : existing?.currency ?? "NGN",
    totalSeats: body.totalSeats !== undefined ? body.totalSeats : existing?.totalSeats,
    aircraftId: body.aircraftId !== undefined ? body.aircraftId : existing?.aircraftId ?? null,
  };
  if (
    typeof merged.flightNumber !== "string" || !FLIGHT_NUMBER_RE.test(merged.flightNumber) ||
    !isNonEmptyString(merged.airline) ||
    !merged.origin || !merged.destination ||
    typeof merged.price !== "number" || !(merged.price > 0) ||
    !Number.isInteger(merged.totalSeats) || merged.totalSeats <= 0 ||
    (merged.aircraftId !== null && typeof merged.aircraftId !== "string")
  ) {
    error(res, 400, "VALIDATION_ERROR", "flightNumber (e.g. SA100), airline, valid origin/destination IATA codes, a positive price and a positive integer totalSeats are required.");
    return null;
  }
  if (merged.origin === merged.destination) {
    error(res, 400, "INVALID_ROUTE", "A flight's origin and destination must be different airports.");
    return null;
  }
  const departureAt = new Date(merged.departureAt);
  const arrivalAt = new Date(merged.arrivalAt);
  if (Number.isNaN(departureAt.getTime()) || Number.isNaN(arrivalAt.getTime()) || arrivalAt.getTime() <= departureAt.getTime()) {
    error(res, 400, "VALIDATION_ERROR", "departureAt and arrivalAt must be valid dates with arrival after departure.");
    return null;
  }
  const [originAirport, destinationAirport] = await Promise.all([
    prisma.airport.findUnique({ where: { code: merged.origin } }),
    prisma.airport.findUnique({ where: { code: merged.destination } }),
  ]);
  if (!originAirport || !destinationAirport) {
    error(res, 400, "VALIDATION_ERROR", "Both origin and destination must be airports that exist in the directory.");
    return null;
  }
  // Duplicate rule: one flight number per calendar day (UTC, matching
  // the search day semantics used elsewhere in this API).
  const dayStart = new Date(departureAt);
  dayStart.setUTCHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);
  const duplicate = await prisma.flight.findFirst({
    where: {
      flightNumber: merged.flightNumber,
      departureAt: { gte: dayStart, lt: dayEnd },
      ...(existing ? { id: { not: existing.id } } : {}),
    },
  });
  if (duplicate) {
    error(res, 409, "DUPLICATE_FLIGHT", `Flight ${merged.flightNumber} already exists on that date.`);
    return null;
  }
  // Aircraft assignment: the aircraft must exist, be assignable, have
  // enough seats, and not already fly an overlapping flight.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let aircraft: any = null;
  if (merged.aircraftId) {
    aircraft = await prisma.aircraft.findUnique({ where: { id: merged.aircraftId } });
    if (!aircraft) {
      error(res, 404, "AIRCRAFT_NOT_FOUND", "No aircraft exists with that id.");
      return null;
    }
    if (AIRCRAFT_UNASSIGNABLE.includes(aircraft.status)) {
      error(res, 409, "AIRCRAFT_UNAVAILABLE", `Aircraft ${aircraft.registration} is ${aircraft.status.toLowerCase().replace(/_/g, " ")} and cannot be assigned to a flight.`);
      return null;
    }
    if (merged.totalSeats > aircraft.totalSeats) {
      error(res, 409, "AIRCRAFT_CAPACITY_CONFLICT", `Flight seats (${merged.totalSeats}) exceed aircraft ${aircraft.registration}'s capacity (${aircraft.totalSeats}).`);
      return null;
    }
    const overlap = await prisma.flight.findFirst({
      where: {
        aircraftId: aircraft.id,
        status: { not: "CANCELLED" },
        departureAt: { lt: arrivalAt },
        arrivalAt: { gt: departureAt },
        ...(existing ? { id: { not: existing.id } } : {}),
      },
    });
    if (overlap) {
      error(res, 409, "AIRCRAFT_CONFLICT", `Aircraft ${aircraft.registration} is already assigned to flight ${overlap.flightNumber} in that time window.`);
      return null;
    }
  }
  const route = await prisma.route.findUnique({
    where: { originCode_destinationCode: { originCode: merged.origin, destinationCode: merged.destination } },
  });
  return { ...merged, origin: merged.origin as string, destination: merged.destination as string, departureAt, arrivalAt, aircraft, route };
}

app.post("/api/admin/flights", requireAdminOrPermission("flights:write"), async (req: Request, res: Response) => {
  const v = await validateFlightInput(req, res, null);
  if (!v) return;
  if (req.body?.status !== undefined && !isFlightStatus(req.body.status)) {
    return error(res, 400, "VALIDATION_ERROR", `status must be one of: ${FLIGHT_STATUSES.join(", ")}.`);
  }
  const flight = await prisma.flight.create({
    data: {
      flightNumber: v.flightNumber as string,
      airline: v.airline as string,
      origin: v.origin,
      destination: v.destination,
      departureAt: v.departureAt,
      arrivalAt: v.arrivalAt,
      price: v.price as number,
      currency: (v.currency as string) || "NGN",
      totalSeats: v.totalSeats as number,
      availableSeats: v.totalSeats as number,
      status: req.body?.status ?? "SCHEDULED",
      aircraftId: v.aircraft?.id ?? null,
      routeId: v.route?.id ?? null,
    },
    include: flightInclude,
  });
  await auditOps(req, "flights.create", "Flight", flight.id, { flightNumber: flight.flightNumber, origin: flight.origin, destination: flight.destination });
  return res.status(201).json(flightJson(flight));
});

app.patch("/api/admin/flights/:id", requireAdminOrPermission("flights:write"), async (req: Request, res: Response) => {
  const existing = await prisma.flight.findUnique({ where: { id: req.params.id } });
  if (!existing) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  if (req.body?.status !== undefined) {
    return error(res, 400, "VALIDATION_ERROR", "Use POST /api/admin/flights/:id/status to change a flight's status — transitions are validated there.");
  }
  const v = await validateFlightInput(req, res, existing);
  if (!v) return;
  // Seat inventory: sold seats stay sold. Shrinking capacity below the
  // number already sold is rejected; availableSeats is recomputed.
  const sold = existing.totalSeats - existing.availableSeats;
  if ((v.totalSeats as number) < sold) {
    return error(res, 409, "SEATS_SOLD_CONFLICT", `This flight already has ${sold} seats sold and cannot shrink below that.`);
  }
  const flight = await prisma.flight.update({
    where: { id: existing.id },
    data: {
      flightNumber: v.flightNumber as string,
      airline: v.airline as string,
      origin: v.origin,
      destination: v.destination,
      departureAt: v.departureAt,
      arrivalAt: v.arrivalAt,
      price: v.price as number,
      currency: (v.currency as string) || existing.currency,
      totalSeats: v.totalSeats as number,
      availableSeats: (v.totalSeats as number) - sold,
      aircraftId: v.aircraft?.id ?? null,
      routeId: v.route?.id ?? null,
    },
    include: flightInclude,
  });
  await auditOps(req, "flights.update", "Flight", flight.id, { flightNumber: flight.flightNumber });
  return res.json(flightJson(flight));
});

app.post("/api/admin/flights/:id/status", requireAdminOrPermission("flights:status"), async (req: Request, res: Response) => {
  const existing = await prisma.flight.findUnique({ where: { id: req.params.id } });
  if (!existing) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  const to = req.body?.status;
  if (!isFlightStatus(to)) {
    return error(res, 400, "VALIDATION_ERROR", `status must be one of: ${FLIGHT_STATUSES.join(", ")}.`);
  }
  if (to === existing.status) {
    const flight = await prisma.flight.findUnique({ where: { id: existing.id }, include: flightInclude });
    return res.json(flightJson(flight!)); // idempotent no-op
  }
  if (!canTransitionFlight(existing.status, to)) {
    return error(res, 409, "INVALID_STATUS_TRANSITION", `A ${existing.status} flight cannot move to ${to}.`);
  }
  const flight = await prisma.flight.update({
    where: { id: existing.id },
    data: { status: to },
    include: flightInclude,
  });
  await auditOps(req, "flights.status", "Flight", flight.id, { flightNumber: flight.flightNumber, from: existing.status, to });
  // Phase 7 (Module L): schedule-change / delay / cancellation events
  // — every booker with a live (non-cancelled) booking on this flight
  // is notified of the transition. (The idempotent no-op above returns
  // before this point, so a re-sent status never double-notifies.)
  const affected = await prisma.booking.findMany({
    where: { flightId: flight.id, status: { not: "CANCELLED" } },
    include: bookingInclude,
  });
  for (const b of affected) {
    await notifyBooking(b, "FLIGHT_STATUS_CHANGED", { fromStatus: existing.status, toStatus: to }, { whatsapp: true });
  }
  return res.json(flightJson(flight));
});

// --- Crew assignments (Module I) -------------------------------------------

const crewInclude = { employee: { include: { user: true } } };

app.get("/api/admin/flights/:id/crew", requireAdminOrPermission("crew:assign"), async (req: Request, res: Response) => {
  const flight = await prisma.flight.findUnique({ where: { id: req.params.id } });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  const assignments = await prisma.crewAssignment.findMany({
    where: { flightId: flight.id },
    orderBy: { createdAt: "asc" },
    include: crewInclude,
  });
  return res.json({ crew: assignments.map(crewAssignmentJson) });
});

app.post("/api/admin/flights/:id/crew", requireAdminOrPermission("crew:assign"), async (req: Request, res: Response) => {
  const flight = await prisma.flight.findUnique({ where: { id: req.params.id } });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  const { employeeId, roleOnFlight } = req.body ?? {};
  if (typeof employeeId !== "string" || !isCrewRole(roleOnFlight)) {
    return error(res, 400, "VALIDATION_ERROR", "employeeId and a valid roleOnFlight (CAPTAIN, FIRST_OFFICER, LEAD_CABIN_CREW or CABIN_CREW) are required.");
  }
  const employee = await prisma.employee.findUnique({ where: { id: employeeId }, include: { user: true } });
  if (!employee) return error(res, 404, "EMPLOYEE_NOT_FOUND", "No employee exists with that id.");
  if (employee.status !== "ACTIVE") {
    return error(res, 409, "EMPLOYEE_NOT_ACTIVE", `Employee ${employee.employeeId} is ${employee.status} and cannot be assigned to a flight.`);
  }
  // Qualification check (spec Module I): category AND account role must
  // match the role on the flight.
  const qual = CREW_QUALIFICATIONS[roleOnFlight];
  if (employee.category !== qual.category || employee.user.role !== qual.userRole) {
    return error(res, 409, "NOT_QUALIFIED", `Employee ${employee.employeeId} (${employee.category} / ${employee.user.role}) is not qualified as ${roleOnFlight}.`);
  }
  const duplicate = await prisma.crewAssignment.findUnique({
    where: { flightId_employeeId: { flightId: flight.id, employeeId: employee.id } },
  });
  if (duplicate) return error(res, 409, "ALREADY_ASSIGNED", "This employee is already assigned to this flight.");
  // One captain per flight.
  if (roleOnFlight === "CAPTAIN") {
    const captain = await prisma.crewAssignment.findFirst({ where: { flightId: flight.id, roleOnFlight: "CAPTAIN" } });
    if (captain) return error(res, 409, "ROLE_FILLED", "This flight already has a captain assigned.");
  }
  // Duty-time guardrails (operational support, not regulatory
  // compliance — spec §13): no overlapping assignments, and total block
  // time inside the 24h window around this flight stays within the
  // internal policy limit.
  const others = await prisma.crewAssignment.findMany({
    where: { employeeId: employee.id, flightId: { not: flight.id } },
    include: { flight: true },
  });
  const overlaps = others.filter(
    (a) => a.flight.status !== "CANCELLED" && a.flight.departureAt.getTime() < flight.arrivalAt.getTime() && a.flight.arrivalAt.getTime() > flight.departureAt.getTime(),
  );
  if (overlaps.length > 0) {
    return error(res, 409, "CREW_CONFLICT", `Employee ${employee.employeeId} is already assigned to flight ${overlaps[0].flight.flightNumber} in that time window.`);
  }
  const windowStart = flight.departureAt.getTime() - 24 * 60 * 60000;
  const windowEnd = flight.arrivalAt.getTime() + 24 * 60 * 60000;
  const blockMinutes = (f: { departureAt: Date; arrivalAt: Date }) => (f.arrivalAt.getTime() - f.departureAt.getTime()) / 60000;
  const inWindow = others.filter(
    (a) => a.flight.status !== "CANCELLED" && a.flight.departureAt.getTime() < windowEnd && a.flight.arrivalAt.getTime() > windowStart,
  );
  const totalDuty = inWindow.reduce((s, a) => s + blockMinutes(a.flight), 0) + blockMinutes(flight);
  if (totalDuty > MAX_DUTY_MINUTES_PER_24H) {
    return error(res, 409, "DUTY_LIMIT_EXCEEDED", `This assignment would take employee ${employee.employeeId} over the internal ${MAX_DUTY_MINUTES_PER_24H / 60}h-per-24h duty guardrail (${Math.round(totalDuty / 60)}h). This is an internal operational policy limit, not a regulatory compliance determination.`);
  }
  const assignment = await prisma.crewAssignment.create({
    data: { flightId: flight.id, employeeId: employee.id, roleOnFlight },
    include: crewInclude,
  });
  await auditOps(req, "crew.assign", "CrewAssignment", assignment.id, { flightNumber: flight.flightNumber, employeeId: employee.employeeId, roleOnFlight });
  return res.status(201).json({ assignment: crewAssignmentJson(assignment) });
});

app.delete("/api/admin/flights/:id/crew/:assignmentId", requireAdminOrPermission("crew:assign"), async (req: Request, res: Response) => {
  const assignment = await prisma.crewAssignment.findUnique({ where: { id: req.params.assignmentId } });
  if (!assignment || assignment.flightId !== req.params.id) {
    return error(res, 404, "ASSIGNMENT_NOT_FOUND", "No crew assignment exists with that id on this flight.");
  }
  await prisma.crewAssignment.delete({ where: { id: assignment.id } });
  await auditOps(req, "crew.unassign", "CrewAssignment", assignment.id, { flightId: req.params.id });
  return res.json({ deleted: true, id: assignment.id });
});

app.get("/api/admin/bookings", requireAdminOrPermission("admin:dashboard"), async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const bookings = await prisma.booking.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    include: bookingInclude,
  });
  return res.json({ bookings: (await bookingsWithClasses(bookings)).map(bookingJson) });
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
    bookings: (await bookingsWithClasses(bookings)).map(bookingJson),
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
// Phase 7 — customer service: notification inbox, support tickets
// (Module K) and CRM views, plus the admin notification delivery log
// and check-in-opened dispatch (Module L). The engine itself lives in
// src/notifications.ts; support shapes in src/support.ts.
// ---------------------------------------------------------------------------

// The signed-in passenger's in-app inbox (Module L): the IN_APP rows
// the engine stored for their account, newest first, with the unread
// count. Email delivery state lives in the admin delivery log — the
// inbox is the channel the passenger actually reads in-product.
app.get("/api/auth/notifications", requireAuth, async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const where = { userId: req.authUser!.id, channel: "IN_APP" as const };
  const [rows, unreadCount] = await Promise.all([
    prisma.notification.findMany({ where, orderBy: { createdAt: "desc" }, take: limit }),
    prisma.notification.count({ where: { ...where, readAt: null } }),
  ]);
  return res.json({ notifications: rows.map(notificationJson), unreadCount });
});

app.patch("/api/auth/notifications/:id/read", requireAuth, async (req: Request, res: Response) => {
  const row = await prisma.notification.findUnique({ where: { id: req.params.id } });
  if (!row || row.userId !== req.authUser!.id || row.channel !== "IN_APP") {
    return error(res, 404, "NOTIFICATION_NOT_FOUND", "No notification with that id exists in your inbox.");
  }
  const updated = row.readAt
    ? row
    : await prisma.notification.update({ where: { id: row.id }, data: { readAt: new Date() } });
  return res.json({ notification: notificationJson(updated) });
});

const supportTicketInclude = {
  user: true,
  booking: { select: { reference: true } },
  messages: { orderBy: { createdAt: "asc" as const } },
  _count: { select: { messages: true } },
};

// Load a support ticket for the signed-in user: the owner, or any
// staff account holding support:manage, may proceed; everyone else
// gets the same 404 as a nonexistent ticket (no existence leak).
async function loadSupportTicket(req: Request, res: Response) {
  const ticket = await prisma.supportTicket.findUnique({
    where: { id: req.params.id },
    include: supportTicketInclude,
  });
  if (!ticket) {
    error(res, 404, "SUPPORT_TICKET_NOT_FOUND", "No support ticket exists with that id.");
    return null;
  }
  const isOwner = ticket.userId === req.authUser!.id;
  const isStaff = hasPermission(req.authUser!.role, "support:manage");
  if (!isOwner && !isStaff) {
    error(res, 404, "SUPPORT_TICKET_NOT_FOUND", "No support ticket exists with that id.");
    return null;
  }
  return ticket;
}

// Open a support ticket (Module K). Account required (the ticket is
// the passenger's service record); an optional bookingReference must
// name one of the passenger's OWN bookings.
app.post("/api/support/tickets", requireAuth, async (req: Request, res: Response) => {
  const { type, subject, message, bookingReference } = req.body ?? {};
  const ticketType = type ?? "ENQUIRY";
  if (!isSupportTicketType(ticketType)) {
    return error(res, 400, "VALIDATION_ERROR", `type must be one of: ${SUPPORT_TICKET_TYPES.join(", ")}.`);
  }
  if (!isNonEmptyString(subject) || subject.trim().length > 140) {
    return error(res, 400, "VALIDATION_ERROR", "subject is required (max 140 characters).");
  }
  if (!isNonEmptyString(message) || message.trim().length > 5000) {
    return error(res, 400, "VALIDATION_ERROR", "message is required (max 5000 characters).");
  }
  let bookingId: string | null = null;
  if (bookingReference !== undefined && bookingReference !== null) {
    const booking = await prisma.booking.findUnique({ where: { reference: String(bookingReference) } });
    if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
    if (booking.userId !== req.authUser!.id) {
      return error(res, 403, "BOOKING_NOT_OWNED", "That booking belongs to a different passenger account.");
    }
    bookingId = booking.id;
  }
  // Reference with collision retry, like booking references.
  let ticket = null;
  for (let attempt = 0; attempt < 10 && !ticket; attempt++) {
    const reference = generateSupportReference();
    const clash = await prisma.supportTicket.findUnique({ where: { reference } });
    if (clash) continue;
    ticket = await prisma.supportTicket.create({
      data: {
        reference,
        userId: req.authUser!.id,
        bookingId,
        type: ticketType,
        subject: subject.trim(),
        messages: {
          create: { authorId: req.authUser!.id, authorRole: req.authUser!.role, body: message.trim() },
        },
      },
      include: supportTicketInclude,
    });
  }
  if (!ticket) return error(res, 500, "REFERENCE_GENERATION_FAILED", "Could not allocate a support reference. Please try again.");
  // Module L: the passenger gets an in-app (+ email, when configured)
  // confirmation that the ticket was opened.
  await notify({
    event: "SUPPORT_TICKET_CREATED",
    userId: ticket.userId,
    email: ticket.user.email,
    supportTicketId: ticket.id,
    bookingId: ticket.bookingId,
    data: {
      passengerName: `${ticket.user.firstName} ${ticket.user.lastName}`,
      ticketReference: ticket.reference,
      ticketSubject: ticket.subject,
    },
  });
  return res.status(201).json({ ticket: supportTicketJson(ticket) });
});

// The signed-in passenger's own tickets, newest first.
app.get("/api/support/tickets", requireAuth, async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const tickets = await prisma.supportTicket.findMany({
    where: { userId: req.authUser!.id },
    orderBy: { updatedAt: "desc" },
    take: limit,
    include: { booking: { select: { reference: true } }, _count: { select: { messages: true } } },
  });
  return res.json({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tickets: tickets.map((t: any) => supportTicketJson({ ...t, user: req.authUser })),
  });
});

app.get("/api/support/tickets/:id", requireAuth, async (req: Request, res: Response) => {
  const ticket = await loadSupportTicket(req, res);
  if (!ticket) return;
  return res.json({ ticket: supportTicketJson(ticket) });
});

// Reply in a support conversation. Staff replies (support:manage)
// move an OPEN ticket to IN_PROGRESS and notify the passenger
// (Module L SUPPORT_TICKET_UPDATED); a passenger reply on a
// RESOLVED/CLOSED ticket reopens it so the conversation is never a
// dead end.
app.post("/api/support/tickets/:id/messages", requireAuth, async (req: Request, res: Response) => {
  const ticket = await loadSupportTicket(req, res);
  if (!ticket) return;
  const { body } = req.body ?? {};
  if (!isNonEmptyString(body) || body.trim().length > 5000) {
    return error(res, 400, "VALIDATION_ERROR", "body is required (max 5000 characters).");
  }
  const isStaff = ticket.userId !== req.authUser!.id;
  const created = await prisma.supportMessage.create({
    data: { ticketId: ticket.id, authorId: req.authUser!.id, authorRole: req.authUser!.role, body: body.trim() },
  });
  let status = ticket.status as string;
  if (isStaff && status === "OPEN") status = "IN_PROGRESS";
  if (!isStaff && (status === "RESOLVED" || status === "CLOSED")) status = "OPEN";
  if (status !== ticket.status) {
    await prisma.supportTicket.update({ where: { id: ticket.id }, data: { status: status as never } });
  } else {
    await prisma.supportTicket.update({ where: { id: ticket.id }, data: { updatedAt: new Date() } });
  }
  if (isStaff) {
    const { actor, actorRole } = auditActor(req);
    await recordAudit({ actor, actorRole, action: "support.reply", entity: "SupportTicket", entityId: ticket.id, metadata: { reference: ticket.reference } });
    await notify({
      event: "SUPPORT_TICKET_UPDATED",
      userId: ticket.userId,
      email: ticket.user.email,
      supportTicketId: ticket.id,
      bookingId: ticket.bookingId,
      data: {
        passengerName: `${ticket.user.firstName} ${ticket.user.lastName}`,
        ticketReference: ticket.reference,
        ticketSubject: ticket.subject,
      },
    });
  }
  const fresh = await prisma.supportTicket.findUnique({ where: { id: ticket.id }, include: supportTicketInclude });
  return res.status(201).json({ message: { id: created.id }, ticket: supportTicketJson(fresh!) });
});

// --- Support queue (staff, Module K CSR interface) --------------------------

app.get("/api/admin/support/tickets", requireAdminOrPermission("support:manage"), async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const status = typeof req.query.status === "string" ? req.query.status : null;
  const type = typeof req.query.type === "string" ? req.query.type : null;
  if (status && !isSupportTicketStatus(status)) {
    return error(res, 400, "VALIDATION_ERROR", `status must be one of: ${SUPPORT_TICKET_STATUSES.join(", ")}.`);
  }
  if (type && !isSupportTicketType(type)) {
    return error(res, 400, "VALIDATION_ERROR", `type must be one of: ${SUPPORT_TICKET_TYPES.join(", ")}.`);
  }
  const tickets = await prisma.supportTicket.findMany({
    where: {
      ...(status ? { status: status as never } : {}),
      ...(type ? { type: type as never } : {}),
    },
    orderBy: { updatedAt: "desc" },
    take: limit,
    include: supportTicketInclude,
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "support.list", entity: "SupportTicket", metadata: { count: tickets.length } });
  return res.json({ tickets: tickets.map(supportTicketJson) });
});

app.get("/api/admin/support/tickets/:id", requireAdminOrPermission("support:manage"), async (req: Request, res: Response) => {
  const ticket = await prisma.supportTicket.findUnique({ where: { id: req.params.id }, include: supportTicketInclude });
  if (!ticket) return error(res, 404, "SUPPORT_TICKET_NOT_FOUND", "No support ticket exists with that id.");
  return res.json({ ticket: supportTicketJson(ticket) });
});

// Change a ticket's workflow status. A real change notifies the
// passenger (SUPPORT_TICKET_UPDATED); a no-op PATCH returns the
// ticket unchanged and notifies nobody.
app.patch("/api/admin/support/tickets/:id", requireAdminOrPermission("support:manage"), async (req: Request, res: Response) => {
  const ticket = await prisma.supportTicket.findUnique({ where: { id: req.params.id }, include: supportTicketInclude });
  if (!ticket) return error(res, 404, "SUPPORT_TICKET_NOT_FOUND", "No support ticket exists with that id.");
  const { status } = req.body ?? {};
  if (!isSupportTicketStatus(status)) {
    return error(res, 400, "VALIDATION_ERROR", `status must be one of: ${SUPPORT_TICKET_STATUSES.join(", ")}.`);
  }
  if (status === ticket.status) return res.json({ ticket: supportTicketJson(ticket) });
  const updated = await prisma.supportTicket.update({
    where: { id: ticket.id },
    data: { status },
    include: supportTicketInclude,
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "support.status", entity: "SupportTicket", entityId: ticket.id, metadata: { from: ticket.status, to: status } });
  await notify({
    event: "SUPPORT_TICKET_UPDATED",
    userId: ticket.userId,
    email: ticket.user.email,
    supportTicketId: ticket.id,
    bookingId: ticket.bookingId,
    data: {
      passengerName: `${ticket.user.firstName} ${ticket.user.lastName}`,
      ticketReference: ticket.reference,
      ticketSubject: ticket.subject,
    },
  });
  return res.json({ ticket: supportTicketJson(updated) });
});

// --- Notification delivery log + dispatch (staff, Module L) -----------------

// The full delivery log across channels — the record that answers
// "did we tell the passenger?" truthfully, including NOT_CONFIGURED
// email attempts while no provider is chosen.
app.get("/api/admin/notifications", requireAdminOrPermission("support:manage"), async (req: Request, res: Response) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const channel = typeof req.query.channel === "string" ? req.query.channel : null;
  const event = typeof req.query.event === "string" ? req.query.event : null;
  const status = typeof req.query.status === "string" ? req.query.status : null;
  if (channel && !["IN_APP", "EMAIL", "SMS", "WHATSAPP"].includes(channel)) {
    return error(res, 400, "VALIDATION_ERROR", "channel must be one of: IN_APP, EMAIL, SMS, WHATSAPP.");
  }
  if (event && !isNotificationEvent(event)) {
    return error(res, 400, "VALIDATION_ERROR", `event must be one of: ${NOTIFICATION_EVENTS.join(", ")}.`);
  }
  if (status && !["QUEUED", "SENT", "FAILED", "NOT_CONFIGURED"].includes(status)) {
    return error(res, 400, "VALIDATION_ERROR", "status must be one of: QUEUED, SENT, FAILED, NOT_CONFIGURED.");
  }
  const rows = await prisma.notification.findMany({
    where: {
      ...(channel ? { channel: channel as never } : {}),
      ...(event ? { event: event as never } : {}),
      ...(status ? { status: status as never } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "notifications.list", entity: "Notification", metadata: { count: rows.length } });
  return res.json({ notifications: rows.map(notificationJson) });
});

// Staff-triggered check-in-opened dispatch: notify every CONFIRMED
// booking whose check-in window is open and that has not been
// notified yet. Idempotent; the response reports exactly how many
// notifications were created. (A timer/queue would run this in
// production — see src/notifications.ts.)
app.post("/api/admin/notifications/dispatch-check-in-opened", requireAdminOrPermission("support:manage"), async (req: Request, res: Response) => {
  const result = await dispatchCheckInOpenedNotifications();
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "notifications.dispatch_check_in_opened", entity: "Notification", metadata: result });
  return res.json(result);
});

// --- CRM: passenger profile, notes and tags (staff, Modules D/K) ------------

// The CSR customer view: one passenger's record with their travel
// and service history aggregated from the real rows — bookings (with
// per-status counts), money actually collected from them (PAID
// payments only), ticket count, open support tickets, recent
// bookings/tickets conversations, internal notes and CRM tags.
// A permission-gated read of personal data: audit-logged like the
// other passenger reads.
app.get("/api/admin/passengers/:id/profile", requireAdminOrPermission("passengers:read"), async (req: Request, res: Response) => {
  const passenger = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!passenger) return error(res, 404, "PASSENGER_NOT_FOUND", "No passenger exists with that id.");
  const bookings = await prisma.booking.findMany({
    where: { userId: passenger.id },
    orderBy: { createdAt: "desc" },
    include: bookingInclude,
  });
  const paidPayments = await prisma.payment.findMany({
    where: { booking: { userId: passenger.id }, status: "PAID" },
    select: { amount: true, currency: true },
  });
  const totalPaidByCurrency = new Map<string, number>();
  for (const p of paidPayments) {
    totalPaidByCurrency.set(p.currency, (totalPaidByCurrency.get(p.currency) ?? 0) + Number(p.amount));
  }
  const bookingsByStatus: Record<string, number> = {};
  for (const b of bookings) bookingsByStatus[b.status] = (bookingsByStatus[b.status] ?? 0) + 1;
  const [ticketsCount, openSupportTickets, supportTickets, notes] = await Promise.all([
    prisma.ticket.count({ where: { booking: { userId: passenger.id } } }),
    prisma.supportTicket.count({ where: { userId: passenger.id, status: { in: ["OPEN", "IN_PROGRESS"] } } }),
    prisma.supportTicket.findMany({
      where: { userId: passenger.id },
      orderBy: { updatedAt: "desc" },
      take: 10,
      include: { booking: { select: { reference: true } }, _count: { select: { messages: true } } },
    }),
    prisma.passengerNote.findMany({
      where: { passengerId: passenger.id },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
  ]);
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "passengers.profile", entity: "User", entityId: passenger.id, metadata: { bookings: bookings.length } });
  return res.json({
    passenger: {
      ...userJson(passenger),
      phone: passenger.phone,
      hasAccount: Boolean(passenger.passwordHash),
      crmTags: parseCrmTags(passenger.crmTags),
      createdAt: passenger.createdAt.toISOString(),
    },
    stats: {
      bookingsCount: bookings.length,
      bookingsByStatus,
      totalPaid: [...totalPaidByCurrency.entries()].map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) })),
      ticketsCount,
      openSupportTickets,
    },
    recentBookings: (await bookingsWithClasses(bookings.slice(0, 5))).map(bookingJson),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supportTickets: supportTickets.map((t: any) => supportTicketJson({ ...t, user: passenger })),
    notes: notes.map((n) => ({
      id: n.id,
      author: n.author,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
    })),
  });
});

app.get("/api/admin/passengers/:id/notes", requireAdminOrPermission("passengers:read"), async (req: Request, res: Response) => {
  const passenger = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!passenger) return error(res, 404, "PASSENGER_NOT_FOUND", "No passenger exists with that id.");
  const notes = await prisma.passengerNote.findMany({
    where: { passengerId: passenger.id },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return res.json({
    notes: notes.map((n) => ({ id: n.id, author: n.author, body: n.body, createdAt: n.createdAt.toISOString() })),
  });
});

// Internal staff notes (never visible to the passenger).
app.post("/api/admin/passengers/:id/notes", requireAdminOrPermission("passengers:write"), async (req: Request, res: Response) => {
  const passenger = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!passenger) return error(res, 404, "PASSENGER_NOT_FOUND", "No passenger exists with that id.");
  const { body } = req.body ?? {};
  if (!isNonEmptyString(body) || body.trim().length > 2000) {
    return error(res, 400, "VALIDATION_ERROR", "body is required (max 2000 characters).");
  }
  const { actor, actorRole } = auditActor(req);
  const note = await prisma.passengerNote.create({
    data: { passengerId: passenger.id, author: actor, body: body.trim() },
  });
  await recordAudit({ actor, actorRole, action: "passengers.note", entity: "User", entityId: passenger.id, metadata: { noteId: note.id } });
  return res.status(201).json({
    note: { id: note.id, author: note.author, body: note.body, createdAt: note.createdAt.toISOString() },
  });
});

// Set the passenger's CRM tags (staff metadata, e.g. VIP).
app.patch("/api/admin/passengers/:id/crm", requireAdminOrPermission("passengers:write"), async (req: Request, res: Response) => {
  const passenger = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!passenger) return error(res, 404, "PASSENGER_NOT_FOUND", "No passenger exists with that id.");
  const validated = validateCrmTags(req.body?.tags);
  if ("error" in validated) return error(res, 400, "VALIDATION_ERROR", validated.error);
  const updated = await prisma.user.update({
    where: { id: passenger.id },
    data: { crmTags: JSON.stringify(validated.tags) },
  });
  const { actor, actorRole } = auditActor(req);
  await recordAudit({ actor, actorRole, action: "passengers.crm", entity: "User", entityId: passenger.id, metadata: { tags: validated.tags } });
  return res.json({ passengerId: updated.id, crmTags: validated.tags });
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
  }, TX_OPTIONS).catch((e: Error) => {
    // Containment (2026-12-05): a failed transaction is an error
    // response, never a process-killing unhandled rejection.
    console.error("employee create transaction failed:", e);
    return null;
  });
  if (!employee) {
    return error(res, 500, "TRANSACTION_FAILED", "The employee could not be created because its database transaction failed. Please try again.");
  }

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
  }, TX_OPTIONS).catch((e: Error) => {
    // Containment (2026-12-05): a failed transaction is an error
    // response, never a process-killing unhandled rejection.
    console.error("employee update transaction failed:", e);
    return null;
  });
  if (!updated) {
    return error(res, 500, "TRANSACTION_FAILED", "The employee could not be updated because its database transaction failed. Please try again.");
  }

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
