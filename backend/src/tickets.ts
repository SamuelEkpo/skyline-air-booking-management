// Ticketing & boarding passes (spec Modules E + F; e-ticket
// specification, Samuel 2026-12-10).
//
// DOCUMENTS (design judgement, stated for the record): the E-TICKET
// is issued at booking (one per traveller) and is the contract /
// receipt document — passenger, booking, flight, baggage, fare
// breakdown, conditions, verification QR. The BOARDING PASS is a
// separate document issued at check-in — seat, gate, boarding time,
// boarding group, gate QR. The two are generated distinctly below
// and never conflated: an e-ticket alone does not board anyone, and
// a boarding pass is only served once payment + check-in allow it.
//
// VALIDITY: validForTravel only when ticket ISSUED + booking
// CONFIRMED/CHECKED_IN + payment PAID (verified provider event).
//
// VERIFICATION: both QRs encode signed tokens (HS256, app JWT
// secret) validated server-side against the database rows by staff
// endpoints. E-ticket token carries ticketNumber, reference,
// version and verificationId; a booking modification REISSUES the
// ticket (version+1, verificationId rotated), so previously printed
// tickets fail verification. Cancellation voids tickets and deletes
// boarding passes, so cancelled documents fail too. A QR containing
// only plain text would not be verification — these are not that.
import { randomInt, randomUUID } from "crypto";
import jwt from "jsonwebtoken";
import QRCode from "qrcode";
import PDFDocument from "pdfkit";
import { prisma, TX_OPTIONS } from "./prisma";
import { JWT_SECRET } from "./auth";
import { airlineBranding } from "./branding";

// ---------------------------------------------------------------------------
// Ticket numbers
// ---------------------------------------------------------------------------
const TICKET_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export function generateTicketNumber(): string {
  let suffix = "";
  for (let i = 0; i < 8; i++) suffix += TICKET_CHARS[randomInt(TICKET_CHARS.length)];
  return `TKT-${suffix}`;
}

// ---------------------------------------------------------------------------
// Check-in window (env-tunable; reported by the API)
// ---------------------------------------------------------------------------
function intEnv(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
}
export const CHECKIN_OPEN_HOURS = intEnv("CHECKIN_OPEN_HOURS_BEFORE_DEPARTURE", 48);
export const CHECKIN_CLOSE_MINUTES = intEnv("CHECKIN_CLOSE_MINUTES_BEFORE_DEPARTURE", 60);
export const BOARDING_MINUTES_BEFORE = intEnv("BOARDING_MINUTES_BEFORE_DEPARTURE", 40);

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
  return { opensAt: w.opensAt.toISOString(), closesAt: w.closesAt.toISOString(), open: w.state === "OPEN", state: w.state };
}

// ---------------------------------------------------------------------------
// Baggage policy (e-ticket spec §6). Commercial policy in one place,
// like the fare multipliers: Economy follows Samuel's reference
// ticket (1 checked 23kg + 1 carry-on 7kg). Not a regulation.
// ---------------------------------------------------------------------------
export interface BaggageAllowance {
  checkedBags: number;
  checkedKgPerBag: number;
  carryOnBags: number;
  carryOnKg: number;
  summary: string;
  restrictedNotice: string;
}
const RESTRICTED =
  "Restricted items (flammables, lithium batteries in checked baggage, sharp objects in cabin) must not be carried; see airport security notices. Excess baggage is charged at check-in.";
export function baggageFor(fareClass: string, passengerType: string): BaggageAllowance {
  const base: Record<string, [number, number, number, number]> = {
    ECONOMY: [1, 23, 1, 7],
    PREMIUM_ECONOMY: [2, 23, 1, 7],
    BUSINESS: [2, 32, 1, 10],
    FIRST: [3, 32, 1, 10],
  };
  let [checkedBags, checkedKgPerBag, carryOnBags, carryOnKg] = base[fareClass] ?? base.ECONOMY;
  if (passengerType === "INFANT") { checkedBags = 1; checkedKgPerBag = 10; carryOnBags = 0; carryOnKg = 0; }
  const summary =
    `${checkedBags} checked bag${checkedBags === 1 ? "" : "s"} (${checkedKgPerBag}kg each)` +
    (carryOnBags > 0 ? ` + ${carryOnBags} carry-on (${carryOnKg}kg)` : "");
  return { checkedBags, checkedKgPerBag, carryOnBags, carryOnKg, summary, restrictedNotice: RESTRICTED };
}

