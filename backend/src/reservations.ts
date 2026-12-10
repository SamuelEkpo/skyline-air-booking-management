// Phase 4 (reservation engine) — domain constants and helpers for
// Modules C (bookings) and F (check-in seat use): cabin/fare classes,
// passenger types, fare policy, the seat map, class inventory,
// duplicate-booking detection and fare computation.
//
// FARE POLICY — read this before touching the numbers.
// The master specification names cabin classes and passenger types
// (adults / children / infants) but defines NO percentages or
// multipliers. The values below are therefore Skyline Air's own
// configured fare policy, kept in exactly one place (this file) so
// they can be changed as a commercial decision without hunting through
// the codebase. They are a business policy, not an aviation regulation
// or an industry mandate, and the API exposes them verbatim
// (GET /api/flights/:id/seats returns the policy) so nothing about
// pricing is hidden from the caller:
//   - Class fares are multipliers of the flight's base (economy) fare.
//   - A child pays 75% of the class fare and occupies a seat.
//   - An infant pays 10% of the class fare and occupies NO seat
//     (travels on an adult's lap); at most one infant per adult.
// Per-traveller fares are rounded to 2 decimal places (the API's money
// precision) and a booking's total is the sum of its travellers' fares.

import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

export const FARE_CLASSES = ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"] as const;
export type FareClass = (typeof FARE_CLASSES)[number];

export function isFareClass(v: unknown): v is FareClass {
  return typeof v === "string" && (FARE_CLASSES as readonly string[]).includes(v);
}

// Class fare = flight base price × multiplier.
export const FARE_CLASS_MULTIPLIERS: Record<FareClass, number> = {
  ECONOMY: 1,
  PREMIUM_ECONOMY: 1.4,
  BUSINESS: 2.2,
  FIRST: 3.5,
};

// Cabin layout policy: the share of a flight's total seats allocated
// to each class, front to back in FARE_CLASSES order reversed (FIRST
// at the front). Capacities are derived deterministically from
// totalSeats (see classCapacities), so every flight — seeded or
// created through the admin API — has the same documented layout.
export const FARE_CLASS_LAYOUT_SHARES: Record<FareClass, number> = {
  FIRST: 0.04,
  BUSINESS: 0.12,
  PREMIUM_ECONOMY: 0.16,
  ECONOMY: 0.68, // remainder — computed as total minus the other three
};

export const PASSENGER_TYPES = ["ADULT", "CHILD", "INFANT"] as const;
export type PassengerType = (typeof PASSENGER_TYPES)[number];

export function isPassengerType(v: unknown): v is PassengerType {
  return typeof v === "string" && (PASSENGER_TYPES as readonly string[]).includes(v);
}

// Fare multiplier per passenger type, applied to the class fare.
export const PASSENGER_TYPE_MULTIPLIERS: Record<PassengerType, number> = {
  ADULT: 1,
  CHILD: 0.75,
  INFANT: 0.1,
};

// Whether the passenger type occupies a seat (infants do not).
export const PASSENGER_TYPE_USES_SEAT: Record<PassengerType, boolean> = {
  ADULT: true,
  CHILD: true,
  INFANT: false,
};

export const MAX_PASSENGERS_PER_BOOKING = 9;

export function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

// The fare for one traveller: base flight price × class multiplier ×
// passenger-type multiplier, rounded to the API's money precision.
export function fareFor(basePrice: number, fareClass: FareClass, type: PassengerType): number {
  return roundMoney(basePrice * FARE_CLASS_MULTIPLIERS[fareClass] * PASSENGER_TYPE_MULTIPLIERS[type]);
}

// ---------------------------------------------------------------------------
// Seat geometry. The cabin is rows of six seats (A–F), the same layout
// the Phase 3 check-in assignment used (seatLabel below is that exact
// function, moved here). Classes occupy contiguous zones from the
// front of the cabin in the order FIRST, BUSINESS, PREMIUM_ECONOMY,
// ECONOMY. A seat's class is a pure function of its index and the
// flight's total seats, so the seat map needs no stored layout.
// ---------------------------------------------------------------------------

