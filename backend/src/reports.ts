// Phase 8 — reporting & analytics (spec Module M, roadmap §5 Phase 8).
//
// Every figure in this module is computed from the live database rows
// at request time (spec §12 rule 2: no hardcoded statistics, ever).
// Money is summed with Prisma.Decimal arithmetic — never JS floats —
// and serialised as two-decimal strings, the API's money convention
// since Phase 6. Definitions are deliberately explicit so a report can
// be reconciled against the underlying rows:
//
//   collected revenue  payments with status PAID or REFUNDED (a fully
//                      refunded payment still collected the money first)
//                      whose paidAt falls in the period — the same
//                      definition as the Phase 6 finance summary.
//   refunds processed  refunds with status PROCESSED, by processedAt.
//   booked value       Booking.totalAmount summed over non-cancelled
//                      bookings — money *booked*, NOT money collected;
//                      it is labelled as such everywhere it appears.
//   seats sold         Flight.totalSeats − Flight.availableSeats, the
//                      same derivation the dashboard stats use.
//
// Reports are read-only: nothing here writes to the database.

import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

export class ReportValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportValidationError";
  }
}

export interface ReportPeriod {
  from: Date | null;
  to: Date | null;
}

// Period parsing shared by every report: ?from=YYYY-MM-DD and
// ?to=YYYY-MM-DD (both optional; defaults: all time). Mirrors the
// Phase 6 finance reports' semantics — a bare-date `to` is inclusive
// of its whole day. Returns null on an unparseable date.
export function parseReportPeriod(query: Record<string, unknown>): ReportPeriod | null {
  const parse = (v: unknown): Date | null | undefined => {
    if (v === undefined) return null;
    if (typeof v !== "string") return undefined;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? undefined : d;
  };
  const from = parse(query.from);
  const toRaw = parse(query.to);
  if (from === undefined || toRaw === undefined) return null;
  const to =
    toRaw && /^\d{4}-\d{2}-\d{2}$/.test(String(query.to))
      ? new Date(toRaw.getTime() + 24 * 60 * 60000 - 1)
      : toRaw;
  return { from, to };
}

export function periodJson(period: ReportPeriod): { from: string | null; to: string | null } {
  return {
    from: period.from ? period.from.toISOString() : null,
    to: period.to ? period.to.toISOString() : null,
  };
}

function inPeriod(d: Date | null | undefined, period: ReportPeriod): boolean {
  if (!d) return false;
  if (period.from && d.getTime() < period.from.getTime()) return false;
  if (period.to && d.getTime() > period.to.getTime()) return false;
  return true;
}

// Phase 9 performance pass: the same window as inPeriod, expressed as
// a Prisma date filter so report builders push it into the query
// instead of loading full history and filtering in memory. Semantics
// are identical (from → gte, to → lte; null dates never match a
// bounded window, and callers that require non-null keep their
// `not: null`). inPeriod stays as the check for rows fetched for
// other reasons.
function periodDateFilter(period: ReportPeriod): { gte?: Date; lte?: Date } {
  return {
    ...(period.from ? { gte: period.from } : {}),
    ...(period.to ? { lte: period.to } : {}),
  };
}

