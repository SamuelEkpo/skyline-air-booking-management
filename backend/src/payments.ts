// Phase 6 — payment providers (spec Module J, roadmap §5 Phase 6
// items 2–4).
//
// Every gateway sits behind the PaymentProvider interface so the
// booking/payment/refund flows never name a vendor:
//
//   - StubProvider ("STUB") — the Phase 2–5 behaviour, kept as the
//     default: it records payment intent and collects NOTHING. It can
//     never report a payment as PAID, so with no gateway configured
//     the system behaves exactly as it honestly did before Phase 6.
//   - PaystackProvider ("PAYSTACK") — Samuel's chosen gateway
//     (2026-12-04). Implements initialize / verify / refund against
//     Paystack's documented API and verifies webhook signatures
//     (HMAC-SHA512 of the raw body with the secret key). Driven
//     entirely by env: PAYSTACK_SECRET_KEY (+ optional
//     PAYSTACK_API_BASE_URL override, used by tests to point at a
//     local stub server — no test ever calls the live API).
//
// Provider selection is env-driven and read lazily per call: when
// PAYSTACK_SECRET_KEY is set, new payments are created under Paystack;
// otherwise the stub. A payment is always verified/refunded through
// the provider named on its own row, so flipping the env later cannot
// strand in-flight transactions.
//
// HONESTY RULE (spec §12): a payment reaches PAID only via
// applyVerifiedPayment below, which is fed exclusively by (a) a
// webhook whose signature verified, or (b) a server-side verify call
// to the provider. A client's claim ("the customer says they paid")
// is never an input. Amounts and currency reported by the provider
// must match the payment record, or nothing is applied.
import { createHmac, timingSafeEqual } from "crypto";
import { prisma } from "./prisma";
import { recordAudit } from "./audit";
import { roundMoney } from "./reservations";
import { notifyBooking } from "./notifications";

export type VerifyOutcome = "PAID" | "FAILED" | "PENDING";
export type RefundOutcome = "PROCESSED" | "PENDING" | "FAILED" | "NOT_REQUIRED";

export interface InitializeInput {
  paymentId: string;
  bookingReference: string;
  amount: number; // major units (e.g. NGN naira), 2dp
  currency: string;
  email: string;
  reference: string; // the providerReference we assign to this transaction
}

export interface InitializeResult {
  providerReference: string | null;
  authorizationUrl: string | null;
}

export interface VerifyResult {
  outcome: VerifyOutcome;
  amount: number; // major units as reported by the provider
  currency: string;
}

export interface RefundInput {
  providerReference: string;
  amount: number; // major units
  currency: string;
}

export interface RefundResult {
  outcome: RefundOutcome;
  providerReference: string | null;
  message: string;
}

export interface PaymentProvider {
  readonly name: string;
  // True when this provider can actually collect money right now.
  isConfigured(): boolean;
  initialize(input: InitializeInput): Promise<InitializeResult>;
  verify(providerReference: string): Promise<VerifyResult>;
  refund(input: RefundInput): Promise<RefundResult>;
  verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean;
}

export class ProviderNotConfiguredError extends Error {
  constructor(provider: string) {
    super(`The ${provider} payment provider is not configured (missing secret key).`);
    this.name = "ProviderNotConfiguredError";
  }
}

// ---------------------------------------------------------------------------
// STUB — records intent, collects nothing. This is the default.
// ---------------------------------------------------------------------------

export class StubProvider implements PaymentProvider {
  readonly name = "STUB";

  isConfigured(): boolean {
    // The stub is always *available*, but it collects no money; the
    // distinction is surfaced to clients via the payment responses
    // (collected stays false) rather than by pretending to be a
    // configured gateway.
    return false;
  }

  async initialize(_input: InitializeInput): Promise<InitializeResult> {
    // No transaction exists at any gateway: no reference, no checkout.
    return { providerReference: null, authorizationUrl: null };
  }

  async verify(_providerReference: string): Promise<VerifyResult> {
    // The stub took no money, so there is nothing to verify — a stub
    // payment can never become PAID through this path.
    return { outcome: "PENDING", amount: 0, currency: "" };
  }

  async refund(_input: RefundInput): Promise<RefundResult> {
    return {
      outcome: "NOT_REQUIRED",
      providerReference: null,
      message: "No money was collected by the stub provider, so there is nothing to refund.",
    };
  }