// Boarding group (spec §5): cabin first, then economy by seat row
// (rear rows board earlier). Deterministic from real seat/class data.
export function boardingGroupFor(fareClass: string, seat: string | null): string {
  if (fareClass === "FIRST" || fareClass === "BUSINESS") return "1";
  if (fareClass === "PREMIUM_ECONOMY") return "2";
  const row = seat ? parseInt(seat, 10) : NaN;
  if (!Number.isFinite(row)) return "5";
  if (row >= 25) return "3";
  if (row >= 15) return "4";
  return "5";
}

export const CLASS_LABELS: Record<string, string> = {
  ECONOMY: "Economy", PREMIUM_ECONOMY: "Premium Economy", BUSINESS: "Business", FIRST: "First Class",
};
export const TYPE_LABELS: Record<string, string> = { ADULT: "Adult", CHILD: "Child", INFANT: "Infant" };

// ---------------------------------------------------------------------------
// Signed QR payloads: boarding pass + e-ticket verification
// ---------------------------------------------------------------------------
export interface QrPayload {
  typ: "BOARDING_PASS";
  ticketNumber: string;
  reference: string;
  boardingPassId: string;
  flightId: string;
}
export function signQrPayload(payload: QrPayload, flightArrivalAt: Date): string {
  const expiresInSeconds = Math.max(
    Math.floor((flightArrivalAt.getTime() + 24 * 60 * 60000 - Date.now()) / 1000), 3600);
  return jwt.sign({ ...payload }, JWT_SECRET, { expiresIn: expiresInSeconds });
}
export function verifyQrPayload(token: string): QrPayload | null {
  try {
    const d = jwt.verify(token, JWT_SECRET) as Partial<QrPayload>;
    if (d.typ !== "BOARDING_PASS" || typeof d.ticketNumber !== "string" ||
        typeof d.reference !== "string" || typeof d.boardingPassId !== "string" ||
        typeof d.flightId !== "string") return null;
    return d as QrPayload;
  } catch { return null; }
}

export interface TicketQrPayload {
  typ: "E_TICKET";
  ticketNumber: string;
  reference: string;
  version: number;
  verificationId: string;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function signTicketQr(ticket: any, booking: any): string {
  const payload: TicketQrPayload = {
    typ: "E_TICKET",
    ticketNumber: ticket.ticketNumber,
    reference: booking.reference,
    version: ticket.version ?? 1,
    verificationId: ticket.verificationId,
  };
  const arrival = new Date(booking.flight.arrivalAt).getTime();
  const expiresInSeconds = Math.max(Math.floor((arrival + 7 * 24 * 60 * 60000 - Date.now()) / 1000), 3600);
  return jwt.sign({ ...payload }, JWT_SECRET, { expiresIn: expiresInSeconds });
}
export function verifyTicketQr(token: string): TicketQrPayload | null {
  try {
    const d = jwt.verify(token, JWT_SECRET) as Partial<TicketQrPayload>;
    if (d.typ !== "E_TICKET" || typeof d.ticketNumber !== "string" ||
        typeof d.reference !== "string" || typeof d.version !== "number" ||
        typeof d.verificationId !== "string") return null;
    return d as TicketQrPayload;
  } catch { return null; }
}

export async function qrPngBuffer(payload: string): Promise<Buffer> {
  return QRCode.toBuffer(payload, { type: "png", width: 360, margin: 2 });
}
export async function qrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, { width: 360, margin: 2 });
}

