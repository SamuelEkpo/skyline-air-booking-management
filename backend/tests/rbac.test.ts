import type { UserRole } from "@prisma/client";
import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY, issueToken, userJson } from "../src/auth";
import {
  ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  permissionsForRole,
  hasPermission,
  canonicalRole,
  type Permission,
} from "../src/rbac";

// Phase 2 exit gate (roadmap §4.3 step 5): the authorization matrix.
// For each protected admin route: no credentials → 401, wrong key → 401,
// admin key → 200 (unchanged Phase 3 behaviour), a JWT whose role lacks
// the permission → 403, a JWT whose role holds it → 200.

beforeEach(async () => {
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.employee.deleteMany(); // Employee rows FK-reference users (seed creates one)
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});

let seq = 0;
async function tokenForRole(role: string): Promise<string> {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      firstName: "Role",
      lastName: role,
      email: `role-${seq}@example.com`,
      role: role as UserRole,
      passwordHash: "$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva",
    },
  });
  return issueToken(userJson(user));
}

describe("RBAC permission map (unit)", () => {
  it("defines exactly the 15 spec roles, each with at least one permission", () => {
    expect(ROLES.length).toBe(15);
    for (const role of ROLES) {
      expect(ROLE_PERMISSIONS[role].length).toBeGreaterThan(0);
    }
  });

  it("SUPER_ADMINISTRATOR holds every permission; ADMINISTRATOR all but admin:settings", () => {
    expect(permissionsForRole("SUPER_ADMINISTRATOR")).toEqual([...PERMISSIONS]);
    expect(hasPermission("ADMINISTRATOR", "admin:dashboard")).toBe(true);
    expect(hasPermission("ADMINISTRATOR", "admin:audit")).toBe(true);
    expect(hasPermission("ADMINISTRATOR", "admin:settings")).toBe(false);
  });

  it("matches the roadmap §4.2 grants for representative roles", () => {
    const grants: [string, Permission][] = [
      ["OPERATIONS_MANAGER", "admin:dashboard"],
      ["OPERATIONS_MANAGER", "flights:write"],
      ["OPERATIONS_MANAGER", "crew:assign"],
      ["FLIGHT_OPERATIONS_OFFICER", "flights:status"],
      ["AIRPORT_MANAGER", "boarding:validate"],
      ["CHECK_IN_OFFICER", "passengers:read"],
      ["CHECK_IN_OFFICER", "checkin:perform-any"],
      ["BOARDING_OFFICER", "boarding:validate"],
      ["FLEET_MANAGER", "fleet:write"],
      ["MAINTENANCE_PERSONNEL", "maintenance:write"],
      ["HR_MANAGER", "employees:write"],
      ["HR_MANAGER", "admin:audit"],
      ["FINANCE_MANAGER", "refunds:approve"],
      ["FINANCE_MANAGER", "reports:export"],
      ["CUSTOMER_SERVICE_REPRESENTATIVE", "support:manage"],
      ["CUSTOMER_SERVICE_REPRESENTATIVE", "passengers:read"],
      ["PILOT", "flights:read"],
      ["CABIN_CREW", "flights:read"],
      ["PASSENGER", "bookings:create"],
      ["PASSENGER", "checkin:perform-own"],
    ];
    for (const [role, perm] of grants) expect(hasPermission(role, perm)).toBe(true);
  });

  it("denies permissions outside each role's scope", () => {
    const denials: [string, Permission][] = [
      ["PASSENGER", "admin:dashboard"],
      ["PASSENGER", "passengers:read"],
      ["PASSENGER", "bookings:read-all"],
      ["PILOT", "admin:dashboard"],
      ["CHECK_IN_OFFICER", "admin:dashboard"],
      ["FINANCE_MANAGER", "passengers:read"],
      ["OPERATIONS_MANAGER", "admin:audit"],
      ["FLEET_MANAGER", "employees:write"],
      ["HR_MANAGER", "flights:write"],
    ];
    for (const [role, perm] of denials) expect(hasPermission(role, perm)).toBe(false);
  });

  it("treats legacy ADMIN as ADMINISTRATOR and unknown roles as permissionless", () => {
    expect(canonicalRole("ADMIN")).toBe("ADMINISTRATOR");
    expect(hasPermission("ADMIN", "admin:dashboard")).toBe(true);
    expect(canonicalRole("WIZARD")).toBeNull();
    expect(permissionsForRole("WIZARD")).toEqual([]);
    expect(permissionsForRole(null)).toEqual([]);
  });
});