  verifyWebhookSignature(_rawBody: Buffer, _signature: string | undefined): boolean {
    return false; // the stub receives no webhooks
  }
}

// ---------------------------------------------------------------------------
// PAYSTACK — https://paystack.com/docs (transaction initialize/verify,
// refunds, webhooks). Amounts cross the API in the currency's minor
// unit (kobo for NGN), per Paystack's documentation.
// ---------------------------------------------------------------------------

type FetchFn = typeof fetch;

export interface PaystackOptions {
  secretKey?: string;
  baseUrl?: string;
  fetchFn?: FetchFn;
}

export class PaystackProvider implements PaymentProvider {
  readonly name = "PAYSTACK";
  private readonly fetchFn: FetchFn;

  constructor(private readonly opts: PaystackOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private secretKey(): string {
    return this.opts.secretKey ?? process.env.PAYSTACK_SECRET_KEY ?? "";
  }

  private baseUrl(): string {
    return (this.opts.baseUrl ?? process.env.PAYSTACK_API_BASE_URL ?? "https://api.paystack.co").replace(/\/$/, "");
  }

  isConfigured(): boolean {
    return this.secretKey().length > 0;
  }

  private async call(path: string, init: { method: string; body?: unknown }): Promise<any> {
    if (!this.isConfigured()) throw new ProviderNotConfiguredError(this.name);
    const res = await this.fetchFn(`${this.baseUrl()}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${this.secretKey()}`,
        "Content-Type": "application/json",
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok || !json || json.status !== true) {
      throw new Error(`Paystack ${init.method} ${path} failed (${res.status}): ${json?.message ?? "no response body"}`);
    }
    return json.data;
  }

  async initialize(input: InitializeInput): Promise<InitializeResult> {
    const data = await this.call("/transaction/initialize", {
      method: "POST",
      body: {
        email: input.email,
        amount: Math.round(input.amount * 100), // minor units
        currency: input.currency,
        reference: input.reference,
        metadata: { paymentId: input.paymentId, bookingReference: input.bookingReference },
      },
    });
    return {
      providerReference: typeof data?.reference === "string" ? data.reference : input.reference,
      authorizationUrl: typeof data?.authorization_url === "string" ? data.authorization_url : null,
    };
  }

  async verify(providerReference: string): Promise<VerifyResult> {
    const data = await this.call(`/transaction/verify/${encodeURIComponent(providerReference)}`, { method: "GET" });
    const status = String(data?.status ?? "");
    const outcome: VerifyOutcome = status === "success" ? "PAID" : status === "failed" || status === "reversed" ? "FAILED" : "PENDING";
    return {
      outcome,
      amount: roundMoney(Number(data?.amount ?? 0) / 100), // minor → major
      currency: String(data?.currency ?? ""),
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const data = await this.call("/refund", {
      method: "POST",
      body: { transaction: input.providerReference, amount: Math.round(input.amount * 100) },
    });
    const status = String(data?.status ?? "");
    // Paystack settles refunds asynchronously: "success" is final,
    // "pending"/"processing" means accepted — the refund.processed
    // webhook completes it (see the webhook handler in app.ts).
    const outcome: RefundOutcome = status === "success" ? "PROCESSED" : status === "failed" ? "FAILED" : "PENDING";
    return {
      outcome,
      providerReference: data?.id !== undefined ? String(data.id) : null,
      message: `Paystack refund status: ${status || "unknown"}.`,
    };
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean {
    if (!this.isConfigured() || !signature) return false;
    const expected = createHmac("sha512", this.secretKey()).update(rawBody).digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

// ---------------------------------------------------------------------------
// Selection + shared state transitions
// ---------------------------------------------------------------------------

const stub = new StubProvider();
const paystack = new PaystackProvider();

export function paystackConfigured(): boolean {
  return paystack.isConfigured();
}

// The provider new payments are created under: Paystack when its key
// is configured, otherwise the honest stub. Read per call so tests and
// deployments can flip the env without a code change.
export function activeProvider(): PaymentProvider {
  return paystack.isConfigured() ? paystack : stub;
}

// The provider that owns an existing payment row (by its stored
// provider name). Unknown/absent names fall back to the stub.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function providerForPayment(payment: { provider?: string | null }): PaymentProvider {
  return payment.provider === "PAYSTACK" ? paystack : stub;
}

// The reference we assign a Paystack transaction: unique per payment
// and stable across initialize retries (Paystack rejects re-using a
// reference for a different transaction, which is what we want).
export function providerReferenceFor(paymentId: string): string {
  return `skyline_${paymentId}`;
}

export interface ApplyResult {
  applied: boolean;
  duplicate?: boolean;
  mismatch?: boolean;
  status: string;
}

// The single funnel through which a payment changes state on
// provider evidence (webhook or verify call — see the honesty rule
// in the header). Idempotent: a PAID payment stays PAID and reports
// `duplicate`, so webhook replays are safe. Amount/currency mismatch
// applies nothing and reports `mismatch` for the caller to log.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function applyVerifiedPayment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payment: any,
  verified: VerifyResult,
  source: "webhook" | "verify",
): Promise<ApplyResult> {
  if (payment.status === "PAID") {
    return { applied: false, duplicate: true, status: "PAID" };
  }
  if (payment.status !== "PENDING") {
    return { applied: false, status: payment.status };
  }
  if (verified.outcome === "PENDING") {
    return { applied: false, status: "PENDING" };
  }
  if (verified.outcome === "PAID") {
    const amountMatches = roundMoney(verified.amount) === roundMoney(Number(payment.amount));
    const currencyMatches = verified.currency === payment.currency;
    if (!amountMatches || !currencyMatches) {
      await recordAudit({
        actor: `system:payment-${source}`,
        action: "payments.mismatch",
        entity: "Payment",
        entityId: payment.id,
        metadata: {
          expectedAmount: Number(payment.amount),
          reportedAmount: verified.amount,
          expectedCurrency: payment.currency,
          reportedCurrency: verified.currency,
        },
      });
      return { applied: false, mismatch: true, status: payment.status };
    }
    await prisma.payment.update({ where: { id: payment.id }, data: { status: "PAID", paidAt: new Date() } });
    await recordAudit({
      actor: `system:payment-${source}`,
      action: "payments.paid",
      entity: "Payment",
      entityId: payment.id,
      metadata: { bookingId: payment.bookingId, provider: payment.provider, providerReference: payment.providerReference },
    });
    // Phase 7 (Module L): the payment-received notification fires
    // here — inside the single verified funnel — so it can only ever
    // follow a genuinely verified payment, exactly like the PAID
    // state itself. notify() never throws.
    const paidBooking = await prisma.booking.findUnique({
      where: { id: payment.bookingId },
      include: {
        user: true,
        flight: true,
        payments: { orderBy: { createdAt: "desc" }, take: 1 },
        tickets: true,
      },
    });
    if (paidBooking) await notifyBooking(paidBooking, "PAYMENT_RECEIVED");
    return { applied: true, status: "PAID" };
  }
  // verified.outcome === "FAILED"
  await prisma.payment.update({ where: { id: payment.id }, data: { status: "FAILED" } });
  await recordAudit({
    actor: `system:payment-${source}`,
    action: "payments.failed",
    entity: "Payment",
    entityId: payment.id,
    metadata: { bookingId: payment.bookingId, provider: payment.provider, providerReference: payment.providerReference },
  });
  return { applied: true, status: "FAILED" };
}

// How much of a payment can still be refunded: the paid amount minus
// refunds already requested/approved/processed (rejected/failed
// refunds release their hold on the amount).
export async function refundableAmount(paymentId: string): Promise<number> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) return 0;
  const held = await prisma.refund.aggregate({
    _sum: { amount: true },
    where: { paymentId, status: { in: ["REQUESTED", "APPROVED", "PROCESSED"] } },
  });
  return roundMoney(Number(payment.amount) - Number(held._sum.amount ?? 0));
}

// After a refund settles, flip the payment to REFUNDED when the
// processed refunds cover the full paid amount (partial refunds leave
// it PAID with the refund rows as the record).
export async function refreshPaymentRefundState(paymentId: string): Promise<void> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.status !== "PAID") return;
  const processed = await prisma.refund.aggregate({
    _sum: { amount: true },
    where: { paymentId, status: "PROCESSED" },
  });
  if (Number(processed._sum.amount ?? 0) >= Number(payment.amount)) {
    await prisma.payment.update({ where: { id: paymentId }, data: { status: "REFUNDED" } });
  }
}
