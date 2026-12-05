// Phase 7 — notification engine (spec Module L, roadmap §5 Phase 7
// item 1).
//
// Event-driven: the booking/payment/refund/flight/support flows call
// notify() when a lifecycle event happens, and the engine
//   1. renders the event's template (subject + body) from the data,
//   2. stores an IN_APP notification — the recipient's inbox entry,
//      status SENT because storing it IS the delivery for that
//      channel,
//   3. stores an EMAIL notification and attempts delivery through the
//      configured email provider.
//
// HONESTY RULE (spec §12): the email row's status tells the truth.
//   - SENT only when the provider accepted the message.
//   - NOT_CONFIGURED when no email provider is configured — the
//     state whenever EMAIL_PROVIDER is unset. Resend is the chosen
//     provider (Samuel, 2026-12-05); delivery starts the moment the
//     deployment sets EMAIL_PROVIDER=resend + EMAIL_API_KEY +
//     EMAIL_FROM. The message was NOT sent and the record says
//     exactly that.
//   - FAILED when a configured provider errored (reason recorded).
// notify() never throws: a notification problem must not break the
// booking/payment/request that caused the event (same contract as
// recordAudit in src/audit.ts).
//
// PROVIDERS: one EmailProvider interface, env-selected like the
// payment layer (src/payments.ts):
//   - NoEmailProvider ("NONE") — the default. Configured = false.
//   - HttpEmailProvider ("HTTP") — a generic JSON-over-HTTP adapter:
//     POST {from,to,subject,text} with a Bearer key to EMAIL_API_URL.
//     That is the integration shape of the mainstream transactional
//     providers (Resend/SendGrid/Postmark all expose an HTTP send
//     API), so choosing one later is an env change, not a rewrite.
//     Tests point it at a local stub server or inject a mock — no
//     test ever calls a live provider.
//   - ResendEmailProvider ("RESEND") — the chosen provider (Samuel,
//     2026-12-05). Same wire shape as the generic adapter, verified
//     against Resend's send API: POST https://api.resend.com/emails
//     with Authorization: Bearer <key> and JSON
//     {from,to,subject,text} (Resend also accepts html; the engine's
//     templates are plain text). A 200 answer carries {id}, recorded
//     as the provider reference; errors carry {message}, recorded as
//     the failure reason. EMAIL_API_URL may override the endpoint
//     (tests point it at a stub); EMAIL_PROVIDER=resend is all the
//     selection the deployment needs.
// SMS/WhatsApp: the channel enum keeps the values open (spec Module
// L), but no provider implements them in this phase and the engine
// creates no such rows — claiming otherwise would be fake.
//
// The deferred Phase 5 ticket delivery runs through this engine:
// booking creation emits TICKET_ISSUED, whose email body carries the
// ticket numbers and the PDF download path, so the day a provider is
// configured those emails start going out with no further code.
import { prisma } from "./prisma";
import { checkinWindow } from "./tickets";

export const NOTIFICATION_EVENTS = [
  "BOOKING_CONFIRMED",
  "PAYMENT_RECEIVED",
  "TICKET_ISSUED",
  "BOOKING_CANCELLED",
  "FLIGHT_STATUS_CHANGED",
  "CHECK_IN_OPENED",
  "REFUND_PROCESSED",
  "SUPPORT_TICKET_CREATED",
  "SUPPORT_TICKET_UPDATED",
] as const;

export type NotificationEventName = (typeof NOTIFICATION_EVENTS)[number];

export function isNotificationEvent(v: unknown): v is NotificationEventName {
  return typeof v === "string" && (NOTIFICATION_EVENTS as readonly string[]).includes(v);
}

// ---------------------------------------------------------------------------
// Templates. One function per event; the data bag is deliberately
// plain so callers in app.ts/payments.ts pass only what they have.
// ---------------------------------------------------------------------------

export interface TemplateData {
  passengerName?: string;
  bookingReference?: string;
  flightNumber?: string;
  origin?: string;
  destination?: string;
  departureAt?: string; // ISO
  amount?: string;
  currency?: string;
  ticketNumbers?: string[];
  paymentCollected?: boolean;
  fromStatus?: string;
  toStatus?: string;
  ticketReference?: string; // support ticket reference (SUP-…)
  ticketSubject?: string;
}