function strParam(query: Record<string, unknown>, name: string): string | undefined {
  const v = query[name];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function enumParam<T extends string>(
  query: Record<string, unknown>,
  name: string,
  allowed: readonly T[],
): T | undefined {
  const v = strParam(query, name);
  if (v === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new ReportValidationError(`${name} must be one of: ${allowed.join(", ")}.`);
  }
  return v as T;
}

const ZERO = new Prisma.Decimal(0);

function moneyStr(d: Prisma.Decimal): string {
  return d.toFixed(2);
}

// Sum Decimal amounts exactly, grouped by currency.
function sumByCurrency<T>(
  rows: readonly T[],
  currencyOf: (row: T) => string,
  amountOf: (row: T) => Prisma.Decimal,
): Map<string, Prisma.Decimal> {
  const out = new Map<string, Prisma.Decimal>();
  for (const row of rows) {
    const c = currencyOf(row);
    out.set(c, (out.get(c) ?? ZERO).plus(amountOf(row)));
  }
  return out;
}

function currencyMapJson(m: Map<string, Prisma.Decimal>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [currency, amount] of [...m.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out[currency] = moneyStr(amount);
  }
  return out;
}

const dayKey = (d: Date): string => d.toISOString().slice(0, 10);
const monthKey = (d: Date): string => d.toISOString().slice(0, 7);

function rate(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return Math.round((numerator / denominator) * 10000) / 10000;
}

// ---------------------------------------------------------------------------
// Revenue — collected money over time (Module M "revenue").
// ---------------------------------------------------------------------------

export const REPORT_NAMES = [
  "revenue",
  "bookings",
  "passengers",
  "flights",
  "routes",
  "aircraft-utilization",
  "employees",
  "refunds",
  "transactions",
] as const;
export type ReportName = (typeof REPORT_NAMES)[number];

export async function revenueReport(query: Record<string, unknown>, period: ReportPeriod) {
  const granularityParam = enumParam(query, "granularity", ["day", "month"] as const);
  const [payments, refunds] = await Promise.all([
    prisma.payment.findMany({
      where: { status: { in: ["PAID", "REFUNDED"] }, paidAt: { not: null, ...periodDateFilter(period) } },
      select: { amount: true, currency: true, paidAt: true },
    }),
    prisma.refund.findMany({
      where: { status: "PROCESSED", processedAt: { not: null, ...periodDateFilter(period) } },
      select: { amount: true, currency: true, processedAt: true },
    }),
  ]);
  const paidInPeriod = payments.filter((p) => inPeriod(p.paidAt, period));
  const refundsInPeriod = refunds.filter((r) => inPeriod(r.processedAt, period));

  // Default granularity: day for windows up to ~3 months, month beyond
  // that (and for all-time, where a daily series would be unbounded).
  let granularity: "day" | "month";
  if (granularityParam) {
    granularity = granularityParam;
  } else if (period.from && period.to) {
    granularity = period.to.getTime() - period.from.getTime() <= 92 * 24 * 3600 * 1000 ? "day" : "month";
  } else {
    granularity = "month";
  }
  const keyOf = granularity === "day" ? dayKey : monthKey;

  interface Bucket {
    collected: Map<string, Prisma.Decimal>;
    refunds: Map<string, Prisma.Decimal>;
    payments: number;
  }
  const buckets = new Map<string, Bucket>();
  const bucket = (key: string): Bucket => {
    const b = buckets.get(key) ?? { collected: new Map(), refunds: new Map(), payments: 0 };
    buckets.set(key, b);
    return b;
  };
  for (const p of paidInPeriod) {
    const b = bucket(keyOf(p.paidAt as Date));
    b.collected.set(p.currency, (b.collected.get(p.currency) ?? ZERO).plus(p.amount));
    b.payments += 1;
  }
  for (const r of refundsInPeriod) {
    const b = bucket(keyOf(r.processedAt as Date));
    b.refunds.set(r.currency, (b.refunds.get(r.currency) ?? ZERO).plus(r.amount));
  }
  const series = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, b]) => {
      const currencies: Record<string, { collected: string; refunds: string; net: string }> = {};
      const all = new Set([...b.collected.keys(), ...b.refunds.keys()]);
      for (const c of [...all].sort()) {
        const collected = b.collected.get(c) ?? ZERO;
        const refunded = b.refunds.get(c) ?? ZERO;
        currencies[c] = {
          collected: moneyStr(collected),
          refunds: moneyStr(refunded),
          net: moneyStr(collected.minus(refunded)),
        };
      }
      return { period: key, payments: b.payments, currencies };
    });

  const collectedTotals = sumByCurrency(paidInPeriod, (p) => p.currency, (p) => p.amount);
  const refundTotals = sumByCurrency(refundsInPeriod, (r) => r.currency, (r) => r.amount);
  const totals: Record<string, { collected: string; refunds: string; net: string }> = {};
  for (const c of new Set([...collectedTotals.keys(), ...refundTotals.keys()])) {
    const collected = collectedTotals.get(c) ?? ZERO;
    const refunded = refundTotals.get(c) ?? ZERO;
    totals[c] = {
      collected: moneyStr(collected),
      refunds: moneyStr(refunded),
      net: moneyStr(collected.minus(refunded)),
    };
  }
  return {
    report: "revenue",
    period: periodJson(period),
    granularity,
    totals,
    paymentsCount: paidInPeriod.length,
    series,
  };
}

// ---------------------------------------------------------------------------
// Bookings — booking volume, mix and booked value (Module M "bookings").
// ---------------------------------------------------------------------------

const BOOKING_STATUSES = ["PENDING", "CONFIRMED", "CANCELLED", "CHECKED_IN"] as const;
const FARE_CLASSES = ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"] as const;
const TRAVELLER_TYPES = ["ADULT", "CHILD", "INFANT"] as const;

