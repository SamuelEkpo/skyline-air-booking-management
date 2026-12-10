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
  "TICKET_REISSUED",
  "BOARDING_PASS_ISSUED",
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
  ticketLink?: string; // secure ticket download/manage link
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
          d.ticketLink ? `Download your ticket PDF (all passengers): ${d.ticketLink}` : `Download each ticket as a PDF from your booking or the ticket wallet in your account.`,
          `Manage your booking with reference ${ref} and the lead passenger surname.`,
        ].filter(Boolean).join("\n"),
      };
    }
    case "TICKET_REISSUED":
      return {
        subject: `Your Skyline Airways e-ticket has been reissued — ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `Your booking ${ref} was changed, so your e-ticket has been reissued.`,
          routeLine(d),
          (d.ticketNumbers ?? []).length ? `Ticket number(s): ${(d.ticketNumbers ?? []).join(", ")}.` : ``,
          `IMPORTANT: earlier copies of this ticket are no longer valid and will fail verification. Use only the new ticket.`,
          d.ticketLink ? `Download the new ticket PDF: ${d.ticketLink}` : ``,
        ].filter(Boolean).join("\n"),
      };
    case "BOARDING_PASS_ISSUED":
      return {
        subject: `Your boarding pass — ${ref}`,
        body: [
          `Dear ${d.passengerName ?? "passenger"},`,
          ``,
          `You are checked in for booking ${ref}. Your boarding pass is attached / linked below.`,
          routeLine(d),
          d.ticketLink ? `Download your boarding pass PDF: ${d.ticketLink}` : ``,
          `Be at the gate by the boarding time shown on the pass, with photo ID.`,
        ].filter(Boolean).join("\n"),
      };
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

export interface EmailAttachment {
  filename: string;
  contentBase64: string;
}
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  attachments?: EmailAttachment[];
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
      body: JSON.stringify({
        from: this.from(), to: message.to, subject: message.subject, text: message.text,
        ...(message.attachments?.length
          ? { attachments: message.attachments.map((a) => ({ filename: a.filename, content: a.contentBase64 })) }
          : {}),
      }),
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
// WhatsApp delivery (Samuel, 2026-12-10: "the ticket will always sent
// through their mail or WhatsApp message"). Transactional booking
// messages only, to the phone number on the booking.
//
// Sending requires a WhatsApp Business API provider — there is no
// free/unofficial route that is safe for a product being sold:
//   WHATSAPP_PROVIDER=meta    Meta WhatsApp Cloud API. Needs a Meta
//     app + WhatsApp Business Account (WABA), a registered sender
//     phone number, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID,
//     and an APPROVED message template (WHATSAPP_TEMPLATE_NAME,
//     default "skyline_ticket") with body parameters
//     {{1}}=passenger name {{2}}=PNR {{3}}=flight summary
//     {{4}}=secure ticket link. Set WHATSAPP_TEMPLATE_HAS_DOCUMENT=1
//     if the approved template has a document header — the ticket
//     PDF link is then sent as the document too.
//   WHATSAPP_PROVIDER=twilio  Twilio WhatsApp. Needs
//     WHATSAPP_TWILIO_ACCOUNT_SID, WHATSAPP_TWILIO_AUTH_TOKEN,
//     WHATSAPP_TWILIO_FROM (whatsapp:+234...) and an approved
//     Content template SID in WHATSAPP_TEMPLATE_NAME.
// Unset/unconfigured => NOT_CONFIGURED rows, exactly like email:
// the record says the message was NOT sent. Never a fake send.
// ---------------------------------------------------------------------------
export type WhatsAppProviderName = "NONE" | "META" | "TWILIO" | "MOCK";

export interface WhatsAppMessage {
  to: string; // international digits, no +
  passengerName: string;
  reference: string;
  flightSummary: string;
  ticketLink: string | null;
  text: string; // rendered body (Twilio free-form / records)
}

export interface WhatsAppProvider {
  readonly name: WhatsAppProviderName;
  isConfigured(): boolean;
  send(message: WhatsAppMessage): Promise<EmailSendResult>;
}

// Normalise to international digits. Nigerian local 0xxxxxxxxxx
// becomes 234xxxxxxxxxx (Skyline's home market); +/00 prefixes and
// punctuation are stripped. Returns null when not plausibly a phone.
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (d.startsWith("00")) d = d.slice(2);
  if (/^0\d{10}$/.test(d)) d = `234${d.slice(1)}`;
  return /^\d{10,15}$/.test(d) ? d : null;
}

export class NoWhatsAppProvider implements WhatsAppProvider {
  readonly name = "NONE" as const;
  isConfigured(): boolean { return false; }
  async send(_m: WhatsAppMessage): Promise<EmailSendResult> { throw new EmailNotConfiguredError(); }
}

export class MetaWhatsAppProvider implements WhatsAppProvider {
  readonly name = "META" as const;
  constructor(private readonly fetchFn: FetchFn = fetch) {}
  private token(): string { return process.env.WHATSAPP_ACCESS_TOKEN ?? ""; }
  private phoneNumberId(): string { return process.env.WHATSAPP_PHONE_NUMBER_ID ?? ""; }
  isConfigured(): boolean { return this.token().length > 0 && this.phoneNumberId().length > 0; }
  async send(m: WhatsAppMessage): Promise<EmailSendResult> {
    if (!this.isConfigured()) throw new EmailNotConfiguredError();
    const version = process.env.WHATSAPP_GRAPH_VERSION || "v21.0";
    const components: unknown[] = [];
    if (process.env.WHATSAPP_TEMPLATE_HAS_DOCUMENT === "1" && m.ticketLink) {
      components.push({
        type: "header",
        parameters: [{ type: "document", document: { link: m.ticketLink, filename: `skyline-ticket-${m.reference}.pdf` } }],
      });
    }
    components.push({
      type: "body",
      parameters: [m.passengerName, m.reference, m.flightSummary, m.ticketLink ?? ""]
        .map((text) => ({ type: "text", text })),
    });
    const res = await this.fetchFn(
      `https://graph.facebook.com/${version}/${this.phoneNumberId()}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: m.to,
          type: "template",
          template: {
            name: process.env.WHATSAPP_TEMPLATE_NAME || "skyline_ticket",
            language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en" },
            components,
          },
        }),
      },
    );
    const json: any = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`WhatsApp (Meta) HTTP ${res.status}: ${json?.error?.message ?? "send failed"}`);
    return { providerReference: json?.messages?.[0]?.id ?? null };
  }
}

