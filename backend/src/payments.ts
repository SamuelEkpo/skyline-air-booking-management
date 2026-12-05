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
//   - PaystackProvider ("PAYSTACK") — implements initialize /
//     verify / refund against Paystack's documented API and verifies
//     webhook signatures (HMAC-SHA512 of the raw body with the secret
//     key). Driven entirely by env: PAYSTACK_SECRET_KEY (+ optional
//     PAYSTACK_API_BASE_URL override, used by tests to point at a
//     local stub server — no test ever calls the live API).
//     DORMANT since 2026-12-04 but kept fully functional: select
//     it with PAYMENT_PROVIDER=PAYSTACK or by setting only its key.
//   - FlutterwaveProvider ("FLUTTERWAVE") — Skyline's ACTIVE
//     gateway per Samuel's latest decision of 2026-12-04.
//     Implements initialize / verify / refund against Flutterwave's
//     documented v3 API and authenticates webhooks via the
//     "verif-hash" header (see the class comment). Amounts cross
//     the API in MAJOR units (Flutterwave charges decimal amounts).
//     Driven entirely by env: FLUTTERWAVE_SECRET_KEY (+
//     FLUTTERWAVE_WEBHOOK_SECRET, FLUTTERWAVE_REDIRECT_URL, and
//     the FLUTTERWAVE_API_BASE_URL test override).
//
// Provider selection is env-driven and read lazily per call:
// PAYMENT_PROVIDER (FLUTTERWAVE | PAYSTACK | STUB) wins when
// set; otherwise Flutterwave when FLUTTERWAVE_SECRET_KEY is set,
// else Paystack when PAYSTACK_SECRET_KEY is set, else the stub. A payment is always
// verified/refunded through the provider named on its own row, so
// flipping the env later cannot strand in-flight transactions.
//
// HONESTY RULE (spec §12): a payment reaches PAID only via
// applyVerifiedPayment below, which is fed exclusively by (a) a
// webhook whose signature verified, or (b) a server-side verify call
// to the provider. A client's claim ("the customer says they paid")
// is never an input. Amounts and currency reported by the provider
// must match the payment record, or nothing is applied.
import { createHmac, randomBytes, timingSafeEqual } from "crypto";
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
  // Optional: providers whose webhook deliveries may instead (or
  // also) authenticate by signing the raw body — Flutterwave's v4
  // "flutterwave-signature" header (base64 HMAC-SHA256 of the raw
  // body, keyed with the webhook secret hash).
  verifyWebhookBodySignature?(rawBody: Buffer, signature: string | undefined): boolean;
  // Optional: verify a transaction by the provider's own transaction
  // id rather than by our reference — the fallback for webhook
  // deliveries that carry only the provider's id.
  verifyByTransactionId?(transactionId: string): Promise<VerifyResult & { txRef: string | null }>;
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
// FLUTTERWAVE — https://developer.flutterwave.com/docs (v3 API).
// Skyline's active gateway per Samuel's decision of 2026-12-04.
//
// Amounts cross the API in MAJOR units: Flutterwave charges decimal
// amounts (e.g. 46500.00 NGN), so — unlike Paystack — there
// is NO minor-unit conversion anywhere in this provider.
//
// initialize creates a hosted checkout (POST /payments) and returns
// data.link, which lands in the same "authorization URL" slot the
// other providers use, so the pay endpoint and the frontend redirect
// work unchanged. The transaction reference (tx_ref) must be unique
// per charge attempt at Flutterwave, so each initialize appends a
// random suffix to the payment's stable reference; the full tx_ref
// is what gets stored as the payment's providerReference and what
// verify/webhooks reconcile by.
//
// verify reads the transaction back by reference
// (GET /transactions/verify_by_reference?tx_ref=...). Only
// data.status "successful" is PAID, and — per Flutterwave's own
// verification guidance — the amount/currency are handed to the
// shared honesty funnel for comparison, and a charge whose
// charged_amount came in below the amount set is treated as not
// paid (underpayment is never honoured).
//
// refund: Flutterwave refunds are created per transaction ID
// (POST /transactions/{id}/refund), so the stored tx_ref is first
// resolved to the transaction id via verify_by_reference. Refunds
// settle asynchronously at Flutterwave; a "completed" response is
// final, anything else in flight reports PENDING.
//
// Webhooks: TWO authentication schemes exist, and which one a
// delivery uses depends on the account's API version. Under v3 the
// scheme is NOT an HMAC of the body: the dashboard is configured
// with a secret hash, and every webhook arrives with a "verif-hash"
// header whose value must equal that secret hash
// (FLUTTERWAVE_WEBHOOK_SECRET) — a constant-time equality check;
// the raw body plays no part in it. Under v4 the delivery instead
// carries a "flutterwave-signature" header: the base64 HMAC-SHA256
// of the raw body, keyed with the same secret hash (Flutterwave's
// framework examples also describe accounts whose signature header
// carries the secret hash itself, verif-hash style — both forms
// are accepted, at the same strength as the v3 check). The webhook
// handler tries the signature scheme when the header is present
// and never falls back to verif-hash after a failed signature
// check. The v4 envelope also differs in shape: the event name
// sits in "type" rather than "event", and data.status values are
// uppercase ("SUCCESSFUL") — the handler normalises both.
// ---------------------------------------------------------------------------