export async function bookingsReport(query: Record<string, unknown>, period: ReportPeriod) {
  const status = enumParam(query, "status", BOOKING_STATUSES);
  const origin = strParam(query, "origin")?.toUpperCase();
  const destination = strParam(query, "destination")?.toUpperCase();
  const bookings = await prisma.booking.findMany({
    where: {
      ...(status ? { status } : {}),
      createdAt: periodDateFilter(period),
      ...(origin || destination
        ? { flight: { ...(origin ? { origin } : {}), ...(destination ? { destination } : {}) } }
        : {}),
    },
    select: {
      id: true, status: true, fareClass: true, seats: true, totalAmount: true,
      currency: true, createdAt: true,
    },
  });
  const inScope = bookings.filter((b) => inPeriod(b.createdAt, period));
  const ids = inScope.map((b) => b.id);
  const travellers = ids.length
    ? await prisma.bookingPassenger.findMany({
        where: { bookingId: { in: ids } },
        select: { type: true },
      })
    : [];

  const byStatus: Record<string, number> = Object.fromEntries(BOOKING_STATUSES.map((s) => [s, 0]));
  const byFareClass: Record<string, number> = Object.fromEntries(FARE_CLASSES.map((s) => [s, 0]));
  let seatsSold = 0;
  const bookedValue = new Map<string, Prisma.Decimal>();
  const byDay = new Map<string, { bookings: number; seats: number }>();
  for (const b of inScope) {
    byStatus[b.status] += 1;
    byFareClass[b.fareClass] += 1;
    if (b.status !== "CANCELLED") {
      seatsSold += b.seats;
      bookedValue.set(b.currency, (bookedValue.get(b.currency) ?? ZERO).plus(b.totalAmount));
    }
    const key = dayKey(b.createdAt);
    const row = byDay.get(key) ?? { bookings: 0, seats: 0 };
    row.bookings += 1;
    if (b.status !== "CANCELLED") row.seats += b.seats;
    byDay.set(key, row);
  }
  const byTravellerType: Record<string, number> = Object.fromEntries(TRAVELLER_TYPES.map((s) => [s, 0]));
  for (const t of travellers) byTravellerType[t.type] += 1;

  return {
    report: "bookings",
    period: periodJson(period),
    filters: { status: status ?? null, origin: origin ?? null, destination: destination ?? null },
    totals: {
      bookings: inScope.length,
      seatsSold,
      travellers: travellers.length,
      // Booked value is the value of bookings made — NOT collected
      // revenue (see the revenue report / finance summary for that).
      bookedValue: currencyMapJson(bookedValue),
      cancellationRate: rate(byStatus.CANCELLED, inScope.length),
    },
    byStatus,
    byFareClass,
    byTravellerType,
    series: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, bookings: v.bookings, seats: v.seats })),
  };
}

// ---------------------------------------------------------------------------
// Passengers — accounts, registrations and traveller mix (Module M).
// ---------------------------------------------------------------------------