export const SEATS_PER_ROW = 6;
const SEAT_LETTERS = "ABCDEF";

export function seatLabel(index: number): string {
  const row = Math.floor(index / SEATS_PER_ROW) + 1;
  return `${row}${SEAT_LETTERS[index % SEATS_PER_ROW]}`;
}

// Inverse of seatLabel; null for anything that is not a well-formed
// label ("1A".."99F" shape — range is validated against the flight).
export function seatIndex(label: unknown): number | null {
  if (typeof label !== "string") return null;
  const m = /^(\d{1,2})([A-F])$/.exec(label.trim().toUpperCase());
  if (!m) return null;
  const row = Number(m[1]);
  if (row < 1) return null;
  return (row - 1) * SEATS_PER_ROW + SEAT_LETTERS.indexOf(m[2]);
}

export function normalizeSeatLabel(label: unknown): string | null {
  const idx = seatIndex(label);
  return idx === null ? null : seatLabel(idx);
}

// Per-class seat capacities for a flight, derived from totalSeats and
// the layout shares above. The three front classes are rounded from
// their shares; ECONOMY takes the remainder so capacities always sum
// exactly to totalSeats.
export function classCapacities(totalSeats: number): Record<FareClass, number> {
  const first = Math.round(totalSeats * FARE_CLASS_LAYOUT_SHARES.FIRST);
  const business = Math.round(totalSeats * FARE_CLASS_LAYOUT_SHARES.BUSINESS);
  const premium = Math.round(totalSeats * FARE_CLASS_LAYOUT_SHARES.PREMIUM_ECONOMY);
  return {
    FIRST: first,
    BUSINESS: business,
    PREMIUM_ECONOMY: premium,
    ECONOMY: totalSeats - first - business - premium,
  };
}

// The seat-index range [start, end) each class occupies, front to back.
export function classSeatRange(totalSeats: number, fareClass: FareClass): { start: number; end: number } {
  const caps = classCapacities(totalSeats);
  const order: FareClass[] = ["FIRST", "BUSINESS", "PREMIUM_ECONOMY", "ECONOMY"];
  let start = 0;
  for (const c of order) {
    if (c === fareClass) return { start, end: start + caps[c] };
    start += caps[c];
  }
  return { start, end: start }; // unreachable — fareClass is one of order
}

