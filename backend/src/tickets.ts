// Phase 5 — ticketing & boarding passes (spec Modules E + F,
// roadmap §5 Phase 5).
//
// Ticket: one per BookingPassenger, issued in the booking transaction.
// The displayed content is derived from the booking/flight/passenger
// rows at read time (ticketJson below); the row itself stores only the
// unique ticket number, the fare snapshot and the lifecycle status.
//
// VALIDITY (spec Module E: "Tickets valid only after payment +
// confirmation conditions are satisfied"): a ticket reports
// validForTravel=true only when its booking is CONFIRMED/CHECKED_IN
// *and* the booking's payment is PAID. Phase 6 makes PAID reachable —
// but only through a verified provider event (src/payments.ts) — so a
// ticket flips to valid exactly when real (or sandbox-verified) money
// lands, and honestly reports validForTravel=false until then.
//
// BoardingPass QR: the QR code encodes a signed token (HS256, the
// app's JWT secret) carrying the ticket number, booking reference and
// boarding-pass id. Staff verification checks the signature AND the
// BoardingPass row, and sets boardedAt exactly once — so a copied QR
// image cannot be boarded twice, and a forged payload fails the
// signature check. The QR images themselves are rendered with the
// `qrcode` library (real, scannable codes — the Phase 3 decorative
// SVG is gone).
import { randomInt } from "crypto";
import jwt from "jsonwebtoken";
import QRCode from "qrcode";
import PDFDocument from "pdfkit";
import { prisma, TX_OPTIONS } from "./prisma";
import { JWT_SECRET } from "./auth";

// ---------------------------------------------------------------------------
// Ticket numbers: TKT- + 8 uppercase alphanumeric characters, retried
// against the unique constraint by the callers that create rows.
// ---------------------------------------------------------------------------

const TICKET_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export function generateTicketNumber(): string {
  let suffix = "";
  for (let i = 0; i < 8; i++) {
    suffix += TICKET_CHARS[randomInt(TICKET_CHARS.length)];
  }
  return `TKT-${suffix}`;
}

// ---------------------------------------------------------------------------
// Check-in window (roadmap §5 Phase 5 item 4): the production window
// replacing the Phase 3 demo window. Check-in opens
// CHECKIN_OPEN_HOURS_BEFORE_DEPARTURE hours before departure
// (default 48) and closes CHECKIN_CLOSE_MINUTES_BEFORE_DEPARTURE
// minutes before departure (default 60). Both are env-tunable for
// operations; the values in force are reported by the API so clients
// never have to guess.
// ---------------------------------------------------------------------------

function intEnv(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
}

export const CHECKIN_OPEN_HOURS = intEnv("CHECKIN_OPEN_HOURS_BEFORE_DEPARTURE", 48);
export const CHECKIN_CLOSE_MINUTES = intEnv("CHECKIN_CLOSE_MINUTES_BEFORE_DEPARTURE", 60);

export type CheckinWindowState = "NOT_OPEN" | "OPEN" | "CLOSED";

export function checkinWindow(departureAt: Date, now = new Date()) {
  const opensAt = new Date(departureAt.getTime() - CHECKIN_OPEN_HOURS * 60 * 60000);
  const closesAt = new Date(departureAt.getTime() - CHECKIN_CLOSE_MINUTES * 60000);
  const state: CheckinWindowState =
    now.getTime() < opensAt.getTime() ? "NOT_OPEN" : now.getTime() > closesAt.getTime() ? "CLOSED" : "OPEN";
  return { opensAt, closesAt, state };
}

export function checkinWindowJson(departureAt: Date, now = new Date()) {
  const w = checkinWindow(departureAt, now);
  return {
    opensAt: w.opensAt.toISOString(),
    closesAt: w.closesAt.toISOString(),
    open: w.state === "OPEN",
    state: w.state,
  };
}

// ---------------------------------------------------------------------------
// QR payloads: signed boarding-pass verification tokens.
// ---------------------------------------------------------------------------

export interface QrPayload {
  typ: "BOARDING_PASS";
  ticketNumber: string;
  reference: string;
  boardingPassId: string;
  flightId: string;
}

export function signQrPayload(payload: QrPayload, flightArrivalAt: Date): string {
  // The token outlives the flight by a day (late arrivals, staff
  // reconciliation) and is useless after that: verification also
  // checks the BoardingPass row, whose boardedAt can only be set once.
  const expiresInSeconds = Math.max(
    Math.floor((flightArrivalAt.getTime() + 24 * 60 * 60000 - Date.now()) / 1000),
    3600,
  );
  return jwt.sign({ ...payload }, JWT_SECRET, { expiresIn: expiresInSeconds });
}