export async function passengersReport(_query: Record<string, unknown>, period: ReportPeriod) {
  const [passengerUsers, travellers, bookingsInPeriod] = await Promise.all([
    prisma.user.findMany({
      where: { role: "PASSENGER" },
      select: { id: true, passwordHash: true, createdAt: true },
    }),
    prisma.bookingPassenger.findMany({
      where: { booking: { createdAt: {
        ...(period.from ? { gte: period.from } : {}),
        ...(period.to ? { lte: period.to } : {}),
      } } },
      select: { type: true },
    }),
    prisma.booking.findMany({
      where: {
        createdAt: {
          ...(period.from ? { gte: period.from } : {}),
          ...(period.to ? { lte: period.to } : {}),
        },
      },
      select: { userId: true, seats: true, status: true },
    }),
  ]);
  const registered = passengerUsers.filter((u) => inPeriod(u.createdAt, period));
  const byDay = new Map<string, number>();
  for (const u of registered) byDay.set(dayKey(u.createdAt), (byDay.get(dayKey(u.createdAt)) ?? 0) + 1);
  const byTravellerType: Record<string, number> = Object.fromEntries(TRAVELLER_TYPES.map((s) => [s, 0]));
  for (const t of travellers) byTravellerType[t.type] += 1;

  // Top passengers by bookings made in the period, from real rows.
  const perUser = new Map<string, { bookings: number; seats: number }>();
  for (const b of bookingsInPeriod) {
    if (b.status === "CANCELLED") continue;
    const row = perUser.get(b.userId) ?? { bookings: 0, seats: 0 };
    row.bookings += 1;
    row.seats += b.seats;
    perUser.set(b.userId, row);
  }
  const topIds = [...perUser.entries()].sort((a, b) => b[1].bookings - a[1].bookings).slice(0, 10);
  const topUsers = topIds.length
    ? await prisma.user.findMany({
        where: { id: { in: topIds.map(([id]) => id) } },
        select: { id: true, firstName: true, lastName: true, email: true },
      })
    : [];
  const userById = new Map(topUsers.map((u) => [u.id, u]));

  return {
    report: "passengers",
    period: periodJson(period),
    totals: {
      // Current register (snapshot, not period-bound): every User with
      // the PASSENGER role, split into claimed accounts (a password is
      // set) and guest records created implicitly by the booking flow.
      passengerRecords: passengerUsers.length,
      accounts: passengerUsers.filter((u) => u.passwordHash !== null).length,
      guestRecords: passengerUsers.filter((u) => u.passwordHash === null).length,
      newRegistrations: registered.length,
    },
    byTravellerType,
    series: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, registrations]) => ({ date, registrations })),
    topPassengers: topIds.map(([id, v]) => {
      const u = userById.get(id);
      return {
        id,
        name: u ? `${u.firstName} ${u.lastName}` : "(record removed)",
        email: u?.email ?? null,
        bookings: v.bookings,
        seats: v.seats,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Flights — schedule volume and load (Module M "flights").
// ---------------------------------------------------------------------------

const FLIGHT_STATUSES = [
  "SCHEDULED", "BOARDING", "DEPARTED", "IN_TRANSIT",
  "LANDED", "COMPLETED", "DELAYED", "CANCELLED",
] as const;

export async function flightsReport(query: Record<string, unknown>, period: ReportPeriod) {
  const status = enumParam(query, "status", FLIGHT_STATUSES);
  const origin = strParam(query, "origin")?.toUpperCase();
  const destination = strParam(query, "destination")?.toUpperCase();
  const flights = await prisma.flight.findMany({
    where: {
      ...(status ? { status } : {}),
      departureAt: periodDateFilter(period),
      ...(origin ? { origin } : {}),
      ...(destination ? { destination } : {}),
    },
    select: {
      status: true, airline: true, totalSeats: true, availableSeats: true, departureAt: true,
    },
  });
  const inScope = flights.filter((f) => inPeriod(f.departureAt, period));
  const byStatus: Record<string, number> = Object.fromEntries(FLIGHT_STATUSES.map((s) => [s, 0]));
  const byAirline = new Map<string, number>();
  const byDay = new Map<string, { flights: number; seatsSold: number; capacity: number }>();
  let capacity = 0;
  let seatsSold = 0;
  for (const f of inScope) {
    byStatus[f.status] += 1;
    byAirline.set(f.airline, (byAirline.get(f.airline) ?? 0) + 1);
    capacity += f.totalSeats;
    seatsSold += f.totalSeats - f.availableSeats;
    const key = dayKey(f.departureAt);
    const row = byDay.get(key) ?? { flights: 0, seatsSold: 0, capacity: 0 };
    row.flights += 1;
    row.seatsSold += f.totalSeats - f.availableSeats;
    row.capacity += f.totalSeats;
    byDay.set(key, row);
  }
  return {
    report: "flights",
    period: periodJson(period),
    filters: { status: status ?? null, origin: origin ?? null, destination: destination ?? null },
    totals: {
      flights: inScope.length,
      capacity,
      seatsSold,
      occupancyRate: rate(seatsSold, capacity),
    },
    byStatus,
    byAirline: [...byAirline.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([airline, flights]) => ({ airline, flights })),
    series: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, flights: v.flights, seatsSold: v.seatsSold, capacity: v.capacity })),
  };
}

// ---------------------------------------------------------------------------
// Routes — per-route demand, load and collected revenue (Module M).
// ---------------------------------------------------------------------------

