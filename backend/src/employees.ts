// Phase 2 — employee / staff-account domain constants and helpers
// (spec Module I + §5, roadmap §3 and §4.3 step 2).
//
// Staff accounts are User rows whose role is one of the 15 spec roles
// other than PASSENGER; the Employee row linked 1:1 to that user holds
// the HR profile (employee ID, department, position, category, status).
// Staff sign in through the existing POST /api/auth/login — the JWT
// already carries the role and src/rbac.ts enforces it — so there is no
// separate staff login endpoint, per the roadmap design.
import { randomInt } from "crypto";
import { userJson } from "./auth";
import { ROLES, canonicalRole, type Role } from "./rbac";

// The nine staff categories named in spec Module I.
export const EMPLOYEE_CATEGORIES = [
  "PILOT",
  "CABIN_CREW",
  "GROUND_OPERATIONS",
  "CUSTOMER_SERVICE",
  "FLIGHT_OPERATIONS",
  "FINANCE",
  "HUMAN_RESOURCES",
  "ADMINISTRATION",
  "MAINTENANCE",
] as const;

export type EmployeeCategory = (typeof EMPLOYEE_CATEGORIES)[number];

export const EMPLOYEE_STATUSES = ["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"] as const;

export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

// Roles an admin may assign to a staff account: every spec role except
// PASSENGER (passengers self-register via /api/auth/register).
export const STAFF_ROLES: Role[] = ROLES.filter((r) => r !== "PASSENGER");

export function isStaffRole(role: unknown): role is Role {
  return typeof role === "string" && (STAFF_ROLES as string[]).includes(role);
}

export function isEmployeeCategory(value: unknown): value is EmployeeCategory {
  return typeof value === "string" && (EMPLOYEE_CATEGORIES as readonly string[]).includes(value);
}

export function isEmployeeStatus(value: unknown): value is EmployeeStatus {
  return typeof value === "string" && (EMPLOYEE_STATUSES as readonly string[]).includes(value);
}

// Public staff identifier, same shape discipline as booking references:
// "EMP-" + 6 uppercase alphanumeric characters. Uniqueness is enforced by
// the database constraint; callers retry on collision.
const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export function generateEmployeeId(): string {
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += ID_CHARS[randomInt(ID_CHARS.length)];
  }
  return `EMP-${suffix}`;
}

// API shape for an Employee row fetched with its user included. Built on
// userJson, so passwordHash is never exposed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function employeeJson(e: any) {
  return {
    id: e.id,
    employeeId: e.employeeId,
    department: e.department,
    position: e.position,
    category: e.category,
    status: e.status,
    user: { ...userJson(e.user), phone: e.user.phone },
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
  };
}

// Policy from roadmap §4.2: only a Super Administrator may create or
// modify a Super Administrator account. The shared admin key is the
// documented break-glass credential (roadmap §4.3 step 4) and may do so.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function actorMayManageSuperAdmin(req: any): boolean {
  if (req.adminViaKey) return true;
  return canonicalRole(req.authUser?.role) === "SUPER_ADMINISTRATOR";
}