export function verifyQrPayload(token: string): QrPayload | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as Partial<QrPayload>;
    if (
      decoded.typ !== "BOARDING_PASS" ||
      typeof decoded.ticketNumber !== "string" ||
      typeof decoded.reference !== "string" ||
      typeof decoded.boardingPassId !== "string" ||
      typeof decoded.flightId !== "string"
    ) {
      return null;
    }
    return decoded as QrPayload;
  } catch {
    return null;
  }
}

export async function qrPngBuffer(payload: string): Promise<Buffer> {
  return QRCode.toBuffer(payload, { type: "png", width: 360, margin: 2 });
}

export async function qrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, { width: 360, margin: 2 });
}

// ---------------------------------------------------------------------------
// JSON shapes. `money` is passed in from app.ts so formatting stays in
// exactly one place (amounts are strings in this API).
// ---------------------------------------------------------------------------

type MoneyFn = (n: number) => string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ticketPaymentState(booking: any) {
  const payment = booking?.payments?.[0] ?? null;
  return {
    status: payment?.status ?? null,
    provider: payment?.provider ?? null,
    collected: payment?.status === "PAID",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ticketJson(ticket: any, booking: any, money: MoneyFn) {
  const passenger = (booking.passengers ?? []).find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (p: any) => p.id === ticket.bookingPassengerId,
  );
  const payment = ticketPaymentState(booking);
  const bookingConfirmed = booking.status === "CONFIRMED" || booking.status === "CHECKED_IN";
  const validForTravel = ticket.status === "ISSUED" && bookingConfirmed && payment.collected;
  return {
    ticketNumber: ticket.ticketNumber,
    status: ticket.status,
    issuedAt: ticket.issuedAt.toISOString(),
    voidedAt: ticket.voidedAt ? ticket.voidedAt.toISOString() : null,
    bookingReference: booking.reference,
    bookingStatus: booking.status,
    passenger: passenger
      ? {
          id: passenger.id,
          firstName: passenger.firstName,
          lastName: passenger.lastName,
          type: passenger.type,
        }
      : null,
    fareClass: passenger?.fareClass ?? booking.fareClass,
    seat: passenger?.seat ?? null,
    fare: {
      amount: money(ticket.fareAmount),
      currency: ticket.currency,
    },
    flight: {
      flightNumber: booking.flight.flightNumber,
      airline: booking.flight.airline,
      origin: booking.flight.origin,
      destination: booking.flight.destination,
      departureAt: booking.flight.departureAt.toISOString(),
      arrivalAt: booking.flight.arrivalAt.toISOString(),
    },
    payment,
    // Spec Module E validity rule, evaluated honestly from the live
    // payment state: unpaid tickets say so, in the ticket itself.
    validForTravel,
    validityNote: validForTravel
      ? "Paid and confirmed — valid for travel."
      : ticket.status === "VOID"
        ? "This ticket was voided when its booking was cancelled."
        : "Not yet valid for travel: payment has not been collected. The ticket becomes valid once payment is confirmed.",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function boardingPassJson(pass: any, ticket: any, booking: any) {
  const passenger = (booking.passengers ?? []).find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (p: any) => p.id === pass.bookingPassengerId,
  );
  return {
    id: pass.id,
    ticketNumber: ticket?.ticketNumber ?? null,
    bookingReference: booking.reference,
    passenger: passenger
      ? {
          id: passenger.id,
          firstName: passenger.firstName,
          lastName: passenger.lastName,
          type: passenger.type,
        }
      : null,
    fareClass: passenger?.fareClass ?? booking.fareClass,
    seat: pass.seat,
    gate: pass.gate,
    boardingAt: pass.boardingAt.toISOString(),
    checkedInAt: pass.checkedInAt.toISOString(),
    boardedAt: pass.boardedAt ? pass.boardedAt.toISOString() : null,
    status: pass.boardedAt ? "BOARDED" : "CHECKED_IN",
    flight: {
      flightNumber: booking.flight.flightNumber,
      airline: booking.flight.airline,
      origin: booking.flight.origin,
      destination: booking.flight.destination,
      departureAt: booking.flight.departureAt.toISOString(),
      arrivalAt: booking.flight.arrivalAt.toISOString(),
    },
    // The exact string the QR code encodes; staff verification accepts
    // this payload (or ticketNumber + reference instead).
    qrPayload: pass.qrPayload,
  };
}

// ---------------------------------------------------------------------------
// Ticket issuance. Called inside the booking-creation transaction so a
// confirmed booking and its tickets exist atomically, and lazily by
// the ticket read paths for bookings created before Phase 5 (which
// have passenger rows but no tickets).
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

export async function createTicketsForPassengers(
  tx: Tx,
  booking: { id: string; currency: string },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  passengers: any[],
): Promise<void> {
  for (const p of passengers) {
    let ticketNumber = generateTicketNumber();
    for (let attempt = 0; attempt < 10; attempt++) {
      const clash = await tx.ticket.findUnique({ where: { ticketNumber } });
      if (!clash) break;
      ticketNumber = generateTicketNumber();
    }
    await tx.ticket.create({
      data: {
        ticketNumber,
        bookingId: booking.id,
        bookingPassengerId: p.id,
        fareAmount: p.fareAmount,
        currency: booking.currency,
      },
    });
  }
}

// Ensure every traveller on a non-cancelled booking holds a ticket.
// Idempotent; safe under the bookingPassengerId unique constraint.
// Returns the booking's tickets (created ones included).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function ensureTickets(booking: any) {
  const existing = await prisma.ticket.findMany({ where: { bookingId: booking.id } });
  if (booking.status === "CANCELLED") return existing;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const covered = new Set(existing.map((t: any) => t.bookingPassengerId));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const missing = (booking.passengers ?? []).filter((p: any) => !covered.has(p.id));
  if (missing.length === 0) return existing;
  await prisma.$transaction(async (tx) => {
    await createTicketsForPassengers(tx, booking, missing);
  }, TX_OPTIONS).catch((e: Error & { code?: string }) => {
    if (e.code === "P2002") return; // a concurrent read issued them first
    // Containment (2026-12-05): this runs inside READ paths, so a
    // failed issuance transaction (e.g. a P2028 timeout) must degrade
    // to returning the tickets that exist — never a rethrow, which
    // Express 4 would turn into a process-killing unhandled
    // rejection. The next read retries issuance (it is idempotent).
    console.error("ensureTickets transaction failed:", e);
  });
  return prisma.ticket.findMany({ where: { bookingId: booking.id } });
}

// ---------------------------------------------------------------------------
// PDF e-ticket (pdfkit). Generated on demand from the same derived
// content ticketJson serves; nothing is stored. When the traveller
// has checked in, the boarding-pass QR is embedded on the ticket too.
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function buildTicketPdf(ticket: any, booking: any, money: MoneyFn): Promise<Buffer> {
  const t = ticketJson(ticket, booking, money);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pass = (booking.passengers ?? []).find((p: any) => p.id === ticket.bookingPassengerId)?.boardingPass ?? null;

  const doc = new PDFDocument({ size: "A4", margin: 48 });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
  });

  doc.fontSize(22).text("Skyline Air — E-Ticket", { align: "left" });
  doc.fontSize(11).fillColor("#555555").text("Electronic ticket — issued by the Skyline Air booking system.");
  doc.fillColor("#000000").moveDown();

  const row = (label: string, value: string) => {
    doc.fontSize(11).text(`${label}: ${value}`);
  };
  row("Ticket number", t.ticketNumber);
  row("Booking reference", t.bookingReference);
  row("Ticket status", t.status);
  row("Passenger", t.passenger ? `${t.passenger.firstName} ${t.passenger.lastName} (${t.passenger.type})` : "—");
  row("Flight", `${t.flight.airline} ${t.flight.flightNumber}`);
  row("Route", `${t.flight.origin} → ${t.flight.destination}`);
  row("Departure", t.flight.departureAt);
  row("Arrival", t.flight.arrivalAt);
  row("Class", t.fareClass);
  row("Seat", t.seat ?? "Assigned at check-in");
  row("Fare", `${t.fare.amount} ${t.fare.currency}`);
  doc.moveDown();
  row("Payment status", t.payment.status ?? "—");
  row("Payment provider", t.payment.provider ?? "—");
  row("Payment collected", t.payment.collected ? "Yes" : "No");
  doc.moveDown();
  doc.fontSize(11).text(`Validity: ${t.validityNote}`);

  if (pass) {
    doc.moveDown();
    doc.fontSize(14).text("Boarding pass");
    doc.fontSize(11).text(`Seat: ${pass.seat ?? "Lap infant"}   Gate: ${pass.gate}`);
    doc.text(`Boarding time: ${pass.boardingAt.toISOString()}`);
    const png = await qrPngBuffer(pass.qrPayload);
    doc.moveDown();
    doc.image(png, { width: 160 });
    doc.fontSize(9).fillColor("#555555").text("Present this QR code at the gate. It is verified against the booking record when scanned.");
  }

  doc.end();
  return done;
}