export async function routesReport(query: Record<string, unknown>, period: ReportPeriod) {
  const internationalParam = strParam(query, "international");
  if (internationalParam !== undefined && !["true", "false"].includes(internationalParam)) {
    throw new ReportValidationError("international must be true or false.");
  }
  const wantInternational = internationalParam === undefined ? null : internationalParam === "true";
  const [flights, routes] = await Promise.all([
    prisma.flight.findMany({
      where: { departureAt: periodDateFilter(period) },
      select: {
        id: true, origin: true, destination: true, totalSeats: true,
        availableSeats: true, departureAt: true, routeId: true,
      },
    }),
    prisma.route.findMany({
      select: { id: true, distanceKm: true, estimatedDurationMinutes: true, isInternational: true },
    }),
  ]);
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const inScope = flights.filter((f) => inPeriod(f.departureAt, period));
  const flightIds = inScope.map((f) => f.id);
  const [bookings, payments] = await Promise.all([
    flightIds.length
      ? prisma.booking.findMany({
          where: { flightId: { in: flightIds }, status: { not: "CANCELLED" } },
          select: { flightId: true },
        })
      : Promise.resolve([] as { flightId: string }[]),
    flightIds.length
      ? prisma.payment.findMany({
          where: {
            status: { in: ["PAID", "REFUNDED"] },
            booking: { flightId: { in: flightIds } },
          },
          select: { amount: true, currency: true, booking: { select: { flightId: true } } },
        })
      : Promise.resolve([] as { amount: Prisma.Decimal; currency: string; booking: { flightId: string } }[]),
  ]);
  const bookingsPerFlight = new Map<string, number>();
  for (const b of bookings) bookingsPerFlight.set(b.flightId, (bookingsPerFlight.get(b.flightId) ?? 0) + 1);
  const revenuePerFlight = new Map<string, Map<string, Prisma.Decimal>>();
  for (const p of payments) {
    const m = revenuePerFlight.get(p.booking.flightId) ?? new Map<string, Prisma.Decimal>();
    m.set(p.currency, (m.get(p.currency) ?? ZERO).plus(p.amount));
    revenuePerFlight.set(p.booking.flightId, m);
  }

  interface Row {
    origin: string; destination: string; routeId: string | null;
    distanceKm: number | null; estimatedDurationMinutes: number | null;
    isInternational: boolean | null;
    flights: number; bookings: number; seatsSold: number; capacity: number;
    collected: Map<string, Prisma.Decimal>;
  }
  const rows = new Map<string, Row>();
  for (const f of inScope) {
    const key = `${f.origin}-${f.destination}`;
    const catalogue = f.routeId ? routeById.get(f.routeId) : undefined;
    const row = rows.get(key) ?? {
      origin: f.origin, destination: f.destination,
      routeId: f.routeId ?? null,
      distanceKm: catalogue?.distanceKm ?? null,
      estimatedDurationMinutes: catalogue?.estimatedDurationMinutes ?? null,
      isInternational: catalogue?.isInternational ?? null,
      flights: 0, bookings: 0, seatsSold: 0, capacity: 0,
      collected: new Map<string, Prisma.Decimal>(),
    };
    row.flights += 1;
    row.bookings += bookingsPerFlight.get(f.id) ?? 0;
    row.seatsSold += f.totalSeats - f.availableSeats;
    row.capacity += f.totalSeats;
    const rev = revenuePerFlight.get(f.id);
    if (rev) for (const [c, amt] of rev) row.collected.set(c, (row.collected.get(c) ?? ZERO).plus(amt));
    rows.set(key, row);
  }
  const out = [...rows.values()]
    .filter((r) => wantInternational === null || r.isInternational === wantInternational)
    .sort((a, b) => b.bookings - a.bookings || b.flights - a.flights)
    .slice(0, 100)
    .map((r) => ({
      origin: r.origin,
      destination: r.destination,
      route: `${r.origin} → ${r.destination}`,
      routeId: r.routeId,
      distanceKm: r.distanceKm,
      estimatedDurationMinutes: r.estimatedDurationMinutes,
      isInternational: r.isInternational,
      flights: r.flights,
      bookings: r.bookings,
      seatsSold: r.seatsSold,
      capacity: r.capacity,
      occupancyRate: rate(r.seatsSold, r.capacity),
      collected: currencyMapJson(r.collected),
    }));
  return {
    report: "routes",
    period: periodJson(period),
    filters: { international: wantInternational },
    // Revenue here is collected money on bookings whose flight departs
    // in the period (the flight is the unit of the report).
    rows: out,
  };
}

// ---------------------------------------------------------------------------
// Aircraft utilization — fleet workload and load (Module M).
// ---------------------------------------------------------------------------

const AIRCRAFT_STATUSES = [
  "AVAILABLE", "ASSIGNED", "IN_SERVICE", "UNDER_MAINTENANCE", "GROUNDED", "RETIRED",
] as const;