export class TwilioWhatsAppProvider implements WhatsAppProvider {
  readonly name = "TWILIO" as const;
  constructor(private readonly fetchFn: FetchFn = fetch) {}
  private sid(): string { return process.env.WHATSAPP_TWILIO_ACCOUNT_SID ?? ""; }
  private auth(): string { return process.env.WHATSAPP_TWILIO_AUTH_TOKEN ?? ""; }
  private from(): string { return process.env.WHATSAPP_TWILIO_FROM ?? ""; }
  isConfigured(): boolean { return this.sid().length > 0 && this.auth().length > 0 && this.from().length > 0; }
  async send(m: WhatsAppMessage): Promise<EmailSendResult> {
    if (!this.isConfigured()) throw new EmailNotConfiguredError();
    const form = new URLSearchParams({
      From: this.from().startsWith("whatsapp:") ? this.from() : `whatsapp:${this.from()}`,
      To: `whatsapp:+${m.to}`,
    });
    const contentSid = process.env.WHATSAPP_TEMPLATE_NAME ?? "";
    if (contentSid.startsWith("HX")) {
      form.set("ContentSid", contentSid);
      form.set("ContentVariables", JSON.stringify({
        "1": m.passengerName, "2": m.reference, "3": m.flightSummary, "4": m.ticketLink ?? "",
      }));
    } else {
      form.set("Body", m.text);
      if (m.ticketLink) form.set("MediaUrl", m.ticketLink);
    }
    const res = await this.fetchFn(
      `https://api.twilio.com/2010-04-01/Accounts/${this.sid()}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.sid()}:${this.auth()}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      },
    );
    const json: any = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`WhatsApp (Twilio) HTTP ${res.status}: ${json?.message ?? "send failed"}`);
    return { providerReference: json?.sid ?? null };
  }
}

export class MockWhatsAppProvider implements WhatsAppProvider {
  readonly name = "MOCK" as const;
  readonly sent: WhatsAppMessage[] = [];
  failWith: Error | null = null;
  constructor(private readonly configured = true) {}
  isConfigured(): boolean { return this.configured; }
  async send(m: WhatsAppMessage): Promise<EmailSendResult> {
    if (this.failWith) throw this.failWith;
    this.sent.push(m);
    return { providerReference: `mock-wa-${this.sent.length}` };
  }
}

const noWhatsApp = new NoWhatsAppProvider();
const metaWhatsApp = new MetaWhatsAppProvider();
const twilioWhatsApp = new TwilioWhatsAppProvider();
let testWhatsApp: WhatsAppProvider | null = null;
export function setWhatsAppProviderForTests(provider: WhatsAppProvider | null): void {
  testWhatsApp = provider;
}
export function activeWhatsAppProvider(): WhatsAppProvider {
  if (testWhatsApp) return testWhatsApp;
  const selected = (process.env.WHATSAPP_PROVIDER ?? "").toLowerCase();
  if (selected === "meta") return metaWhatsApp;
  if (selected === "twilio") return twilioWhatsApp;
  return noWhatsApp;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

export interface NotifyInput {
  event: NotificationEventName;
  userId?: string | null;
  email: string;
  data: TemplateData;
  bookingId?: string | null;
  flightId?: string | null;
  supportTicketId?: string | null;
  // Ticket delivery (2026-12-10): PDF attachments for email, and a
  // WhatsApp attempt to the booking phone. ticketIds records one
  // delivery row per ticket per channel (one actual send, shared
  // provider reference) so delivery status is auditable per ticket.
  attachments?: EmailAttachment[];
  phone?: string | null;
  whatsapp?: boolean;
  ticketIds?: string[];
}

// Create the notifications for one event and attempt email delivery.
// Returns the created rows (handy for tests/dispatch counts). NEVER
// throws — delivery problems land on the email row, not the caller.
export async function notify(
  input: NotifyInput,
): Promise<{ inAppId: string | null; emailId: string | null; whatsappId: string | null }> {
  const { subject, body } = renderTemplate(input.event, input.data);
  let inAppId: string | null = null;
  let emailId: string | null = null;
  let whatsappId: string | null = null;
  const ticketIds = input.ticketIds?.length ? input.ticketIds : [null];
  const phone = normalizePhone(input.phone);
  try {
    if (input.userId) {
      const row = await prisma.notification.create({
        data: {
          userId: input.userId,
          recipientEmail: input.email,
          recipientPhone: phone,
          channel: "IN_APP",
          event: input.event,
          subject,
          body,
          status: "SENT",
          sentAt: new Date(),
          bookingId: input.bookingId ?? null,
          flightId: input.flightId ?? null,
          supportTicketId: input.supportTicketId ?? null,
        },
      });
      inAppId = row.id;
    }
    // One delivery row per ticket (or one row when not ticket-scoped);
    // a single actual send updates every row with the same outcome.
    const mkRows = async (channel: "EMAIL" | "WHATSAPP") => {
      const rows = [];
      for (const ticketId of ticketIds) {
        rows.push(await prisma.notification.create({
          data: {
            userId: input.userId ?? null,
            recipientEmail: input.email,
            recipientPhone: phone,
            ticketId,
            channel,
            event: input.event,
            subject,
            body,
            status: "QUEUED",
            bookingId: input.bookingId ?? null,
            flightId: input.flightId ?? null,
            supportTicketId: input.supportTicketId ?? null,
          },
        }));
      }
      return rows;
    };
    const settle = async (
      rows: { id: string }[],
      data: Record<string, unknown>,
    ) => {
      for (const r of rows) await prisma.notification.update({ where: { id: r.id }, data });
    };

    const emailRows = await mkRows("EMAIL");
    emailId = emailRows[0].id;
    const provider = activeEmailProvider();
    if (!provider.isConfigured()) {
      await settle(emailRows, {
        status: "NOT_CONFIGURED",
        provider: provider.name,
        failureReason:
          "Not sent — no email provider is configured (EMAIL_PROVIDER is unset). Set EMAIL_PROVIDER=resend with EMAIL_API_KEY and EMAIL_FROM to start delivery through Resend (see docs/buyer-handover.md).",
      });
    } else {
      try {
        const result = await provider.send({
          to: input.email, subject, text: body, attachments: input.attachments,
        });
        await settle(emailRows, {
          status: "SENT", provider: provider.name,
          providerReference: result.providerReference, sentAt: new Date(),
        });
      } catch (e) {
        await settle(emailRows, {
          status: "FAILED", provider: provider.name,
          failureReason: e instanceof Error ? e.message : "Email provider error.",
        });
      }
    }

    if (input.whatsapp) {
      const waRows = await mkRows("WHATSAPP");
      whatsappId = waRows[0].id;
      const wa = activeWhatsAppProvider();
      if (!phone) {
        await settle(waRows, {
          status: "NOT_CONFIGURED", provider: wa.name,
          failureReason: "Not sent — no usable phone number on the booking, so WhatsApp delivery is unavailable for this passenger.",
        });
      } else if (!wa.isConfigured()) {
        await settle(waRows, {
          status: "NOT_CONFIGURED", provider: wa.name,
          failureReason:
            "Not sent — WhatsApp is not configured. Set WHATSAPP_PROVIDER=meta with WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID and an approved template (or WHATSAPP_PROVIDER=twilio with its credentials). See docs/e-ticket-delivery.md.",
        });
      } else {
        try {
          const d = input.data;
          const result = await wa.send({
            to: phone,
            passengerName: d.passengerName ?? "passenger",
            reference: d.bookingReference ?? "",
            flightSummary: routeLine(d) || subject,
            ticketLink: d.ticketLink ?? null,
            text: body,
          });
          await settle(waRows, {
            status: "SENT", provider: wa.name,
            providerReference: result.providerReference, sentAt: new Date(),
          });
        } catch (e) {
          await settle(waRows, {
            status: "FAILED", provider: wa.name,
            failureReason: e instanceof Error ? e.message : "WhatsApp provider error.",
          });
        }
      }
    }
  } catch (e) {
    console.error("notification write failed:", e);
  }
  return { inAppId, emailId, whatsappId };
}

// Convenience for the common case: notify a booking's booker about a
// booking-scoped event. `booking` is any row carrying the standard
// bookingInclude relations (user, flight, payments, tickets).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function notifyBooking(
  booking: any,
  event: NotificationEventName,
  extra: TemplateData = {},
  opts: { attachments?: EmailAttachment[]; whatsapp?: boolean; ticketIds?: string[] } = {},
): Promise<void> {
  if (!booking?.user?.email) return;
  const payment = booking.payments?.[0] ?? null;
  await notify({
    event,
    userId: booking.userId,
    email: booking.user.email,
    phone: booking.user.phone ?? null,
    attachments: opts.attachments,
    whatsapp: opts.whatsapp,
    ticketIds: opts.ticketIds,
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
    await notifyBooking(b, "CHECK_IN_OPENED", {}, { whatsapp: true });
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
    recipientPhone: n.recipientPhone ?? null,
    ticketId: n.ticketId ?? null,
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