function routeLine(d: TemplateData): string {
  return d.flightNumber
    ? `Flight ${d.flightNumber}: ${d.origin ?? ""} → ${d.destination ?? ""}${d.departureAt ? `, departing ${d.departureAt}` : ""}.`
    : "";
}

export function renderTemplate(event: NotificationEventName, d: TemplateData): { subject: string; body: string } {
  const ref = d.bookingReference ?? "";
  switch (event) {
    case "BOOKING_CONFIRMED":
      return {
        subject: `Booking confirmed — ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `Your Skyline Air booking ${ref} is confirmed.`,
          routeLine(d),
          d.amount ? `Total: ${d.amount} ${d.currency ?? ""}.` : ``,
          `Payment status: ${d.paymentCollected ? "paid" : "not yet collected — your ticket becomes valid for travel once payment is confirmed"}.`,
          `You can view, manage or check in for this booking with your booking reference.`,
        ].filter(Boolean).join("\n"),
      };
    case "TICKET_ISSUED": {
      const numbers = (d.ticketNumbers ?? []).join(", ");
      return {
        subject: `Your Skyline Air e-ticket${(d.ticketNumbers ?? []).length > 1 ? "s" : ""} — ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `Your e-ticket${(d.ticketNumbers ?? []).length > 1 ? "s have" : " has"} been issued for booking ${ref}.`,
          routeLine(d),
          numbers ? `Ticket number${(d.ticketNumbers ?? []).length > 1 ? "s" : ""}: ${numbers}.` : ``,
          d.paymentCollected
            ? `Payment is confirmed, so your ticket is valid for travel.`
            : `Please note: payment has not been collected yet, so the ticket is not yet valid for travel. It becomes valid as soon as payment is confirmed.`,
          `Download each ticket as a PDF from your booking (GET /api/tickets/<ticket-number>/pdf) or the ticket wallet in your account.`,
        ].filter(Boolean).join("\n"),
      };
    }
    case "PAYMENT_RECEIVED":
      return {
        subject: `Payment received — ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `We have received and verified your payment of ${d.amount ?? ""} ${d.currency ?? ""} for booking ${ref}.`,
          routeLine(d),
          `Your ticket is now valid for travel.`,
        ].filter(Boolean).join("\n"),
      };
    case "BOOKING_CANCELLED":
      return {
        subject: `Booking cancelled — ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `Your Skyline Air booking ${ref} has been cancelled and its tickets have been voided.`,
          routeLine(d),
          `If any payment had been collected for this booking, a refund request has been raised and our finance team will process it through the refund workflow; you will be notified when it is processed.`,
        ].filter(Boolean).join("\n"),
      };
    case "FLIGHT_STATUS_CHANGED": {
      const what =
        d.toStatus === "DELAYED"
          ? "has been delayed"
          : d.toStatus === "CANCELLED"
            ? "has been cancelled"
            : `status changed from ${d.fromStatus ?? "—"} to ${d.toStatus ?? "—"}`;
      return {
        subject: `Flight ${d.flightNumber ?? ""} update — booking ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `Your flight ${what}.`,
          routeLine(d),
          d.toStatus === "CANCELLED"
            ? `Your booking is not automatically cancelled; please contact support or manage your booking for options, including rebooking or a refund where a payment was collected.`
            : `Please check your booking for the latest details before travelling.`,
        ].filter(Boolean).join("\n"),
      };
    }
    case "CHECK_IN_OPENED":
      return {
        subject: `Check-in is open — ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `Online check-in is now open for your Skyline Air booking ${ref}.`,
          routeLine(d),
          `Check in from your booking to receive your boarding pass. Check-in closes 60 minutes before departure.`,
        ].filter(Boolean).join("\n"),
      };
    case "REFUND_PROCESSED":
      return {
        subject: `Refund processed — ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `A refund of ${d.amount ?? ""} ${d.currency ?? ""} for booking ${ref} has been processed back through your payment provider.`,
          `Please allow your bank/provider the usual settlement time for the funds to appear.`,
        ].filter(Boolean).join("\n"),
      };
    case "SUPPORT_TICKET_CREATED":
      return {
        subject: `Support ticket ${d.ticketReference ?? ""} opened`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `Your support ticket ${d.ticketReference ?? ""} ("${d.ticketSubject ?? ""}") has been opened. Our customer service team will reply here; you can follow and answer it from your account.`,
        ].filter(Boolean).join("\n"),
      };
    case "SUPPORT_TICKET_UPDATED":
      return {
        subject: `Support ticket ${d.ticketReference ?? ""} updated`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `Your support ticket ${d.ticketReference ?? ""} ("${d.ticketSubject ?? ""}") has been updated by our customer service team. Sign in to read the latest message and reply.`,
        ].filter(Boolean).join("\n"),
      };
  }
}

// ---------------------------------------------------------------------------
// Email providers
// ---------------------------------------------------------------------------

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSendResult {
  providerReference: string | null;
}

// The provider names recorded on delivery rows. A named union (not
// bare string) so a new provider must be declared here deliberately,
// and so subclass name literals ("RESEND" over "HTTP") type-check
// against the shared supertype instead of the base class's literal.
export type EmailProviderName = "NONE" | "HTTP" | "RESEND" | "MOCK";

export interface EmailProvider {
  readonly name: EmailProviderName;
  // True when this provider can actually send right now.
  isConfigured(): boolean;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export class EmailNotConfiguredError extends Error {
  constructor() {
    super("No email provider is configured.");
    this.name = "EmailNotConfiguredError";
  }
}

// The default: no provider chosen yet (roadmap §6.3 — Samuel's
// decision). Sends nothing; the engine records NOT_CONFIGURED.
export class NoEmailProvider implements EmailProvider {
  readonly name = "NONE";
  isConfigured(): boolean {
    return false;
  }
  async send(_message: EmailMessage): Promise<EmailSendResult> {
    throw new EmailNotConfiguredError();
  }
}

type FetchFn = typeof fetch;

export interface HttpEmailOptions {
  apiUrl?: string;
  apiKey?: string;
  from?: string;
  fetchFn?: FetchFn;
  // Endpoint used when neither opts.apiUrl nor EMAIL_API_URL is set
  // (a named provider's canonical send URL; the generic adapter has
  // none and stays unconfigured without an explicit URL).
  defaultApiUrl?: string;
}

// Generic transactional-email HTTP adapter. Expects the endpoint to
// accept POST JSON {from,to,subject,text} with a Bearer key and to
// answer 2xx, optionally with {id} as the message reference — the
// common shape of the mainstream providers' send APIs.
export class HttpEmailProvider implements EmailProvider {
  readonly name: EmailProviderName = "HTTP";
  private readonly fetchFn: FetchFn;

  constructor(private readonly opts: HttpEmailOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private apiUrl(): string {
    return this.opts.apiUrl ?? process.env.EMAIL_API_URL ?? this.opts.defaultApiUrl ?? "";
  }
  private apiKey(): string {
    return this.opts.apiKey ?? process.env.EMAIL_API_KEY ?? "";
  }
  private from(): string {
    return this.opts.from ?? process.env.EMAIL_FROM ?? "";
  }

  isConfigured(): boolean {
    return this.apiUrl().length > 0 && this.apiKey().length > 0 && this.from().length > 0;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (!this.isConfigured()) throw new EmailNotConfiguredError();
    const res = await this.fetchFn(this.apiUrl(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: this.from(), to: message.to, subject: message.subject, text: message.text }),
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(`Email provider HTTP ${res.status}: ${json?.message ?? json?.error ?? "send failed"}`);
    }
    return { providerReference: typeof json?.id === "string" ? json.id : null };
  }
}

// Resend (the selected provider): the generic HTTP adapter with
// Resend's canonical send endpoint as the default URL, so the
// production env only needs EMAIL_PROVIDER=resend, EMAIL_API_KEY
// and EMAIL_FROM (EMAIL_API_URL remains as an override, e.g. for
// tests). Delivery rows record provider "RESEND" so the audit trail
// names the real sender.
export class ResendEmailProvider extends HttpEmailProvider {
  readonly name: EmailProviderName = "RESEND";
  constructor(opts: HttpEmailOptions = {}) {
    super({ defaultApiUrl: "https://api.resend.com/emails", ...opts });
  }
}

// Test double: captures every message and reports success. Used by
// the test-suite via setEmailProviderForTests — never selected by env.
export class MockEmailProvider implements EmailProvider {
  readonly name = "MOCK";
  readonly sent: EmailMessage[] = [];
  failWith: Error | null = null;
  constructor(private readonly configured = true) {}
  isConfigured(): boolean {
    return this.configured;
  }
  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (this.failWith) throw this.failWith;
    this.sent.push(message);
    return { providerReference: `mock-${this.sent.length}` };
  }
}

const noProvider = new NoEmailProvider();
const httpProvider = new HttpEmailProvider();
const resendProvider = new ResendEmailProvider();
let testProvider: EmailProvider | null = null;

// Test hook (mirrors how the payment tests inject a stub gateway):
// install a provider for the current process, or null to restore
// env-based selection.
export function setEmailProviderForTests(provider: EmailProvider | null): void {
  testProvider = provider;
}

// The provider email delivery currently runs through. EMAIL_PROVIDER
// selects it ("resend" → Resend, "http" → the generic HTTP adapter);
// anything else is the honest no-send default. Read per call so env
// flips need no code change.
export function activeEmailProvider(): EmailProvider {
  if (testProvider) return testProvider;
  const selected = (process.env.EMAIL_PROVIDER ?? "").toLowerCase();
  if (selected === "resend") return resendProvider;
  if (selected === "http") return httpProvider;
  return noProvider;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

export interface NotifyInput {
  event: NotificationEventName;
  userId?: string | null; // recipient account; when set, an IN_APP row is created
  email: string; // recipient address for the EMAIL row
  data: TemplateData;
  bookingId?: string | null;
  flightId?: string | null;
  supportTicketId?: string | null;
}

// Create the notifications for one event and attempt email delivery.
// Returns the created rows (handy for tests/dispatch counts). NEVER
// throws — delivery problems land on the email row, not the caller.
export async function notify(input: NotifyInput): Promise<{ inAppId: string | null; emailId: string | null }> {
  const { subject, body } = renderTemplate(input.event, input.data);
  let inAppId: string | null = null;
  let emailId: string | null = null;
  try {
    if (input.userId) {
      const row = await prisma.notification.create({
        data: {
          userId: input.userId,
          recipientEmail: input.email,
          channel: "IN_APP",
          event: input.event,
          subject,
          body,
          status: "SENT", // stored in the recipient's inbox = delivered for this channel
          sentAt: new Date(),
          bookingId: input.bookingId ?? null,
          flightId: input.flightId ?? null,
          supportTicketId: input.supportTicketId ?? null,
        },
      });
      inAppId = row.id;
    }
    const emailRow = await prisma.notification.create({
      data: {
        userId: input.userId ?? null,
        recipientEmail: input.email,
        channel: "EMAIL",
        event: input.event,
        subject,
        body,
        status: "QUEUED",
        bookingId: input.bookingId ?? null,
        flightId: input.flightId ?? null,
        supportTicketId: input.supportTicketId ?? null,
      },
    });
    emailId = emailRow.id;
    const provider = activeEmailProvider();
    if (!provider.isConfigured()) {
      await prisma.notification.update({
        where: { id: emailRow.id },
        data: {
          status: "NOT_CONFIGURED",
          provider: provider.name,
          failureReason:
            "Not sent — no email provider is configured (EMAIL_PROVIDER is unset). Set EMAIL_PROVIDER=resend with EMAIL_API_KEY and EMAIL_FROM to start delivery through Resend (see docs/buyer-handover.md).",
        },
      });
    } else {
      try {
        const result = await provider.send({ to: input.email, subject, text: body });
        await prisma.notification.update({
          where: { id: emailRow.id },
          data: { status: "SENT", provider: provider.name, providerReference: result.providerReference, sentAt: new Date() },
        });
      } catch (e) {
        await prisma.notification.update({
          where: { id: emailRow.id },
          data: {
            status: "FAILED",
            provider: provider.name,
            failureReason: e instanceof Error ? e.message : "Email provider error.",
          },
        });
      }
    }
  } catch (e) {
    // The engine must never break the flow that emitted the event.
    console.error("notification write failed:", e);
  }
  return { inAppId, emailId };
}

// Convenience for the common case: notify a booking's booker about a
// booking-scoped event. `booking` is any row carrying the standard
// bookingInclude relations (user, flight, payments, tickets).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function notifyBooking(booking: any, event: NotificationEventName, extra: TemplateData = {}): Promise<void> {
  if (!booking?.user?.email) return;
  const payment = booking.payments?.[0] ?? null;
  await notify({
    event,
    userId: booking.userId,
    email: booking.user.email,
    bookingId: booking.id,
    flightId: booking.flightId,
    data: {
      passengerName: `${booking.user.firstName} ${booking.user.lastName}`,
      bookingReference: booking.reference,
      flightNumber: booking.flight?.flightNumber,
      origin: booking.flight?.origin,
      destination: booking.flight?.destination,
      departureAt: booking.flight?.departureAt ? new Date(booking.flight.departureAt).toISOString() : undefined,
      amount: payment ? Number(payment.amount).toFixed(2) : undefined,
      currency: booking.currency,
      paymentCollected: payment?.status === "PAID",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ticketNumbers: (booking.tickets ?? []).map((t: any) => t.ticketNumber),
      ...extra,
    },
  });
}

// Check-in-opened dispatch (Module L): find CONFIRMED bookings whose
// check-in window is currently OPEN and whose booker has not yet had
// a CHECK_IN_OPENED notification for that booking, and notify them.
// Idempotent by construction (the existing-notification check), so
// staff can run it as often as they like. In production this is the
// job a scheduler/queue would run on a timer (roadmap §5 Phase 7
// item 1 notes Redis-backed background jobs arrive with this
// workload); here it is a real, staff-triggered dispatch — the
// endpoint reports exactly how many notifications it created.
export async function dispatchCheckInOpenedNotifications(now = new Date()): Promise<{ created: number; bookingsChecked: number }> {
  const candidates = await prisma.booking.findMany({
    where: { status: "CONFIRMED" },
    include: {
      user: true,
      flight: true,
      payments: { orderBy: { createdAt: "desc" }, take: 1 },
      tickets: true,
    },
  });
  let created = 0;
  for (const b of candidates) {
    if (checkinWindow(b.flight.departureAt, now).state !== "OPEN") continue;
    const already = await prisma.notification.findFirst({
      where: { bookingId: b.id, event: "CHECK_IN_OPENED" },
      select: { id: true },
    });
    if (already) continue;
    const before = await prisma.notification.count({ where: { bookingId: b.id, event: "CHECK_IN_OPENED" } });
    await notifyBooking(b, "CHECK_IN_OPENED");
    const after = await prisma.notification.count({ where: { bookingId: b.id, event: "CHECK_IN_OPENED" } });
    if (after > before) created += 1;
  }
  return { created, bookingsChecked: candidates.length };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function notificationJson(n: any) {
  return {
    id: n.id,
    userId: n.userId ?? null,
    recipientEmail: n.recipientEmail,
    channel: n.channel,
    event: n.event,
    subject: n.subject,
    body: n.body,
    status: n.status,
    provider: n.provider ?? null,
    providerReference: n.providerReference ?? null,
    failureReason: n.failureReason ?? null,
    bookingId: n.bookingId ?? null,
    flightId: n.flightId ?? null,
    supportTicketId: n.supportTicketId ?? null,
    readAt: n.readAt ? n.readAt.toISOString() : null,
    sentAt: n.sentAt ? n.sentAt.toISOString() : null,
    createdAt: n.createdAt.toISOString(),
  };
}
