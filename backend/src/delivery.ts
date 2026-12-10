// Ticket delivery (Samuel, 2026-12-10): e-tickets and boarding
// passes are sent automatically through the passenger's available
// channels — EMAIL (PDF attached) and WHATSAPP (PNR, flight summary,
// secure PDF link; document header when the approved template has
// one). Delivery never blocks the booking/check-in that triggered
// it: every attempt is recorded per ticket in the Notification log
// with its honest status (SENT / FAILED / NOT_CONFIGURED), and the
// resend endpoints re-run this same path.
//
// Secure link: a signed, expiring download token scoped to one
// booking's current ticket versions. Reissue rotates ticket
// versions, which invalidates previously sent links.
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "./auth";
import { notifyBooking } from "./notifications";
import { buildBookingTicketsPdf, buildBoardingPassPdf } from "./tickets";

type MoneyFn = (n: number) => string;

interface DownloadPayload {
  typ: "TICKET_DOWNLOAD";
  reference: string;
  versions: Record<string, number>; // ticketNumber -> version
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function signDownloadToken(booking: any): string {
  const versions: Record<string, number> = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const t of booking.tickets ?? []) versions[t.ticketNumber] = t.version ?? 1;
  const payload: DownloadPayload = { typ: "TICKET_DOWNLOAD", reference: booking.reference, versions };
  return jwt.sign({ ...payload }, JWT_SECRET, { expiresIn: "60d" });
}

export function verifyDownloadToken(token: string): DownloadPayload | null {
  try {
    const d = jwt.verify(token, JWT_SECRET) as Partial<DownloadPayload>;
    if (d.typ !== "TICKET_DOWNLOAD" || typeof d.reference !== "string" || typeof d.versions !== "object" || !d.versions) {
      return null;
    }
    return d as DownloadPayload;
  } catch {
    return null;
  }
}

// Public API base for links in messages. PUBLIC_API_URL in
// production (e.g. https://skyline-air-backend.onrender.com);
// without it links are omitted rather than guessed.
export function publicApiUrl(): string | null {
  const v = process.env.PUBLIC_API_URL?.trim();
  return v ? v.replace(/\/$/, "") : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ticketDownloadLink(booking: any): string | null {
  const base = publicApiUrl();
  if (!base) return null;
  return `${base}/api/bookings/${encodeURIComponent(booking.reference)}/tickets/pdf?token=${signDownloadToken(booking)}`;
}

// Deliver the booking's current e-tickets by email + WhatsApp.
// `booking` must carry bookingInclude relations. Never throws.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function deliverTickets(
  booking: any,
  event: "TICKET_ISSUED" | "TICKET_REISSUED",
  money: MoneyFn,
): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tickets = (booking.tickets ?? []).filter((t: any) => t.status === "ISSUED");
    if (tickets.length === 0) return;
    const pdf = await buildBookingTicketsPdf(tickets, booking, money);
    await notifyBooking(
      booking,
      event,
      { ticketLink: ticketDownloadLink(booking) ?? undefined },
      {
        attachments: [{
          filename: `skyline-ticket-${booking.reference}.pdf`,
          contentBase64: pdf.toString("base64"),
        }],
        whatsapp: true,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ticketIds: tickets.map((t: any) => t.id),
      },
    );
  } catch (e) {
    console.error("ticket delivery failed:", e);
  }
}

// Deliver one traveller's boarding pass by email + WhatsApp.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function deliverBoardingPass(booking: any, passenger: any): Promise<void> {
  try {
    if (!passenger?.boardingPass || !passenger?.ticket) return;
    const pdf = await buildBoardingPassPdf(passenger.boardingPass, passenger.ticket, booking);
    const base = publicApiUrl();
    const link = base
      ? `${base}/api/bookings/${encodeURIComponent(booking.reference)}/passengers/${passenger.id}/boarding-pass/pdf?token=${signDownloadToken(booking)}`
      : null;
    await notifyBooking(
      booking,
      "BOARDING_PASS_ISSUED",
      { ticketLink: link ?? undefined },
      {
        attachments: [{
          filename: `skyline-boarding-pass-${booking.reference}.pdf`,
          contentBase64: pdf.toString("base64"),
        }],
        whatsapp: true,
        ticketIds: [passenger.ticket.id],
      },
    );
  } catch (e) {
    console.error("boarding pass delivery failed:", e);
  }
}