export function classForSeatIndex(totalSeats: number, index: number): FareClass | null {
  if (index < 0 || index >= totalSeats) return null;
  for (const c of ["FIRST", "BUSINESS", "PREMIUM_ECONOMY", "ECONOMY"] as FareClass[]) {
    const r = classSeatRange(totalSeats, c);
    if (index >= r.start && index < r.end) return c;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Class inventory. Sold seats per class are accounted from Booking rows
// (fareClass + seats) over non-cancelled bookings — the same ledger
// the flight's availableSeats counter mirrors globally — so bookings
// made before Phase 4 (all ECONOMY) count correctly with no backfill.
// ---------------------------------------------------------------------------

export interface FareClassInfo {
  fareClass: FareClass;
  price: string; // class fare for one ADULT, money-formatted by the caller-injected formatter
  capacity: number;
  available: number;
}

// Flight rows carry Decimal prices on PostgreSQL (Phase 6); helpers
// that only need the numeric fare accept either shape and convert.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FlightLike = { id: string; price: number | Prisma.Decimal; totalSeats: number; availableSeats: number };

// Seats sold per class on one flight (non-cancelled bookings).
export async function classSoldMap(flightId: string): Promise<Record<FareClass, number>> {
  const groups = await prisma.booking.groupBy({
    by: ["fareClass"],
    where: { flightId, status: { not: "CANCELLED" } },
    _sum: { seats: true },
  });
  const sold: Record<FareClass, number> = { ECONOMY: 0, PREMIUM_ECONOMY: 0, BUSINESS: 0, FIRST: 0 };
  for (const g of groups) {
    if (isFareClass(g.fareClass)) sold[g.fareClass] += g._sum.seats ?? 0;
  }
  return sold;
}

// Fare-class availability for one flight: per class, the adult fare,
// the class capacity and how many seats remain in that class (never
// more than the flight's overall remaining seats).
export async function fareClassesForFlight(
  flight: FlightLike,
  money: (n: number) => string,
): Promise<FareClassInfo[]> {
  const sold = await classSoldMap(flight.id);
  const caps = classCapacities(flight.totalSeats);
  return FARE_CLASSES.map((fareClass) => ({
    fareClass,
    price: money(fareFor(Number(flight.price), fareClass, "ADULT")),
    capacity: caps[fareClass],
    available: Math.max(0, Math.min(caps[fareClass] - sold[fareClass], flight.availableSeats)),
  }));
}

// Batch variant for search results / admin lists: one grouped query for
// many flights instead of one per flight.
export async function fareClassesForFlights(
  flights: FlightLike[],
  money: (n: number) => string,
): Promise<Map<string, FareClassInfo[]>> {
  const out = new Map<string, FareClassInfo[]>();
  if (flights.length === 0) return out;
  const groups = await prisma.booking.groupBy({
    by: ["flightId", "fareClass"],
    where: { flightId: { in: flights.map((f) => f.id) }, status: { not: "CANCELLED" } },
    _sum: { seats: true },
  });
  const soldByFlight = new Map<string, Record<FareClass, number>>();
  for (const g of groups) {
    if (!isFareClass(g.fareClass)) continue;
    const rec = soldByFlight.get(g.flightId) ?? { ECONOMY: 0, PREMIUM_ECONOMY: 0, BUSINESS: 0, FIRST: 0 };
    rec[g.fareClass] += g._sum.seats ?? 0;
    soldByFlight.set(g.flightId, rec);
  }
  for (const f of flights) {
    const sold = soldByFlight.get(f.id) ?? { ECONOMY: 0, PREMIUM_ECONOMY: 0, BUSINESS: 0, FIRST: 0 };
    const caps = classCapacities(f.totalSeats);
    out.set(
      f.id,
      FARE_CLASSES.map((fareClass) => ({
        fareClass,
        price: money(fareFor(Number(f.price), fareClass, "ADULT")),
        capacity: caps[fareClass],
        available: Math.max(0, Math.min(caps[fareClass] - sold[fareClass], f.availableSeats)),
      })),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Seat map. Every seat on the flight with its class and whether it is
// currently held. A seat is TAKEN when an active (non-cancelled)
// booking holds a SeatReservation for it, or a checked-in legacy
// booking (no traveller rows — pre-Phase-4 shape) carries it as its
// check-in seat. Reservations are always read through their booking's
// status so a released/cancelled hold never blocks a seat.
// ---------------------------------------------------------------------------

export async function takenSeats(flightId: string): Promise<Set<string>> {
  const [reservations, legacyCheckedIn] = await Promise.all([
    prisma.seatReservation.findMany({
      where: { flightId, booking: { status: { not: "CANCELLED" } } },
      select: { seat: true },
    }),
    prisma.booking.findMany({
      where: { flightId, status: "CHECKED_IN", seat: { not: null }, passengers: { none: {} } },
      select: { seat: true },
    }),
  ]);
  const taken = new Set<string>(reservations.map((r) => r.seat));
  for (const b of legacyCheckedIn) if (b.seat) taken.add(b.seat);
  return taken;
}

export interface SeatMapEntry {
  seat: string;
  fareClass: FareClass;
  status: "AVAILABLE" | "TAKEN";
}

export async function seatMapForFlight(flight: FlightLike): Promise<SeatMapEntry[]> {
  const taken = await takenSeats(flight.id);
  const entries: SeatMapEntry[] = [];
  for (let i = 0; i < flight.totalSeats; i++) {
    const label = seatLabel(i);
    entries.push({
      seat: label,
      fareClass: classForSeatIndex(flight.totalSeats, i)!,
      status: taken.has(label) ? "TAKEN" : "AVAILABLE",
    });
  }
  return entries;
}

// The fare policy, exposed verbatim by the seat-map endpoint.
export function farePolicyJson() {
  return {
    classMultipliers: FARE_CLASS_MULTIPLIERS,
    passengerTypeMultipliers: PASSENGER_TYPE_MULTIPLIERS,
    passengerTypeUsesSeat: PASSENGER_TYPE_USES_SEAT,
    layoutShares: FARE_CLASS_LAYOUT_SHARES,
    maxInfantsPerAdult: 1,
    note:
      "Skyline Air's configured fare policy (backend/src/reservations.ts). The master specification names classes and passenger types but sets no percentages; these values are a commercial policy decision, not a regulation.",
  };
}

// ---------------------------------------------------------------------------
// Duplicate-booking detection (spec Module C: "prevent duplicates").
// A new booking duplicates an existing one when the SAME booker (by
// email) already holds an ACTIVE booking on the SAME flight that
// includes a traveller with the SAME full name (case-insensitive).
// Detection is a hard stop unless the caller explicitly confirms the
// duplicate is intended (allowDuplicate) — two different people who
// happen to share a name, or the same person booking for namesakes,
// are legitimate, so the rule keys on booker + traveller together.
// ---------------------------------------------------------------------------

export interface TravellerInput {
  firstName: string;
  lastName: string;
  type: PassengerType;
  seat?: string | null;
  // E-ticket spec (2026-12-10): optional, stored only when supplied.
  gender?: string | null;
  nationality?: string | null;
  passportNumber?: string | null;
  frequentFlyerNumber?: string | null;
  specialAssistance?: string | null;
}

const fullName = (first: string, last: string) => `${first.trim().toLowerCase()} ${last.trim().toLowerCase()}`;

export async function findDuplicateBooking(opts: {
  flightId: string;
  bookerEmail: string;
  travellers: { firstName: string; lastName: string }[];
  excludeBookingId?: string;
}): Promise<{ reference: string } | null> {
  const names = new Set(opts.travellers.map((t) => fullName(t.firstName, t.lastName)));
  const candidates = await prisma.booking.findMany({
    where: {
      flightId: opts.flightId,
      status: { not: "CANCELLED" },
      user: { email: opts.bookerEmail },
      ...(opts.excludeBookingId ? { id: { not: opts.excludeBookingId } } : {}),
    },
    include: { passengers: true, user: true },
  });
  for (const b of candidates) {
    // Traveller names come from BookingPassenger rows; a legacy booking
    // with no rows is represented by its lead (the booker) alone.
    const existingNames =
      b.passengers.length > 0
        ? b.passengers.map((p) => fullName(p.firstName, p.lastName))
        : [fullName(b.user.firstName, b.user.lastName)];
    if (existingNames.some((n) => names.has(n))) return { reference: b.reference };
  }
  return null;
}

// Validate + normalise the travellers list of a booking request.
// Returns either an error message or the normalised travellers with
// their seat labels validated against the flight's seat map zones.
// Seat *availability* is NOT checked here — that happens inside the
// booking transaction (unique constraint + re-check).
export function validateTravellers(
  raw: unknown,
  flight: FlightLike,
  fareClass: FareClass,
): { travellers: TravellerInput[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { error: "passengers must be a non-empty array of travellers." };
  }
  if (raw.length > MAX_PASSENGERS_PER_BOOKING) {
    return { error: `A booking may include at most ${MAX_PASSENGERS_PER_BOOKING} passengers.` };
  }
  const travellers: TravellerInput[] = [];
  const seenSeats = new Set<string>();
  let adults = 0;
  let infants = 0;
  for (const entry of raw) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = entry as any;
    if (
      !t || typeof t.firstName !== "string" || t.firstName.trim().length === 0 ||
      typeof t.lastName !== "string" || t.lastName.trim().length === 0 ||
      !isPassengerType(t.type)
    ) {
      return { error: "Each passenger needs a firstName, lastName and a type of ADULT, CHILD or INFANT." };
    }
    if (t.type === "ADULT") adults++;
    if (t.type === "INFANT") infants++;
    let seat: string | null = null;
    if (t.seat !== undefined && t.seat !== null) {
      if (t.type === "INFANT") {
        return { error: "Infants travel on an adult's lap and cannot hold a seat." };
      }
      const idx = seatIndex(t.seat);
      if (idx === null || idx >= flight.totalSeats) {
        return { error: `Seat ${String(t.seat)} does not exist on this flight.` };
      }
      if (classForSeatIndex(flight.totalSeats, idx) !== fareClass) {
        return { error: `Seat ${seatLabel(idx)} is not in the ${fareClass} cabin.` };
      }
      seat = seatLabel(idx);
      if (seenSeats.has(seat)) return { error: `Seat ${seat} was selected more than once.` };
      seenSeats.add(seat);
    }
    const opt = (v: unknown, max = 80): string | null =>
      typeof v === "string" && v.trim().length > 0 ? v.trim().slice(0, max) : null;
    travellers.push({
      firstName: t.firstName.trim(),
      lastName: t.lastName.trim(),
      type: t.type,
      seat,
      gender: opt(t.gender, 20),
      nationality: opt(t.nationality, 60),
      passportNumber: opt(t.passportNumber, 30),
      frequentFlyerNumber: opt(t.frequentFlyerNumber, 30),
      specialAssistance: opt(t.specialAssistance, 200),
    });
  }
  if (adults === 0) return { error: "A booking needs at least one adult passenger." };
  if (infants > adults) return { error: "At most one infant may travel per adult." };
  return { travellers };
}

export function seatedCount(travellers: TravellerInput[]): number {
  return travellers.filter((t) => PASSENGER_TYPE_USES_SEAT[t.type]).length;
}

export function totalFare(basePrice: number, fareClass: FareClass, travellers: TravellerInput[]): number {
  return roundMoney(travellers.reduce((s, t) => s + fareFor(basePrice, fareClass, t.type), 0));
}

// ---------------------------------------------------------------------------
// Fare breakdown (e-ticket spec §7, 2026-12-10). Taxes/airport charges
// and the service charge are commercial policy, env-configured:
//   FARE_TAX_PERCENT            % of base fare (default 0)
//   FARE_SERVICE_CHARGE         flat per booking, booking currency (default 0)
// Defaults of zero preserve every pre-existing total exactly; a buyer
// sets real rates and new bookings snapshot the split. The ticket
// prints the snapshot — never a retro-invented breakdown.
// ---------------------------------------------------------------------------
export interface FareBreakdown {
  baseFare: number;
  taxesAndCharges: number;
  serviceCharge: number;
  total: number;
}

export function fareBreakdown(baseFare: number): FareBreakdown {
  const taxPct = Number(process.env.FARE_TAX_PERCENT);
  const svc = Number(process.env.FARE_SERVICE_CHARGE);
  const taxesAndCharges = roundMoney(baseFare * (Number.isFinite(taxPct) && taxPct > 0 ? taxPct / 100 : 0));
  const serviceCharge = roundMoney(Number.isFinite(svc) && svc > 0 ? svc : 0);
  return {
    baseFare: roundMoney(baseFare),
    taxesAndCharges,
    serviceCharge,
    total: roundMoney(baseFare + taxesAndCharges + serviceCharge),
  };
}
