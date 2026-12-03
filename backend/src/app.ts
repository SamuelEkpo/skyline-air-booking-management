import express, { Request, Response } from "express";
import cors from "cors";
import { prisma } from "./prisma";
import { generateBookingReference } from "./utils/reference";

export const app = express();
app.use(cors());
app.use(express.json());

function error(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

function money(n: number): string {
  return n.toFixed(2);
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
    totalSeats: f.totalSeats,
    availableSeats: f.availableSeats,
    status: f.status,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bookingJson(b: any) {
  return {
    reference: b.reference,
    status: b.status,
    seats: b.seats,
    totalAmount: money(b.totalAmount),
    currency: b.currency,
    passenger: {
      firstName: b.user.firstName,
      lastName: b.user.lastName,
      email: b.user.email,
    },
    flight: flightJson(b.flight),
    createdAt: b.createdAt.toISOString(),
  };
}

app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", service: "skyline-air-backend" });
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

app.post("/api/bookings", async (req: Request, res: Response) => {
  const { flightId, seats, passenger } = req.body ?? {};
  if (
    !flightId ||
    !Number.isInteger(seats) ||
    seats < 1 ||
    !passenger?.firstName ||
    !passenger?.lastName ||
    !passenger?.email ||
    typeof passenger.email !== "string" ||
    !passenger.email.includes("@")
  ) {
    return error(res, 400, "VALIDATION_ERROR", "flightId, a positive integer seats, and passenger firstName, lastName and a valid email are required.");
  }

  const flight = await prisma.flight.findUnique({ where: { id: flightId } });
  if (!flight) return error(res, 404, "FLIGHT_NOT_FOUND", "No flight exists with that id.");
  if (flight.status === "CANCELLED") return error(res, 409, "FLIGHT_NOT_BOOKABLE", "This flight is cancelled and cannot be booked.");
  if (flight.availableSeats < seats) return error(res, 409, "INSUFFICIENT_SEATS", "This flight does not have enough available seats.");

  const user = await prisma.user.upsert({
    where: { email: passenger.email },
    update: { firstName: passenger.firstName, lastName: passenger.lastName, phone: passenger.phone ?? undefined },
    create: {
      firstName: passenger.firstName,
      lastName: passenger.lastName,
      email: passenger.email,
      phone: passenger.phone ?? null,
    },
  });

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
    return tx.booking.create({
      data: {
        reference,
        userId: user.id,
        flightId,
        seats,
        totalAmount: fresh.price * seats,
        currency: fresh.currency,
        status: "CONFIRMED",
      },
      include: { user: true, flight: true },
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
    include: { user: true, flight: true },
  });
  if (!booking) return error(res, 404, "BOOKING_NOT_FOUND", "No booking exists with that reference.");
  return res.json(bookingJson(booking));
});

app.post("/api/bookings/:reference/cancel", async (req: Request, res: Response) => {
  const booking = await prisma.booking.findUnique({
    where: { reference: req.params.reference },
    include: { user: true, flight: true },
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
    return tx.booking.update({
      where: { id: booking.id },
      data: { status: "CANCELLED" },
      include: { user: true, flight: true },
    });
  });

  return res.json(bookingJson(updated));
});