export async function aircraftUtilizationReport(_query: Record<string, unknown>, period: ReportPeriod) {
  const [aircraft, flights, maintenance] = await Promise.all([
    prisma.aircraft.findMany({
      select: { id: true, registration: true, model: true, manufacturer: true, status: true },
    }),
    prisma.flight.findMany({
      select: {
        aircraftId: true, totalSeats: true, availableSeats: true,
        departureAt: true, arrivalAt: true,
      },
    }),
    prisma.aircraftMaintenanceRecord.findMany({
      select: { aircraftId: true, dueAt: true, completedAt: true },
    }),
  ]);
  const inScope = flights.filter((f) => inPeriod(f.departureAt, period));
  const now = new Date();
  const maintenanceByAircraft = new Map<string, { open: number; overdue: number }>();
  for (const m of maintenance) {
    if (m.completedAt) continue;
    const row = maintenanceByAircraft.get(m.aircraftId) ?? { open: 0, overdue: 0 };
    row.open += 1;
    if (m.dueAt.getTime() < now.getTime()) row.overdue += 1;
    maintenanceByAircraft.set(m.aircraftId, row);
  }
  interface Agg { flights: number; flightMinutes: number; seatsSold: number; capacity: number }
  const perAircraft = new Map<string, Agg>();
  let unassignedFlights = 0;
  for (const f of inScope) {
    if (!f.aircraftId) {
      unassignedFlights += 1;
      continue;
    }
    const row = perAircraft.get(f.aircraftId) ?? { flights: 0, flightMinutes: 0, seatsSold: 0, capacity: 0 };
    row.flights += 1;
    row.flightMinutes += Math.max(0, Math.round((f.arrivalAt.getTime() - f.departureAt.getTime()) / 60000));
    row.seatsSold += f.totalSeats - f.availableSeats;
    row.capacity += f.totalSeats;
    perAircraft.set(f.aircraftId, row);
  }
  const byStatus: Record<string, number> = Object.fromEntries(AIRCRAFT_STATUSES.map((s) => [s, 0]));
  for (const a of aircraft) byStatus[a.status] += 1;
  return {
    report: "aircraft-utilization",
    period: periodJson(period),
    fleet: {
      totalAircraft: aircraft.length,
      byStatus,
      assignedFlights: inScope.length - unassignedFlights,
      unassignedFlights,
    },
    rows: aircraft
      .map((a) => {
        const agg = perAircraft.get(a.id) ?? { flights: 0, flightMinutes: 0, seatsSold: 0, capacity: 0 };
        const maint = maintenanceByAircraft.get(a.id) ?? { open: 0, overdue: 0 };
        return {
          aircraftId: a.id,
          registration: a.registration,
          model: a.model,
          manufacturer: a.manufacturer,
          status: a.status,
          flights: agg.flights,
          flightMinutes: agg.flightMinutes,
          seatsSold: agg.seatsSold,
          capacity: agg.capacity,
          occupancyRate: rate(agg.seatsSold, agg.capacity),
          maintenanceOpen: maint.open,
          maintenanceOverdue: maint.overdue,
        };
      })
      .sort((a, b) => b.flightMinutes - a.flightMinutes || b.flights - a.flights),
  };
}

// ---------------------------------------------------------------------------
// Employees — headcount mix and crew workload (Module M "employees").
// ---------------------------------------------------------------------------

const EMPLOYEE_STATUSES = ["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"] as const;
const EMPLOYEE_CATEGORIES = [
  "PILOT", "CABIN_CREW", "GROUND_OPERATIONS", "CUSTOMER_SERVICE", "FLIGHT_OPERATIONS",
  "FINANCE", "HUMAN_RESOURCES", "ADMINISTRATION", "MAINTENANCE",
] as const;
const CREW_ROLES = ["CAPTAIN", "FIRST_OFFICER", "CABIN_CREW", "LEAD_CABIN_CREW"] as const;

export async function employeesReport(query: Record<string, unknown>, period: ReportPeriod) {
  const status = enumParam(query, "status", EMPLOYEE_STATUSES);
  const department = strParam(query, "department");
  const employees = await prisma.employee.findMany({
    where: {
      ...(status ? { status } : {}),
      ...(department ? { department } : {}),
    },
    select: {
      id: true, employeeId: true, department: true, position: true,
      category: true, status: true,
      user: { select: { firstName: true, lastName: true } },
    },
  });
  const byDepartment = new Map<string, number>();
  const byCategory: Record<string, number> = Object.fromEntries(EMPLOYEE_CATEGORIES.map((s) => [s, 0]));
  const byStatus: Record<string, number> = Object.fromEntries(EMPLOYEE_STATUSES.map((s) => [s, 0]));
  for (const e of employees) {
    byDepartment.set(e.department, (byDepartment.get(e.department) ?? 0) + 1);
    byCategory[e.category] += 1;
    byStatus[e.status] += 1;
  }
  // Crew workload: assignments on flights departing in the period.
  const assignments = await prisma.crewAssignment.findMany({
    where: {
      employeeId: { in: employees.map((e) => e.id) },
      flight: {
        ...(period.from || period.to
          ? { departureAt: {
              ...(period.from ? { gte: period.from } : {}),
              ...(period.to ? { lte: period.to } : {}),
            } }
          : {}),
      },
    },
    select: { employeeId: true, roleOnFlight: true },
  });
  const byRoleOnFlight: Record<string, number> = Object.fromEntries(CREW_ROLES.map((s) => [s, 0]));
  const perEmployee = new Map<string, number>();
  for (const a of assignments) {
    byRoleOnFlight[a.roleOnFlight] += 1;
    perEmployee.set(a.employeeId, (perEmployee.get(a.employeeId) ?? 0) + 1);
  }
  const employeeById = new Map(employees.map((e) => [e.id, e]));
  return {
    report: "employees",
    period: periodJson(period),
    filters: { status: status ?? null, department: department ?? null },
    totals: { employees: employees.length, crewAssignments: assignments.length },
    byDepartment: [...byDepartment.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([dept, count]) => ({ department: dept, employees: count })),
    byCategory,
    byStatus,
    crew: {
      assignments: assignments.length,
      byRoleOnFlight,
      topAssigned: [...perEmployee.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([id, count]) => {
          const e = employeeById.get(id);
          return {
            employeeId: e?.employeeId ?? id,
            name: e ? `${e.user.firstName} ${e.user.lastName}` : "(record removed)",
            department: e?.department ?? null,
            assignments: count,
          };
        }),
    },
  };
}