export interface FlutterwaveOptions {
  secretKey?: string;
  webhookSecret?: string;
  redirectUrl?: string;
  baseUrl?: string;
  fetchFn?: FetchFn;
}

export class FlutterwaveProvider implements PaymentProvider {
  readonly name = "FLUTTERWAVE";
  private readonly fetchFn: FetchFn;

  constructor(private readonly opts: FlutterwaveOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private secretKey(): string {
    return this.opts.secretKey ?? process.env.FLUTTERWAVE_SECRET_KEY ?? "";
  }

  private webhookHash(): string {
    return this.opts.webhookSecret ?? process.env.FLUTTERWAVE_WEBHOOK_SECRET ?? "";
  }

  private redirectUrl(): string {
    return this.opts.redirectUrl ?? process.env.FLUTTERWAVE_REDIRECT_URL ?? "";
  }

  private baseUrl(): string {
    return (this.opts.baseUrl ?? process.env.FLUTTERWAVE_API_BASE_URL ?? "https://api.flutterwave.com/v3").replace(/\/$/, "");
  }

  isConfigured(): boolean {
    return this.secretKey().length > 0;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await res.json().catch(() => null);
    if (!res.ok || !json || json.status !== "success") {
      throw new Error(`Flutterwave ${init.method} ${path} failed (${res.status}): ${json?.message ?? "no response body"}`);
    }
    return json.data;
  }

  async initialize(input: InitializeInput): Promise<InitializeResult> {
    // Flutterwave rejects a re-used tx_ref, so every charge attempt
    // gets its own suffix on the payment's stable reference.
    const txRef = `${input.reference}_${randomBytes(4).toString("hex")}`;
    const redirectUrl = this.redirectUrl();
    const data = await this.call("/payments", {
      method: "POST",
      body: {
        tx_ref: txRef,
        amount: roundMoney(input.amount), // major units — no conversion
        currency: input.currency,
        ...(redirectUrl ? { redirect_url: redirectUrl } : {}),
        customer: { email: input.email },
        customizations: {
          title: "Skyline Air",
          description: `Skyline Air flight booking ${input.bookingReference}`,
        },
        meta: { paymentId: input.paymentId, bookingReference: input.bookingReference },
      },
    });
    return {
      providerReference: txRef,
      authorizationUrl: typeof data?.link === "string" ? data.link : null,
    };
  }

  // The transaction object for a tx_ref (verify_by_reference returns
  // a single transaction object; tolerate a list defensively by
  // taking its last entry).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async fetchTransaction(providerReference: string): Promise<any> {
    const data = await this.call(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(providerReference)}`, { method: "GET" });
    return Array.isArray(data) ? data[data.length - 1] : data;
  }

  // The honesty mapping shared by both verify routes: only a
  // "successful" charge (any casing — v4 responses uppercase it)
  // whose charged_amount did not settle below the amount set is
  // PAID. Amounts are already major units at Flutterwave.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private outcomeFromTx(tx: any): VerifyResult {
    const status = String(tx?.status ?? "").toLowerCase();
    let outcome: VerifyOutcome = status === "successful" ? "PAID" : status === "failed" ? "FAILED" : "PENDING";
    const amount = roundMoney(Number(tx?.amount ?? 0)); // already major units
    if (outcome === "PAID" && tx?.charged_amount !== undefined && tx?.charged_amount !== null) {
      // Flutterwave's guidance: never give value for a charge that
      // settled below the amount set on the transaction.
      if (roundMoney(Number(tx.charged_amount)) < amount) outcome = "PENDING";
    }
    return {
      outcome,
      amount,
      currency: String(tx?.currency ?? ""),
    };
  }

  async verify(providerReference: string): Promise<VerifyResult> {
    return this.outcomeFromTx(await this.fetchTransaction(providerReference));
  }

  // Verify by Flutterwave's own transaction id (GET
  // /transactions/{id}/verify) — the fallback for webhook
  // deliveries that carry only the provider's id. Returns the
  // verified outcome plus the transaction's tx_ref, so the caller
  // can find the payment the event belongs to from the provider's
  // own record rather than from anything the webhook body claimed.
  async verifyByTransactionId(transactionId: string): Promise<VerifyResult & { txRef: string | null }> {
    const tx = await this.call(`/transactions/${encodeURIComponent(transactionId)}/verify`, { method: "GET" });
    return {
      ...this.outcomeFromTx(tx),
      txRef: typeof tx?.tx_ref === "string" ? tx.tx_ref : null,
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const tx = await this.fetchTransaction(input.providerReference);
    const transactionId = tx?.id;
    if (transactionId === undefined || transactionId === null) {
      throw new Error(`Flutterwave refund failed: no transaction found for reference ${input.providerReference}.`);
    }
    const data = await this.call(`/transactions/${encodeURIComponent(String(transactionId))}/refund`, {
      method: "POST",
      body: { amount: roundMoney(input.amount), comments: `Skyline Air refund (${input.providerReference})` },
    });
    const status = String(data?.status ?? "");
    const outcome: RefundOutcome = status === "completed" ? "PROCESSED" : status === "failed" ? "FAILED" : "PENDING";
    return {
      outcome,
      providerReference: data?.id !== undefined && data?.id !== null ? String(data.id) : null,
      message: `Flutterwave refund status: ${status || "unknown"}.`,
    };
  }

  verifyWebhookSignature(_rawBody: Buffer, signature: string | undefined): boolean {
    // Flutterwave's verif-hash scheme: the header value must equal
    // the webhook secret hash configured in the dashboard. There is
    // no body HMAC to check under this scheme (documented behaviour,
    // not an omission) — hence the unused rawBody parameter, kept
    // for interface parity with the other providers.
    const expectedHash = this.webhookHash();
    if (!expectedHash || !signature) return false;
    const a = Buffer.from(expectedHash);
    const b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  verifyWebhookBodySignature(rawBody: Buffer, signature: string | undefined): boolean {
    // Flutterwave's v4 scheme: the "flutterwave-signature" header
    // carries the base64 HMAC-SHA256 of the raw body, keyed with
    // the webhook secret hash. Flutterwave's own framework examples
    // also describe accounts whose signature header carries the
    // secret hash itself (the v3 check under a different header
    // name); both forms are accepted — the second is exactly as
    // strong as the verif-hash check this provider already trusts.
    const secret = this.webhookHash();
    if (!secret || !signature) return false;
    let given: Buffer;
    try {
      given = Buffer.from(signature, "base64");
    } catch {
      return false;
    }
    const expected = createHmac("sha256", secret).update(rawBody).digest();
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
    const a = Buffer.from(secret);
    const b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

// ---------------------------------------------------------------------------
// Selection + shared state transitions
// ---------------------------------------------------------------------------

const stub = new StubProvider();
const paystack = new PaystackProvider();
const flutterwave = new FlutterwaveProvider();

export function paystackConfigured(): boolean {
  return paystack.isConfigured();
}

export function flutterwaveConfigured(): boolean {
  return flutterwave.isConfigured();
}

// The provider new payments are created under. PAYMENT_PROVIDER
// (FLUTTERWAVE | PAYSTACK | STUB) is an explicit override;
// otherwise Flutterwave when FLUTTERWAVE_SECRET_KEY is set (Skyline's
// active provider per Samuel's 2026-12-04 decision), else Paystack
// when its key is set, otherwise the honest stub. Read per call so
// tests and deployments can flip the env without a code change.
export function activeProvider(): PaymentProvider {
  const override = (process.env.PAYMENT_PROVIDER ?? "").trim().toUpperCase();
  if (override === "FLUTTERWAVE") return flutterwave;
  if (override === "PAYSTACK") return paystack;
  if (override === "STUB") return stub;
  if (flutterwave.isConfigured()) return flutterwave;
  if (paystack.isConfigured()) return paystack;
  return stub;
}

// The provider that owns an existing payment row (by its stored
// provider name). Unknown/absent names fall back to the stub.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function providerForPayment(payment: { provider?: string | null }): PaymentProvider {
  if (payment.provider === "FLUTTERWAVE") return flutterwave;
  if (payment.provider === "PAYSTACK") return paystack;
  return stub;
}

// The reference we assign a Paystack transaction: unique per payment
// and stable across initialize retries (Paystack rejects re-using a
// reference for a different transaction, which is what we want).
// For Flutterwave it is the base of the tx_ref (each initialize
// appends a unique suffix — see FlutterwaveProvider.initialize).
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