describe("authorization matrix — GET /api/admin/stats (admin:dashboard)", () => {
  it("401 with no credentials and with a wrong admin key", async () => {
    const none = await request(app).get("/api/admin/stats");
    expect(none.status).toBe(401);
    expect(none.body.error.code).toBe("ADMIN_KEY_REQUIRED");

    const wrong = await request(app).get("/api/admin/stats").set("x-admin-key", "not-the-key");
    expect(wrong.status).toBe(401);
  });

  it("200 with the admin key (Phase 3 behaviour preserved)", async () => {
    const res = await request(app).get("/api/admin/stats").set("x-admin-key", ADMIN_API_KEY);
    expect(res.status).toBe(200);
  });

  it("200 for staff roles holding admin:dashboard, incl. legacy ADMIN", async () => {
    for (const role of ["SUPER_ADMINISTRATOR", "ADMINISTRATOR", "OPERATIONS_MANAGER", "AIRPORT_MANAGER", "ADMIN"]) {
      const token = await tokenForRole(role);
      const res = await request(app).get("/api/admin/stats").set("Authorization", `Bearer ${token}`);
      expect(res.status, role).toBe(200);
    }
  });

  it("403 for authenticated roles without admin:dashboard", async () => {
    for (const role of ["PASSENGER", "PILOT", "CHECK_IN_OFFICER", "FINANCE_MANAGER", "FLEET_MANAGER"]) {
      const token = await tokenForRole(role);
      const res = await request(app).get("/api/admin/stats").set("Authorization", `Bearer ${token}`);
      expect(res.status, role).toBe(403);
      expect(res.body.error.code).toBe("PERMISSION_DENIED");
    }
  });

  it("403 for a role without the permission and 401 for a garbage token", async () => {
    // Phase 6 note: this test previously stored a user with the
    // made-up role "WIZARD" to prove unknown roles fail closed. The
    // PostgreSQL UserRole enum now makes such a row impossible to
    // store at all — the fail-closed unit behaviour is still covered
    // above (canonicalRole("WIZARD") === null) — so the API-level
    // check uses a real role that simply lacks admin:dashboard.
    const token = await tokenForRole("PILOT");
    const res = await request(app).get("/api/admin/stats").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(403);

    const garbage = await request(app).get("/api/admin/stats").set("Authorization", "Bearer not-a-token");
    expect(garbage.status).toBe(401);
  });
});

describe("authorization matrix — GET /api/admin/passengers (passengers:read)", () => {
  it("401 unauthenticated; 403 for PASSENGER and FINANCE_MANAGER; 200 for key, CSR and Check-in Officer", async () => {
    const none = await request(app).get("/api/admin/passengers");
    expect(none.status).toBe(401);

    const key = await request(app).get("/api/admin/passengers").set("x-admin-key", ADMIN_API_KEY);
    expect(key.status).toBe(200);

    for (const role of ["CUSTOMER_SERVICE_REPRESENTATIVE", "CHECK_IN_OFFICER", "SUPER_ADMINISTRATOR"]) {
      const token = await tokenForRole(role);
      const res = await request(app).get("/api/admin/passengers").set("Authorization", `Bearer ${token}`);
      expect(res.status, role).toBe(200);
    }
    for (const role of ["PASSENGER", "FINANCE_MANAGER", "PILOT"]) {
      const token = await tokenForRole(role);
      const res = await request(app).get("/api/admin/passengers").set("Authorization", `Bearer ${token}`);
      expect(res.status, role).toBe(403);
    }
  });

  it("lists and searches passengers without ever exposing passwordHash", async () => {
    await prisma.user.create({
      data: { firstName: "Adaeze", lastName: "Search", email: "adaeze@example.com", role: "PASSENGER", passwordHash: "$2a$10$somehashsomehashsomehashsomehashsomehashsomeha" },
    });
    await prisma.user.create({
      data: { firstName: "Bello", lastName: "Other", email: "bello@example.com", role: "PASSENGER" },
    });

    const all = await request(app).get("/api/admin/passengers").set("x-admin-key", ADMIN_API_KEY);
    expect(all.status).toBe(200);
    expect(all.body.passengers.length).toBe(2);
    expect(JSON.stringify(all.body)).not.toContain("passwordHash");
    expect(JSON.stringify(all.body)).not.toContain("somehash");

    const found = await request(app)
      .get("/api/admin/passengers")
      .query({ q: "adaeze" })
      .set("x-admin-key", ADMIN_API_KEY);
    expect(found.body.passengers.length).toBe(1);
    expect(found.body.passengers[0].email).toBe("adaeze@example.com");
    expect(found.body.passengers[0].bookingsCount).toBe(0);
    expect(found.body.passengers[0].hasAccount).toBe(true);
  });
});

