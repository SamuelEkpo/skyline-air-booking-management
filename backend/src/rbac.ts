// Phase 2 (roadmap §4) — role-based access control as code.
//
// The 15 spec roles (SKYLINE_MASTER_SPEC §5) as a string union + a
// versioned permission map in code. Roles are NOT a database table yet
// (roadmap §3): a code map is testable and sufficient until roles ever
// need to be edited by admins at runtime.
//
// Legacy compatibility: existing records carry role "ADMIN" (the Phase 3
// interim staff role, e.g. the seed operations user). "ADMIN" is an
// alias for ADMINISTRATOR so that behaviour is preserved exactly. The
// admin API key path for /api/admin/* also keeps working exactly as
// before (see requireAdminOrPermission) — staff JWTs are an ADDITIONAL
// accepted credential, never a replacement in this step.
import { Request, Response, NextFunction } from "express";
import { resolveAuthUser, userJson, hasValidAdminKey } from "./auth";

export const ROLES = [
  "SUPER_ADMINISTRATOR",
  "ADMINISTRATOR",
  "OPERATIONS_MANAGER",
  "FLIGHT_OPERATIONS_OFFICER",
  "AIRPORT_MANAGER",
  "CHECK_IN_OFFICER",
  "BOARDING_OFFICER",
  "FLEET_MANAGER",
  "MAINTENANCE_PERSONNEL",
  "HR_MANAGER",
  "FINANCE_MANAGER",
  "CUSTOMER_SERVICE_REPRESENTATIVE",
  "PILOT",
  "CABIN_CREW",
  "PASSENGER",
] as const;

export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "flights:read",
  "flights:write",
  "flights:status",
  "airports:write",
  "routes:write",
  "fleet:read",
  "fleet:write",
  "maintenance:read",
  "maintenance:write",
  "bookings:read-own",
  "bookings:read-all",
  "bookings:create",
  "bookings:cancel-own",
  "bookings:cancel-any",
  "bookings:modify",
  "checkin:perform-own",
  "checkin:perform-any",
  "boarding:validate",
  "tickets:read",
  "passengers:read",
  "passengers:write",
  "employees:read",
  "employees:write",
  "crew:assign",
  "payments:read",
  "payments:verify",
  "refunds:request",
  "refunds:approve",
  "finance:read",
  "support:manage",
  "reports:read",
  "reports:export",
  "admin:dashboard",
  "admin:users",
  "admin:audit",
  "admin:settings",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ALL: Permission[] = [...PERMISSIONS];

// Role → permissions, following the roadmap §4.2 mapping table.
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  SUPER_ADMINISTRATOR: ALL,
  // All except admin:settings (and, by policy noted in the roadmap,
  // creating/modifying Super Administrators — enforced where staff
  // accounts are managed, a later Phase 2 step).
  ADMINISTRATOR: ALL.filter((p) => p !== "admin:settings"),
  OPERATIONS_MANAGER: [
    "admin:dashboard",
    "flights:read", "flights:write", "flights:status",
    "airports:write", "routes:write",
    "fleet:read", "crew:assign",
    "bookings:read-all", "tickets:read", "reports:read",
  ],
  FLIGHT_OPERATIONS_OFFICER: [
    "flights:read", "flights:write", "flights:status",
    "crew:assign", "fleet:read", "bookings:read-all",
  ],
  AIRPORT_MANAGER: [
    "admin:dashboard",
    "checkin:perform-any", "boarding:validate",
    "flights:read", "flights:status", "bookings:read-all", "tickets:read",
  ],
  CHECK_IN_OFFICER: ["checkin:perform-any", "bookings:read-all", "passengers:read", "tickets:read"],
  BOARDING_OFFICER: ["boarding:validate", "bookings:read-all", "flights:read", "tickets:read"],
  FLEET_MANAGER: ["fleet:read", "fleet:write", "maintenance:read", "flights:read"],
  MAINTENANCE_PERSONNEL: ["maintenance:read", "maintenance:write", "fleet:read"],
  HR_MANAGER: ["employees:read", "employees:write", "admin:audit"],
  FINANCE_MANAGER: [
    "finance:read", "payments:read", "payments:verify",
    "refunds:approve", "reports:read", "reports:export",
  ],
  CUSTOMER_SERVICE_REPRESENTATIVE: [
    "support:manage", "bookings:read-all", "bookings:cancel-any",
    "passengers:read", "tickets:read", "refunds:request",
    // Phase 7 (Module K): CRM notes and tags on a passenger are core
    // customer-service work, so the CSR role holds the passenger
    // write atom for those endpoints (notes/tags only — the atom
    // gates no other route).
    "passengers:write",
  ],
  PILOT: ["flights:read", "bookings:read-own"],
  CABIN_CREW: ["flights:read", "bookings:read-own"],
  PASSENGER: [
    "bookings:create", "bookings:read-own", "bookings:cancel-own",
    "checkin:perform-own",
  ],
};

// Resolve a stored role string to a canonical spec role. Unknown values
// resolve to null (no permissions) rather than failing open.
export function canonicalRole(role: string | null | undefined): Role | null {
  if (!role) return null;
  if (role === "ADMIN") return "ADMINISTRATOR"; // Phase 3 legacy alias
  return (ROLES as readonly string[]).includes(role) ? (role as Role) : null;
}

export function permissionsForRole(role: string | null | undefined): Permission[] {
  const canonical = canonicalRole(role);
  return canonical ? ROLE_PERMISSIONS[canonical] : [];
}

export function hasPermission(role: string | null | undefined, permission: Permission): boolean {
  return permissionsForRole(role).includes(permission);
}

function deny(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

// Middleware: requires a signed-in account whose role holds `permission`.
// 401 when there is no valid token at all; 403 when the account is
// authenticated but not authorized. Use after (or instead of) requireAuth
// — it resolves the token itself when req.authUser is not yet set.
export function requirePermission(permission: Permission) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      const user = await resolveAuthUser(req);
      if (!user) return deny(res, 401, "AUTH_REQUIRED", "Sign in is required for this endpoint.");
      req.authUser = userJson(user);
    }
    if (!hasPermission(req.authUser.role, permission)) {
      return deny(res, 403, "PERMISSION_DENIED", `Your role does not have the ${permission} permission.`);
    }
    return next();
  };
}

// Middleware for /api/admin/*: dual-accept, per roadmap §4.3 step 1.
//   - A valid admin API key (x-admin-key) passes, exactly as before
//     (req.adminViaKey is set so handlers/audit can tell how access was
//     granted).
//   - Otherwise a staff JWT whose role holds `permission` passes.
//   - No credentials at all → 401 with the historical ADMIN_KEY_REQUIRED
//     code, so existing clients/tests see no change.
//   - A valid JWT without the permission → 403 PERMISSION_DENIED.
export function requireAdminOrPermission(permission: Permission) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (hasValidAdminKey(req)) {
      req.adminViaKey = true;
      return next();
    }
    const user = await resolveAuthUser(req);
    if (!user) {
      return deny(res, 401, "ADMIN_KEY_REQUIRED", "A valid admin key (x-admin-key header) or an authorized staff sign-in is required.");
    }
    req.authUser = userJson(user);
    if (!hasPermission(req.authUser.role, permission)) {
      return deny(res, 403, "PERMISSION_DENIED", `Your role does not have the ${permission} permission.`);
    }
    return next();
  };
}
