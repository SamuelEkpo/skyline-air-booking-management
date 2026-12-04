// Phase 7 — customer service / CRM (spec Module K, roadmap §5
// Phase 7 items 2–3).
//
// Support tickets: one SupportTicket table for every request kind
// (roadmap §3: "one table, not five"), discriminated by `type`, with
// the conversation in SupportMessage rows. This module holds the
// value sets, the reference generator and the JSON shapes; the
// routes live in src/app.ts next to the other modules, and the RBAC
// gate is the existing `support:manage` atom (Customer Service
// Representative + the admin roles — see src/rbac.ts).
import { randomInt } from "crypto";

export const SUPPORT_TICKET_TYPES = [
  "ENQUIRY",
  "COMPLAINT",
  "FEEDBACK",
  "LOST_BAGGAGE",
  "REFUND_REQUEST",
  "BOOKING_ASSISTANCE",
  "OTHER",
] as const;

export type SupportTicketTypeName = (typeof SUPPORT_TICKET_TYPES)[number];

export function isSupportTicketType(v: unknown): v is SupportTicketTypeName {
  return typeof v === "string" && (SUPPORT_TICKET_TYPES as readonly string[]).includes(v);
}

export const SUPPORT_TICKET_STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] as const;

export type SupportTicketStatusName = (typeof SUPPORT_TICKET_STATUSES)[number];

export function isSupportTicketStatus(v: unknown): v is SupportTicketStatusName {
  return typeof v === "string" && (SUPPORT_TICKET_STATUSES as readonly string[]).includes(v);
}

const REF_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

// Support reference format: SUP-XXXXXX (same shape as booking
// references, different prefix so the two can never be confused).
export function generateSupportReference(): string {
  let suffix = "";
  for (let i = 0; i < 6; i++) suffix += REF_CHARS[randomInt(REF_CHARS.length)];
  return `SUP-${suffix}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function supportMessageJson(m: any) {
  return {
    id: m.id,
    authorId: m.authorId,
    authorRole: m.authorRole ?? null,
    body: m.body,
    createdAt: m.createdAt.toISOString(),
  };
}

// Ticket shape for API responses. `ticket` is a row loaded with the
// user + booking + messages relations (whichever the route needed);
// missing relations degrade to nulls/counts rather than errors.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function supportTicketJson(t: any) {
  return {
    id: t.id,
    reference: t.reference,
    type: t.type,
    subject: t.subject,
    status: t.status,
    passenger: t.user
      ? { id: t.user.id, firstName: t.user.firstName, lastName: t.user.lastName, email: t.user.email }
      : null,
    bookingReference: t.booking?.reference ?? null,
    bookingId: t.bookingId ?? null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: t.messages ? t.messages.map(supportMessageJson) : undefined,
    messageCount: t._count?.messages ?? (t.messages ? t.messages.length : undefined),
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

// Parse a User.crmTags value (JSON-encoded array of strings, see the
// schema comment) back into a clean string array. Corrupt/absent
// values degrade to [] — tags are staff metadata, never load-bearing.
export function parseCrmTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is string => typeof t === "string");
  } catch {
    return [];
  }
}

// Validate an incoming tags payload for PATCH .../crm. Returns the
// cleaned tags or an error message.
export function validateCrmTags(input: unknown): { tags: string[] } | { error: string } {
  if (!Array.isArray(input)) return { error: "tags must be an array of strings." };
  if (input.length > 10) return { error: "At most 10 CRM tags are allowed." };
  const tags: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") return { error: "Every CRM tag must be a string." };
    const tag = raw.trim().toUpperCase().replace(/\s+/g, "_");
    if (tag.length === 0 || tag.length > 30) return { error: "CRM tags must be 1–30 characters." };
    if (!tags.includes(tag)) tags.push(tag);
  }
  return { tags };
}