describe("audit logging", () => {
  it("records a passengers.list entry for a staff actor and for the admin key", async () => {
    const token = await tokenForRole("CUSTOMER_SERVICE_REPRESENTATIVE");
    const me = await prisma.user.findFirst({ where: { role: "CUSTOMER_SERVICE_REPRESENTATIVE" } });
    await request(app).get("/api/admin/passengers").set("Authorization", `Bearer ${token}`);
    await request(app).get("/api/admin/passengers").set("x-admin-key", ADMIN_API_KEY);

    const logs = await prisma.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(logs.length).toBe(2);
    expect(logs[0].action).toBe("passengers.list");
    expect(logs[0].entity).toBe("User");
    expect(logs[0].actor).toBe(me!.id);
    expect(logs[0].actorRole).toBe("CUSTOMER_SERVICE_REPRESENTATIVE");
    expect(JSON.parse(logs[0].metadata!).returned).toBeGreaterThanOrEqual(1);
    expect(logs[1].actor).toBe("admin-key");
  });

  it("GET /api/admin/audit-logs: 401 none, 403 without admin:audit, 200 for HR_MANAGER and key", async () => {
    await request(app).get("/api/admin/passengers").set("x-admin-key", ADMIN_API_KEY);

    const none = await request(app).get("/api/admin/audit-logs");
    expect(none.status).toBe(401);

    const opsToken = await tokenForRole("OPERATIONS_MANAGER");
    const ops = await request(app).get("/api/admin/audit-logs").set("Authorization", `Bearer ${opsToken}`);
    expect(ops.status).toBe(403);

    const hrToken = await tokenForRole("HR_MANAGER");
    const hr = await request(app).get("/api/admin/audit-logs").set("Authorization", `Bearer ${hrToken}`);
    expect(hr.status).toBe(200);
    expect(hr.body.auditLogs.length).toBeGreaterThanOrEqual(1);
    expect(hr.body.auditLogs[0].action).toBe("passengers.list");
    expect(hr.body.auditLogs[0].metadata.returned).toBeGreaterThanOrEqual(0);

    const key = await request(app).get("/api/admin/audit-logs").set("x-admin-key", ADMIN_API_KEY);
    expect(key.status).toBe(200);
  });
});

// Phase 2 completion: the matrix extended to the remaining protected
// admin endpoints. Both are gated by admin:dashboard, same as stats.
describe("authorization matrix — GET /api/admin/flights and /api/admin/bookings (admin:dashboard)", () => {
  for (const path of ["/api/admin/flights", "/api/admin/bookings"]) {
    it(`${path}: 401 none/wrong key, 200 key + dashboard roles, 403 for roles without admin:dashboard`, async () => {
      const none = await request(app).get(path);
      expect(none.status).toBe(401);
      expect(none.body.error.code).toBe("ADMIN_KEY_REQUIRED");

      const wrong = await request(app).get(path).set("x-admin-key", "not-the-key");
      expect(wrong.status).toBe(401);

      const key = await request(app).get(path).set("x-admin-key", ADMIN_API_KEY);
      expect(key.status).toBe(200);

      for (const role of ["SUPER_ADMINISTRATOR", "ADMINISTRATOR", "OPERATIONS_MANAGER", "AIRPORT_MANAGER"]) {
        const token = await tokenForRole(role);
        const res = await request(app).get(path).set("Authorization", `Bearer ${token}`);
        expect(res.status, `${path} ${role}`).toBe(200);
      }
      for (const role of ["PASSENGER", "PILOT", "CHECK_IN_OFFICER", "FINANCE_MANAGER", "HR_MANAGER", "FLEET_MANAGER"]) {
        const token = await tokenForRole(role);
        const res = await request(app).get(path).set("Authorization", `Bearer ${token}`);
        expect(res.status, `${path} ${role}`).toBe(403);
        expect(res.body.error.code).toBe("PERMISSION_DENIED");
      }
    });
  }
});