// ---------------------------------------------------------------------------
// Refunds — refund volume, outcomes and rate (Module M "refunds").
// ---------------------------------------------------------------------------

const REFUND_STATUSES = ["REQUESTED", "APPROVED", "REJECTED", "PROCESSED", "FAILED"] as const;

export async function refundsReport(query: Record<string, unknown>, period: ReportPeriod) {
  const status = enumParam(query, "status", REFUND_STATUSES);
  const [refunds, payments] = await Promise.all([
    prisma.refund.findMany({
      where: { ...(status ? { status } : {}) },
      select: { amount: true, currency: true, status: true, createdAt: true, processedAt: true },
    }),
    prisma.payment.findMany({
      where: { status: { in: ["PAID", "REFUNDED"] }, paidAt: { not: null } },
      select: { amount: true, currency: true, paidAt: true },
    }),
  ]);
  const createdInPeriod = refunds.filter((r) => inPeriod(r.createdAt, period));
  const byStatus: Record<string, number> = Object.fromEntries(REFUND_STATUSES.map((s) => [s, 0]));
  const amountsByStatus = new Map<string, Map<string, Prisma.Decimal>>();
  const byDay = new Map<string, { refunds: number; amount: Map<string, Prisma.Decimal> }>();
  for (const r of refunds) {
    byStatus[r.status] += 1;
    const m = amountsByStatus.get(r.status) ?? new Map<string, Prisma.Decimal>();
    m.set(r.currency, (m.get(r.currency) ?? ZERO).plus(r.amount));
    amountsByStatus.set(r.status, m);
  }
  for (const r of createdInPeriod) {
    const key = dayKey(r.createdAt);
    const row = byDay.get(key) ?? { refunds: 0, amount: new Map<string, Prisma.Decimal>() };
    row.refunds += 1;
    row.amount.set(r.currency, (row.amount.get(r.currency) ?? ZERO).plus(r.amount));
    byDay.set(key, row);
  }
  const processedInPeriod = refunds.filter((r) => r.status === "PROCESSED" && inPeriod(r.processedAt, period));
  const processedTotals = sumByCurrency(processedInPeriod, (r) => r.currency, (r) => r.amount);
  const collectedInPeriod = payments.filter((p) => inPeriod(p.paidAt, period));
  const collectedTotals = sumByCurrency(collectedInPeriod, (p) => p.currency, (p) => p.amount);
  const refundRate: Record<string, number | null> = {};
  for (const c of new Set([...processedTotals.keys(), ...collectedTotals.keys()])) {
    const processed = processedTotals.get(c) ?? ZERO;
    const collected = collectedTotals.get(c) ?? ZERO;
    refundRate[c] = collected.isZero() ? null : Math.round((processed.div(collected).toNumber()) * 10000) / 10000;
  }
  return {
    report: "refunds",
    period: periodJson(period),
    filters: { status: status ?? null },
    totals: {
      refunds: refunds.length,
      createdInPeriod: createdInPeriod.length,
      processedInPeriod: currencyMapJson(processedTotals),
      refundRate,
    },
    byStatus,
    amountsByStatus: Object.fromEntries(
      [...amountsByStatus.entries()].map(([s, m]) => [s, currencyMapJson(m)]),
    ),
    series: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, refunds: v.refunds, amounts: currencyMapJson(v.amount) })),
  };
}

// ---------------------------------------------------------------------------
// Transactions — one ledger across payments, refunds and expenses.
// ---------------------------------------------------------------------------

const TRANSACTION_TYPES = ["PAYMENT", "REFUND", "EXPENSE"] as const;