// ---------------------------------------------------------------------------
// JSON shapes
// ---------------------------------------------------------------------------
type MoneyFn = (n: number) => string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ticketPaymentState(booking: any) {
  const payment = booking?.payments?.[0] ?? null;
  return {
    status: payment?.status ?? null,
    provider: payment?.provider ?? null,
    providerReference: payment?.providerReference ?? null,
    method: payment?.provider ?? null,
    paidAt: payment?.paidAt ? new Date(payment.paidAt).toISOString() : null,
    collected: payment?.status === "PAID",
  };
}

function maskPassport(v: string | null | undefined): string | null {
  if (!v) return null;
  return v.length <= 3 ? "***" : `${"*".repeat(Math.min(v.length - 3, 6))}${v.slice(-3)}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function airportInfo(booking: any, side: "origin" | "destination") {
  const flight = booking.flight;
  const route = flight.route ?? null;
  const airport = route ? (side === "origin" ? route.origin : route.destination) : null;
  return {
    code: side === "origin" ? flight.origin : flight.destination,
    city: airport?.city ?? null,
    name: airport?.name ?? null,
    country: airport?.country ?? null,
    terminal: route ? (side === "origin" ? route.departureTerminal : route.arrivalTerminal) ?? null : null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ticketJson(ticket: any, booking: any, money: MoneyFn) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const passenger = (booking.passengers ?? []).find((p: any) => p.id === ticket.bookingPassengerId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pass = passenger?.boardingPass ?? null;
  const payment = ticketPaymentState(booking);
  const bookingConfirmed = booking.status === "CONFIRMED" || booking.status === "CHECKED_IN";
  const validForTravel = ticket.status === "ISSUED" && bookingConfirmed && payment.collected;
  const fareClass = passenger?.fareClass ?? booking.fareClass;
  const departureAt = new Date(booking.flight.departureAt);
  const arrivalAt = new Date(booking.flight.arrivalAt);
  const win = checkinWindow(departureAt);
  const branding = airlineBranding();
  // Fare breakdown: booking snapshot when present; pre-policy
  // bookings honestly report taxes/charges as included, not split.
  const hasSnapshot = booking.baseFareAmount !== null && booking.baseFareAmount !== undefined;
  const breakdown = hasSnapshot
    ? {
        baseFare: money(Number(booking.baseFareAmount)),
        taxesAndCharges: money(Number(booking.taxAmount ?? 0)),
        serviceCharge: money(Number(booking.serviceChargeAmount ?? 0)),
        total: money(Number(booking.totalAmount)),
        currency: booking.currency,
        note: null as string | null,
      }
    : {
        baseFare: money(Number(booking.totalAmount)),
        taxesAndCharges: null as string | null,
        serviceCharge: null as string | null,
        total: money(Number(booking.totalAmount)),
        currency: booking.currency,
        note: "Taxes and charges are included in the fare for this booking (no itemised split was recorded).",
      };
  return {
    ticketNumber: ticket.ticketNumber,
    status: ticket.status,
    version: ticket.version ?? 1,
    issuedAt: new Date(ticket.issuedAt).toISOString(),
    reissuedAt: ticket.reissuedAt ? new Date(ticket.reissuedAt).toISOString() : null,
    voidedAt: ticket.voidedAt ? new Date(ticket.voidedAt).toISOString() : null,
    bookingReference: booking.reference,
    bookingStatus: booking.status,
    airline: branding,
    booking: {
      reference: booking.reference,
      status: booking.status,
      statusLabel: booking.status === "CHECKED_IN" ? "Checked in" :
        booking.status === "CONFIRMED" ? "Confirmed" :
        booking.status === "CANCELLED" ? "Cancelled" : "Pending",
      bookedAt: new Date(booking.createdAt).toISOString(),
      channel: booking.channel ?? "WEB",
      paymentStatus: payment.status,
      emergencyContact: booking.emergencyContactName
        ? { name: booking.emergencyContactName, phone: booking.emergencyContactPhone ?? null }
        : null,
    },
    passenger: passenger
      ? {
          id: passenger.id,
          firstName: passenger.firstName,
          lastName: passenger.lastName,
          fullName: `${passenger.firstName} ${passenger.lastName}`,
          type: passenger.type,
          typeLabel: TYPE_LABELS[passenger.type] ?? passenger.type,
          gender: passenger.gender ?? null,
          nationality: passenger.nationality ?? null,
          passportNumberMasked: maskPassport(passenger.passportNumber),
          frequentFlyerNumber: passenger.frequentFlyerNumber ?? null,
          specialAssistance: passenger.specialAssistance ?? null,
        }
      : null,
    fareClass,
    fareClassLabel: CLASS_LABELS[fareClass] ?? fareClass,
    seat: passenger?.seat ?? null,
    boardingGroup: pass?.boardingGroup ?? boardingGroupFor(fareClass, passenger?.seat ?? null),
    baggage: baggageFor(fareClass, passenger?.type ?? "ADULT"),
    fare: { amount: money(Number(ticket.fareAmount)), currency: ticket.currency },
    fareBreakdown: breakdown,
    payment,
    refundConditions:
      "Cancellations before departure raise a refund request for any collected payment, processed back through the original payment provider after finance approval. Unpaid bookings are cancelled with no charge. Fare differences on changes are settled through the payment/refund workflow.",
    flight: {
      flightNumber: booking.flight.flightNumber,
      airline: booking.flight.airline,
      origin: booking.flight.origin,
      destination: booking.flight.destination,
      originAirport: airportInfo(booking, "origin"),
      destinationAirport: airportInfo(booking, "destination"),
      departureAt: departureAt.toISOString(),
      arrivalAt: arrivalAt.toISOString(),
      durationMinutes: Math.round((arrivalAt.getTime() - departureAt.getTime()) / 60000),
      aircraft: booking.flight.aircraft
        ? `${booking.flight.aircraft.manufacturer} ${booking.flight.aircraft.model}`
        : null,
      stopovers: [] as string[],
      direct: true,
      gate: pass?.gate ?? null, // TBA until check-in assigns the pass
      status: booking.flight.status,
    },
    travelInfo: {
      checkInOpensAt: win.opensAt.toISOString(),
      checkInClosesAt: win.closesAt.toISOString(),
      boardingAt: pass ? new Date(pass.boardingAt).toISOString()
        : new Date(departureAt.getTime() - BOARDING_MINUTES_BEFORE * 60000).toISOString(),
      boardingDeadline: win.closesAt.toISOString(),
      instructions:
        "Arrive at the departure airport in good time, complete check-in before it closes, and be at the gate by the boarding time with this ticket and a valid photo ID (passport for international travel).",
      travelRequirements:
        "Passengers are responsible for valid travel documents, visas and health requirements for their destination.",
      specialAssistance: passenger?.specialAssistance ?? null,
    },
    verification: {
      verificationId: ticket.verificationId,
      version: ticket.version ?? 1,
      qrPayload: signTicketQr(ticket, booking),
    },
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const passenger = (booking.passengers ?? []).find((p: any) => p.id === pass.bookingPassengerId);
  const fareClass = passenger?.fareClass ?? booking.fareClass;
  return {
    id: pass.id,
    ticketNumber: ticket?.ticketNumber ?? null,
    bookingReference: booking.reference,
    passenger: passenger
      ? { id: passenger.id, firstName: passenger.firstName, lastName: passenger.lastName, type: passenger.type }
      : null,
    fareClass,
    fareClassLabel: CLASS_LABELS[fareClass] ?? fareClass,
    seat: pass.seat,
    gate: pass.gate,
    boardingGroup: pass.boardingGroup ?? boardingGroupFor(fareClass, pass.seat),
    boardingAt: new Date(pass.boardingAt).toISOString(),
    checkedInAt: new Date(pass.checkedInAt).toISOString(),
    boardedAt: pass.boardedAt ? new Date(pass.boardedAt).toISOString() : null,
    status: pass.boardedAt ? "BOARDED" : "CHECKED_IN",
    baggage: baggageFor(fareClass, passenger?.type ?? "ADULT"),
    flight: {
      flightNumber: booking.flight.flightNumber,
      airline: booking.flight.airline,
      origin: booking.flight.origin,
      destination: booking.flight.destination,
      originAirport: airportInfo(booking, "origin"),
      destinationAirport: airportInfo(booking, "destination"),
      departureAt: new Date(booking.flight.departureAt).toISOString(),
      arrivalAt: new Date(booking.flight.arrivalAt).toISOString(),
    },
    qrPayload: pass.qrPayload,
  };
}

// ---------------------------------------------------------------------------
// Issuance / reissue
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
        verificationId: randomUUID(),
      },
    });
  }
}

// Reissue every issued ticket on a booking (permitted change): the
// version increments and the verificationId rotates, invalidating
// every previously printed/downloaded copy at verification time.
export async function reissueTickets(tx: Tx, bookingId: string): Promise<number> {
  const tickets = await tx.ticket.findMany({ where: { bookingId, status: "ISSUED" } });
  for (const t of tickets) {
    await tx.ticket.update({
      where: { id: t.id },
      data: { version: (t.version ?? 1) + 1, verificationId: randomUUID(), reissuedAt: new Date() },
    });
  }
  return tickets.length;
}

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
    if (e.code === "P2002") return;
    console.error("ensureTickets transaction failed:", e);
  });
  return prisma.ticket.findMany({ where: { bookingId: booking.id } });
}

// ---------------------------------------------------------------------------
// PDF documents (pdfkit). Five-section e-ticket per Samuel's spec,
// blue/white branding after his reference design; boarding pass is a
// distinct document. Generated on demand; nothing stored.
// ---------------------------------------------------------------------------
const NAVY = "#0a2a6b";
const BLUE = "#1450b4";
const LIGHT = "#e8f0fc";
const GREY = "#4a5568";

function fmtDate(iso: string): string {
  return new Date(iso).toUTCString().slice(0, 16);
}
function fmtTime(iso: string): string {
  return `${new Date(iso).toISOString().slice(11, 16)} UTC`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawHeader(doc: any, title: string, statusLabel: string) {
  const b = airlineBranding();
  const W = doc.page.width;
  doc.save();
  doc.rect(0, 0, W, 86).fill(NAVY);
  // Swoosh logo mark (vector, no image asset to go stale).
  doc.moveTo(36, 58).bezierCurveTo(58, 30, 92, 26, 118, 34)
    .bezierCurveTo(92, 40, 64, 50, 48, 64).closePath().fill("#7db3f5");
  doc.moveTo(36, 66).bezierCurveTo(62, 48, 96, 44, 120, 50)
    .bezierCurveTo(94, 56, 66, 64, 52, 72).closePath().fill("#ffffff");
  doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(26).text(b.name, 132, 22);
  doc.font("Helvetica").fontSize(11).text(b.slogan, 134, 54);
  doc.font("Helvetica-Bold").fontSize(13).text(title, W - 320, 24, { width: 284, align: "right" });
  doc.font("Helvetica").fontSize(11).fillColor("#bcd4f7")
    .text(statusLabel.toUpperCase(), W - 320, 46, { width: 284, align: "right" });
  doc.restore();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawFooter(doc: any) {
  const b = airlineBranding();
  const W = doc.page.width, H = doc.page.height;
  doc.save();
  doc.rect(0, H - 44, W, 44).fill(NAVY);
  const contact = [b.supportPhone, b.supportEmail, b.website].filter(Boolean).join("   |   ");
  doc.fillColor("#ffffff").font("Helvetica").fontSize(9.5)
    .text(contact || "Manage your booking online with your booking reference and surname.", 36, H - 28);
  doc.font("Helvetica-Oblique").text(`Thank you for choosing ${b.name}!`, W - 320, H - 28, { width: 284, align: "right" });
  doc.restore();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sectionTitle(doc: any, text: string, x: number, y: number): number {
  doc.fillColor(BLUE).font("Helvetica-Bold").fontSize(11).text(text, x, y);
  doc.strokeColor("#c9d9f2").lineWidth(1).moveTo(x, y + 14).lineTo(x + 540, y + 14).stroke();
  return y + 18;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function kv(doc: any, label: string, value: string, x: number, y: number, w = 245): number {
  doc.fillColor(GREY).font("Helvetica").fontSize(7.5).text(label.toUpperCase(), x, y, { width: w });
  doc.fillColor("#10203c").font("Helvetica-Bold").fontSize(9.5).text(value, x, y + 9, { width: w });
  return y + 23;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function drawTicketPage(doc: any, ticket: any, booking: any, money: MoneyFn) {
  const t = ticketJson(ticket, booking, money);
  const W = doc.page.width;
  drawHeader(doc, "ELECTRONIC FLIGHT TICKET", t.booking.statusLabel);
  let y = 94;
  const X = 36, X2 = 290, stubX = W - 196;
  doc.fillColor("#10203c").font("Helvetica-Bold").fontSize(15)
    .text("E-TICKET / FLIGHT BOOKING CONFIRMATION", X, y);
  doc.roundedRect(stubX - 150, y - 4, 140, 40, 6).fill(NAVY);
  doc.fillColor("#bcd4f7").font("Helvetica").fontSize(8).text("BOOKING REFERENCE (PNR)", stubX - 140, y + 2);
  doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(14).text(t.bookingReference, stubX - 140, y + 14);
  y += 42;

  y = sectionTitle(doc, "PASSENGER DETAILS", X, y);
  const p = t.passenger;
  let yy = kv(doc, "Passenger", p ? `${p.fullName} (${p.typeLabel})` : "—", X, y);
  yy = kv(doc, "Nationality / Gender / Passport",
    [p?.nationality, p?.gender, p?.passportNumberMasked].filter(Boolean).join(" · ") || "—", X, yy);
  let y2 = kv(doc, "E-ticket number", `${t.ticketNumber} (v${t.version})`, X2, y);
  y2 = kv(doc, "Booked / Issued / Channel",
    `${fmtDate(t.booking.bookedAt)} / ${fmtDate(t.issuedAt)} / ${t.booking.channel}${p?.frequentFlyerNumber ? ` · FF ${p.frequentFlyerNumber}` : ""}`, X2, y2, 300);
  y = Math.max(yy, y2) + 2;

  y = sectionTitle(doc, "FLIGHT DETAILS", X, y);
  doc.fillColor("#10203c").font("Helvetica-Bold").fontSize(28).text(t.flight.origin, X, y);
  doc.fontSize(28).text(t.flight.destination, X + 330, y);
  doc.font("Helvetica").fontSize(14).fillColor(BLUE).text("———————", X + 150, y + 6);
  doc.fillColor("#10203c").font("Helvetica-Bold").fontSize(10)
    .text(`${t.flight.originAirport.city ?? t.flight.origin} — ${t.flight.originAirport.name ?? ""}`, X, y + 32, { width: 300 })
    .text(`${t.flight.destinationAirport.city ?? t.flight.destination} — ${t.flight.destinationAirport.name ?? ""}`, X + 330, y + 32, { width: 240 });
  y += 52;
  let fy = kv(doc, "Departure / Arrival",
    `${fmtDate(t.flight.departureAt)} ${fmtTime(t.flight.departureAt)} to ${fmtTime(t.flight.arrivalAt)}`, X, y, 300);
  fy = kv(doc, "Duration / Terminals",
    `${Math.floor(t.flight.durationMinutes / 60)}h ${t.flight.durationMinutes % 60}m · Direct · ${t.flight.originAirport.terminal ?? "TBA"} to ${t.flight.destinationAirport.terminal ?? "TBA"}`, X, fy, 300);
  let fy2 = kv(doc, "Flight", `${t.flight.airline} ${t.flight.flightNumber}`, X2 + 40, y);
  fy2 = kv(doc, "Aircraft / Gate", `${t.flight.aircraft ?? "To be advised"} / ${t.flight.gate ?? "TBA at check-in"}`, X2 + 40, fy2);
  y = Math.max(fy, fy2) + 2;

  y = sectionTitle(doc, "TRAVEL INFORMATION", X, y);
  let ty = kv(doc, "Seat / Class / Boarding group",
    `${t.seat ?? "Assigned at check-in"} / ${t.fareClassLabel} / Group ${t.boardingGroup}`, X, y, 300);
  ty = kv(doc, "Baggage allowance", t.baggage.summary, X, ty, 300);
  let ty2 = kv(doc, "Check-in window",
    `${fmtDate(t.travelInfo.checkInOpensAt)} ${fmtTime(t.travelInfo.checkInOpensAt)} – ${fmtTime(t.travelInfo.checkInClosesAt)}`, X2, y, 300);
  ty2 = kv(doc, "Boarding time / Assistance / Emergency",
    [fmtTime(t.travelInfo.boardingAt), t.travelInfo.specialAssistance,
     t.booking.emergencyContact ? `${t.booking.emergencyContact.name} ${t.booking.emergencyContact.phone ?? ""}` : null]
      .filter(Boolean).join(" · "), X2, ty2, 300);
  y = Math.max(ty, ty2) + 2;
  doc.fillColor(GREY).font("Helvetica").fontSize(7.5)
    .text(`${t.travelInfo.instructions} ${t.travelInfo.travelRequirements} ${t.baggage.restrictedNotice}`, X, y, { width: 540 });
  y += 27;

  y = sectionTitle(doc, "PAYMENT & VERIFICATION", X, y);
  const bd = t.fareBreakdown;
  let py = kv(doc, "Passenger fare / Booking total",
    `${t.fare.amount} ${t.fare.currency} / ${bd.total} ${bd.currency}`, X, y, 300);
  py = kv(doc, "Base fare / Taxes & charges / Service",
    bd.taxesAndCharges === null
      ? `${bd.baseFare} ${bd.currency} (taxes included in fare)`
      : `${bd.baseFare} / ${bd.taxesAndCharges} / ${bd.serviceCharge} ${bd.currency}`, X, py, 300);
  let py2 = kv(doc, "Payment status",
    `${t.payment.status ?? "—"}${t.payment.provider ? ` via ${t.payment.provider}` : ""}`, X2, y, 300);
  py2 = kv(doc, "Payment reference", t.payment.providerReference ?? "—", X2, py2, 300);
  y = Math.max(py, py2) + 2;
  doc.fillColor(t.validForTravel ? "#137333" : "#b3261e").font("Helvetica-Bold").fontSize(9.5)
    .text(t.validityNote, X, y, { width: 540 });
  doc.fillColor(GREY).font("Helvetica").fontSize(7.5)
    .text(t.refundConditions, X, y + 13, { width: 540 });

  // QR stub
  doc.save();
  doc.strokeColor("#9db8dd").dash(4, { space: 4 }).lineWidth(1)
    .moveTo(stubX - 14, 96).lineTo(stubX - 14, doc.page.height - 54).stroke();
  doc.restore();
  const b = airlineBranding();
  doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(13).text(b.name, stubX, 108, { width: 170 });
  doc.fillColor(GREY).font("Helvetica").fontSize(8.5)
    .text(`${t.ticketNumber}\n${t.bookingReference}\n${p ? p.fullName : ""}\n${t.flight.origin} to ${t.flight.destination}\n${fmtDate(t.flight.departureAt)}`, stubX, 128, { width: 170 });
  const png = await qrPngBuffer(t.verification.qrPayload);
  doc.image(png, stubX + 8, 196, { width: 140 });
  doc.fillColor("#10203c").font("Helvetica-Bold").fontSize(9.5)
    .text("SCAN TO VERIFY TICKET", stubX, 342, { width: 160, align: "center" });
  doc.fillColor(GREY).font("Helvetica").fontSize(7.5)
    .text(`Verification ID\n${t.verification.verificationId}\nVersion ${t.version} — earlier\ncopies are invalid after reissue.`, stubX, 358, { width: 160, align: "center" });
  drawFooter(doc);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pdfBuffer(build: (doc: any) => Promise<void>): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0 });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  return build(doc).then(() => { doc.end(); return done; });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function buildTicketPdf(ticket: any, booking: any, money: MoneyFn): Promise<Buffer> {
  return pdfBuffer(async (doc) => { await drawTicketPage(doc, ticket, booking, money); });
}

// Multi-passenger document: one e-ticket page per traveller.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function buildBookingTicketsPdf(tickets: any[], booking: any, money: MoneyFn): Promise<Buffer> {
  return pdfBuffer(async (doc) => {
    for (let i = 0; i < tickets.length; i++) {
      if (i > 0) doc.addPage();
      await drawTicketPage(doc, tickets[i], booking, money);
    }
  });
}

// Distinct boarding-pass document (issued at check-in only).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function buildBoardingPassPdf(pass: any, ticket: any, booking: any): Promise<Buffer> {
  const bp = boardingPassJson(pass, ticket, booking);
  return pdfBuffer(async (doc) => {
    const W = doc.page.width;
    drawHeader(doc, "BOARDING PASS", bp.status === "BOARDED" ? "Boarded" : "Checked in");
    const X = 36, stubX = W - 196;
    let y = 108;
    doc.fillColor("#10203c").font("Helvetica-Bold").fontSize(15).text("BOARDING PASS", X, y);
    y += 36;
    y = sectionTitle(doc, "PASSENGER & FLIGHT", X, y);
    let yy = kv(doc, "Passenger", bp.passenger ? `${bp.passenger.firstName} ${bp.passenger.lastName}` : "—", X, y);
    yy = kv(doc, "Flight", `${bp.flight.airline} ${bp.flight.flightNumber}`, X, yy);
    yy = kv(doc, "Route", `${bp.flight.origin} to ${bp.flight.destination}`, X, yy);
    yy = kv(doc, "Departure", `${fmtDate(bp.flight.departureAt)}  ${fmtTime(bp.flight.departureAt)}`, X, yy);
    yy = kv(doc, "Booking / Ticket", `${bp.bookingReference} / ${bp.ticketNumber ?? "—"}`, X, yy);
    let y2 = kv(doc, "Seat", bp.seat ?? "Lap infant", 330, y);
    y2 = kv(doc, "Class", bp.fareClassLabel, 330, y2);
    y2 = kv(doc, "Gate", bp.gate, 330, y2);
    y2 = kv(doc, "Boarding group", bp.boardingGroup, 330, y2);
    y2 = kv(doc, "Boarding time", fmtTime(bp.boardingAt), 330, y2);
    y = Math.max(yy, y2) + 10;
    doc.roundedRect(X, y, 540, 54, 8).fill(LIGHT);
    doc.fillColor("#10203c").font("Helvetica-Bold").fontSize(11)
      .text(`Baggage: ${bp.baggage.summary}`, X + 16, y + 12);
    doc.fillColor(GREY).font("Helvetica").fontSize(8.5)
      .text("Be at the gate by the boarding time with photo ID. This pass boards once only; the QR is verified against the booking record at the gate.", X + 16, y + 30, { width: 508 });
    doc.save();
    doc.strokeColor("#9db8dd").dash(4, { space: 4 }).lineWidth(1)
      .moveTo(stubX - 14, 96).lineTo(stubX - 14, doc.page.height - 54).stroke();
    doc.restore();
    const b = airlineBranding();
    doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(13).text(b.name, stubX, 108, { width: 170 });
    doc.fillColor(GREY).font("Helvetica").fontSize(8.5)
      .text(`Seat ${bp.seat ?? "—"} · Gate ${bp.gate}\nGroup ${bp.boardingGroup}\n${bp.flight.origin} to ${bp.flight.destination}`, stubX, 128, { width: 170 });
    const png = await qrPngBuffer(bp.qrPayload);
    doc.image(png, stubX + 8, 180, { width: 140 });
    doc.fillColor("#10203c").font("Helvetica-Bold").fontSize(9.5)
      .text("SCAN AT GATE", stubX, 326, { width: 160, align: "center" });
    drawFooter(doc);
  });
}
