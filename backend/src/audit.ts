// Phase 2 — audit logging (spec §5/§7, roadmap §3/§4.3 step 3).
//
// recordAudit writes one AuditLog row: who acted (actor), what they did
// (action), on what (entity + entityId), with a small JSON metadata
// object and a server timestamp. Audit writes must never break the
// request that caused them, so failures are logged to stderr and
// swallowed — the business action has already succeeded at that point.
import { Request } from "express";
import { prisma } from "./prisma";

export interface AuditEntry {
  actor: string; // user id, or "admin-key" for the shared key path
  actorRole?: string | null;
  action: string; // e.g. "passengers.list", "audit.read"
  entity: string; // e.g. "User", "AuditLog"
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actor: entry.actor,
        actorRole: entry.actorRole ?? null,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId ?? null,
        metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
      },
    });
  } catch (e) {
    console.error("audit log write failed:", e);
  }
}

// Actor identity for a request that passed an admin gate: the staff
// account when a JWT was used, or the shared admin key.
export function auditActor(req: Request): { actor: string; actorRole: string | null } {
  if (req.authUser) return { actor: req.authUser.id, actorRole: req.authUser.role };
  if (req.adminViaKey) return { actor: "admin-key", actorRole: null };
  return { actor: "anonymous", actorRole: null };
}