export async function transactionsReport(query: Record<string, unknown>, period: ReportPeriod) {
  const type = enumParam(query, "type", TRANSACTION_TYPES);
  const rawLimit = Number(query.limit ?? 100);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 100;
  const want = (t: (typeof TRANSACTION_TYPES)[number]) => type === undefined || type === t;
  const [payments, refunds, expenses] = await Promise.all([
    want("PAYMENT")
      ? prisma.payment.findMany({
          where: { createdAt: periodDateFilter(period) },
          select: {
            id: true, amount: true, currency: true, status: true, provider: true,
            createdAt: true, booking: { select: { reference: true } },
          },
        })
      : Promise.resolve([] as never[]),
    want("REFUND")
      ? prisma.refund.findMany({
          where: { createdAt: periodDateFilter(period) },
          select: {
            id: true, amount: true, currency: true, status: true, reason: true,
            createdAt: true, booking: { select: { reference: true } },
          },
        })
      : Promise.resolve([] as never[]),
    want("EXPENSE")
      ? prisma.expense.findMany({
          where: { date: periodDateFilter(period) },
          select: { id: true, amount: true, currency: true, category: true, note: true, date: true },
        })
      : Promise.resolve([] as never[]),
  ]);

  interface Txn {
    type: string; id: string; date: Date; currency: string; status: string;
    direction: "IN" | "OUT"; amount: Prisma.Decimal; description: string;
    countsTowardTotals: boolean;
  }
  const txns: Txn[] = [];
  for (const p of payments as { id: string; amount: Prisma.Decimal; currency: string; status: string; provider: string | null; createdAt: Date; booking: { reference: string } }[]) {
    if (!inPeriod(p.createdAt, period)) continue;
    txns.push({
      type: "PAYMENT", id: p.id, date: p.createdAt, currency: p.currency, status: p.status,
      direction: "IN", amount: p.amount,
      description: `Payment for booking ${p.booking.reference} (${p.provider ?? "STUB"})`,
      // Only money that actually arrived counts as inflow.
      countsTowardTotals: p.status === "PAID" || p.status === "REFUNDED",
    });
  }
  for (const r of refunds as { id: string; amount: Prisma.Decimal; currency: string; status: string; reason: string; createdAt: Date; booking: { reference: string } }[]) {
    if (!inPeriod(r.createdAt, period)) continue;
    txns.push({
      type: "REFUND", id: r.id, date: r.createdAt, currency: r.currency, status: r.status,
      direction: "OUT", amount: r.amount,
      description: `Refund for booking ${r.booking.reference}: ${r.reason}`,
      // Only refunds the gateway actually settled count as outflow.
      countsTowardTotals: r.status === "PROCESSED",
    });
  }
  for (const e of expenses as { id: string; amount: Prisma.Decimal; currency: string; category: string; note: string | null; date: Date }[]) {
    if (!inPeriod(e.date, period)) continue;
    txns.push({
      type: "EXPENSE", id: e.id, date: e.date, currency: e.currency, status: "RECORDED",
      direction: "OUT", amount: e.amount,
      description: e.note ? `${e.category}: ${e.note}` : e.category,
      countsTowardTotals: true,
    });
  }
  txns.sort((a, b) => b.date.getTime() - a.date.getTime());

  const inflow = new Map<string, Prisma.Decimal>();
  const outflow = new Map<string, Prisma.Decimal>();
  for (const t of txns) {
    if (!t.countsTowardTotals) continue;
    const m = t.direction === "IN" ? inflow : outflow;
    m.set(t.currency, (m.get(t.currency) ?? ZERO).plus(t.amount));
  }
  const totals: Record<string, { inflow: string; outflow: string; net: string }> = {};
  for (const c of new Set([...inflow.keys(), ...outflow.keys()])) {
    const i = inflow.get(c) ?? ZERO;
    const o = outflow.get(c) ?? ZERO;
    totals[c] = { inflow: moneyStr(i), outflow: moneyStr(o), net: moneyStr(i.minus(o)) };
  }
  return {
    report: "transactions",
    period: periodJson(period),
    filters: { type: type ?? null },
    totals,
    count: txns.length,
    rows: txns.slice(0, limit).map((t) => ({
      type: t.type,
      id: t.id,
      date: t.date.toISOString(),
      currency: t.currency,
      status: t.status,
      direction: t.direction,
      amount: moneyStr(t.amount),
      signedAmount: moneyStr(t.direction === "IN" ? t.amount : t.amount.negated()),
      description: t.description,
    })),
  };
}

// Dispatch table used by the routes in src/app.ts and by the export
// renderer (src/reportExport.ts), so JSON and exports can never drift
// onto different numbers.
export const REPORT_BUILDERS: Record<ReportName, (query: Record<string, unknown>, period: ReportPeriod) => Promise<unknown>> = {
  revenue: revenueReport,
  bookings: bookingsReport,
  passengers: passengersReport,
  flights: flightsReport,
  routes: routesReport,
  "aircraft-utilization": aircraftUtilizationReport,
  employees: employeesReport,
  refunds: refundsReport,
  transactions: transactionsReport,
};

export function isReportName(name: string): name is ReportName {
  return (REPORT_NAMES as readonly string[]).includes(name);
}
