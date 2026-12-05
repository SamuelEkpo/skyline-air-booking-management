import type { UserRole } from "@prisma/client";
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY, hashPassword, issueToken, userJson } from "../src/auth";

// Phase 2 completion — staff accounts & employee management
// (spec Module I, roadmap §4.3 step 2, §5 Phase 2 items 3–4).
//
// A staff account is a User (staff role + bcrypt hash) with a 1:1
// Employee profile. Creation/update are gated by employees:write, reads
// by employees:read, and only a Super Administrator (or the break-glass
// admin key) may create or modify a Super Administrator account.

beforeEach(async () => {
  await prisma.refund.deleteMany(); // refunds reference payments (FK) — completion-pass cleanup fix
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
});

// Other suites' beforeEach blocks delete users; leave no Employee rows
// behind to trip their foreign keys. Bookings left by other suites
// reference users, so clear them (and their dependents) first —
// the same order as this file's beforeEach.
afterAll(async () => {
  await prisma.refund.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.user.deleteMany();
});

let seq = 0;
async function tokenForRole(role: string): Promise<string> {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      firstName: "Role",
      lastName: role,
      email: `staff-role-${seq}@example.com`,
      role: role as UserRole,
      passwordHash: await hashPassword("password123"),
    },
  });
  return issueToken(userJson(user));
}

const newStaff = {
  firstName: "Ngozi",
  lastName: "Osei",
  email: "ngozi.osei@skylineair.example",
  password: "checkin-pass-1",
  role: "CHECK_IN_OFFICER",
  department: "Airport Operations",
  position: "Check-in Officer",
  category: "GROUND_OPERATIONS",
};

async function createStaffViaKey(overrides: Record<string, unknown> = {}) {
  return request(app)
    .post("/api/admin/employees")
    .set("x-admin-key", ADMIN_API_KEY)
    .send({ ...newStaff, ...overrides });
}

describe("POST /api/admin/employees — create staff account", () => {
  it("201: creates the user (bcrypt hash, staff role) and the Employee profile; the password hash is never returned", async () => {
    const res = await createStaffViaKey();
    expect(res.status).toBe(201);
    const emp = res.body.employee;
    expect(emp.employeeId).toMatch(/^EMP-[A-Z0-9]{6}$/);
    expect(emp.department).toBe("Airport Operations");
    expect(emp.category).toBe("GROUND_OPERATIONS");
    expect(emp.status).toBe("ACTIVE");
    expect(emp.user.email).toBe(newStaff.email);
    expect(emp.user.role).toBe("CHECK_IN_OFFICER");
    expect(JSON.stringify(res.body)).not.toContain("passwordHash");
    expect(JSON.stringify(res.body)).not.toContain(newStaff.password);

    const stored = await prisma.user.findUnique({ where: { email: newStaff.email } });
    expect(stored?.passwordHash).toBeTruthy();
    expect(stored?.passwordHash).not.toBe(newStaff.password);
    expect(stored?.passwordHash?.startsWith("$2")).toBe(true);
  });

  it("400 on invalid input: passenger role, bad category, short password, bad email, missing department", async () => {
    for (const overrides of [
      { role: "PASSENGER" },
      { role: "WIZARD" },
      { category: "JANITORIAL" },
      { password: "short" },
      { email: "not-an-email" },
      { department: "" },
      { status: "RETIRED" },
    ]) {
      const res = await createStaffViaKey(overrides);
      expect(res.status, JSON.stringify(overrides)).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }
    expect(await prisma.employee.count()).toBe(0);
  });

  it("409 when the email is already in use", async () => {
    await createStaffViaKey();
    const res = await createStaffViaKey({ firstName: "Other" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("writes a staff.create audit entry without the password", async () => {
    await createStaffViaKey();
    const logs = await prisma.auditLog.findMany({ where: { action: "staff.create" } });
    expect(logs.length).toBe(1);
    expect(logs[0].actor).toBe("admin-key");
    expect(logs[0].entity).toBe("Employee");
    expect(JSON.parse(logs[0].metadata!).role).toBe("CHECK_IN_OFFICER");
    expect(logs[0].metadata).not.toContain(newStaff.password);
  });
});

describe("staff sign-in (existing /api/auth/login — no separate staff login)", () => {
  it("a created staff member can sign in; the token carries the role and unlocks its permissions", async () => {
    await createStaffViaKey();

    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: newStaff.email, password: newStaff.password });
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe("CHECK_IN_OFFICER");

    const me = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe("CHECK_IN_OFFICER");

    // Check-in Officers hold passengers:read but not admin:dashboard.
    const passengers = await request(app)
      .get("/api/admin/passengers")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(passengers.status).toBe(200);
    const stats = await request(app)
      .get("/api/admin/stats")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(stats.status).toBe(403);
  });

  it("wrong staff password is a generic 401", async () => {
    await createStaffViaKey();
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: newStaff.email, password: "wrong-password" });
    expect(login.status).toBe(401);
    expect(login.body.error.code).toBe("INVALID_CREDENTIALS");
  });
});

describe("authorization matrix — /api/admin/employees", () => {
  it("reads (employees:read): 401 none; 200 key, SUPER_ADMINISTRATOR, ADMINISTRATOR, HR_MANAGER; 403 for roles without the permission", async () => {
    const none = await request(app).get("/api/admin/employees");
    expect(none.status).toBe(401);

    const key = await request(app).get("/api/admin/employees").set("x-admin-key", ADMIN_API_KEY);
    expect(key.status).toBe(200);

    for (const role of ["SUPER_ADMINISTRATOR", "ADMINISTRATOR", "HR_MANAGER"]) {
      const token = await tokenForRole(role);
      const res = await request(app).get("/api/admin/employees").set("Authorization", `Bearer ${token}`);
      expect(res.status, role).toBe(200);
    }
    for (const role of ["PASSENGER", "PILOT", "FINANCE_MANAGER", "OPERATIONS_MANAGER", "CHECK_IN_OFFICER"]) {
      const token = await tokenForRole(role);
      const res = await request(app).get("/api/admin/employees").set("Authorization", `Bearer ${token}`);
      expect(res.status, role).toBe(403);
      expect(res.body.error.code).toBe("PERMISSION_DENIED");
    }
  });

  it("writes (employees:write): HR_MANAGER and ADMINISTRATOR may create; PASSENGER and FINANCE_MANAGER may not", async () => {
    for (const role of ["HR_MANAGER", "ADMINISTRATOR"]) {
      const token = await tokenForRole(role);
      const res = await request(app)
        .post("/api/admin/employees")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...newStaff, email: `by-${role.toLowerCase()}@skylineair.example` });
      expect(res.status, role).toBe(201);
    }
    for (const role of ["PASSENGER", "FINANCE_MANAGER", "PILOT"]) {
      const token = await tokenForRole(role);
      const res = await request(app)
        .post("/api/admin/employees")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...newStaff, email: `denied-${role.toLowerCase()}@skylineair.example` });
      expect(res.status, role).toBe(403);
    }
  });
});

describe("Super Administrator protection (roadmap §4.2)", () => {
  it("an ADMINISTRATOR or HR_MANAGER cannot create a SUPER_ADMINISTRATOR; a SUPER_ADMINISTRATOR and the admin key can", async () => {
    for (const role of ["ADMINISTRATOR", "HR_MANAGER"]) {
      const token = await tokenForRole(role);
      const res = await request(app)
        .post("/api/admin/employees")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...newStaff, email: `sa-by-${role.toLowerCase()}@skylineair.example`, role: "SUPER_ADMINISTRATOR" });
      expect(res.status, role).toBe(403);
      expect(res.body.error.code).toBe("SUPER_ADMIN_GRANT_DENIED");
    }

    const superToken = await tokenForRole("SUPER_ADMINISTRATOR");
    const bySuper = await request(app)
      .post("/api/admin/employees")
      .set("Authorization", `Bearer ${superToken}`)
      .send({ ...newStaff, email: "sa-by-super@skylineair.example", role: "SUPER_ADMINISTRATOR" });
    expect(bySuper.status).toBe(201);

    const byKey = await createStaffViaKey({ email: "sa-by-key@skylineair.example", role: "SUPER_ADMINISTRATOR" });
    expect(byKey.status).toBe(201);
  });

  it("a non-Super-Administrator cannot modify an existing Super Administrator account", async () => {
    const created = await createStaffViaKey({ email: "the-super@skylineair.example", role: "SUPER_ADMINISTRATOR" });
    const id = created.body.employee.id;

    const adminToken = await tokenForRole("ADMINISTRATOR");
    const res = await request(app)
      .patch(`/api/admin/employees/${id}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "SUSPENDED" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("SUPER_ADMIN_GRANT_DENIED");

    const byKey = await request(app)
      .patch(`/api/admin/employees/${id}`)
      .set("x-admin-key", ADMIN_API_KEY)
      .send({ status: "ON_LEAVE" });
    expect(byKey.status).toBe(200);
    expect(byKey.body.employee.status).toBe("ON_LEAVE");
  });
});

describe("GET list/search and GET one", () => {
  it("lists employees, searches by name/email/employeeId, and 404s an unknown id", async () => {
    const a = await createStaffViaKey();
    await createStaffViaKey({
      firstName: "Tunde", lastName: "Bakare", email: "tunde.b@skylineair.example",
      role: "FINANCE_MANAGER", category: "FINANCE", department: "Finance", position: "Finance Manager",
    });

    const all = await request(app).get("/api/admin/employees").set("x-admin-key", ADMIN_API_KEY);
    expect(all.status).toBe(200);
    expect(all.body.employees.length).toBe(2);
    expect(JSON.stringify(all.body)).not.toContain("passwordHash");

    const byId = await request(app)
      .get("/api/admin/employees")
      .query({ q: a.body.employee.employeeId })
      .set("x-admin-key", ADMIN_API_KEY);
    expect(byId.body.employees.length).toBe(1);
    expect(byId.body.employees[0].user.email).toBe(newStaff.email);

    const byName = await request(app)
      .get("/api/admin/employees")
      .query({ q: "tunde" })
      .set("x-admin-key", ADMIN_API_KEY);
    expect(byName.body.employees.length).toBe(1);

    const one = await request(app)
      .get(`/api/admin/employees/${a.body.employee.id}`)
      .set("x-admin-key", ADMIN_API_KEY);
    expect(one.status).toBe(200);
    expect(one.body.employee.employeeId).toBe(a.body.employee.employeeId);

    const missing = await request(app)
      .get("/api/admin/employees/does-not-exist")
      .set("x-admin-key", ADMIN_API_KEY);
    expect(missing.status).toBe(404);
  });
});

describe("PATCH /api/admin/employees/:id — update staff account", () => {
  it("updates profile, status and role; the change is effective for RBAC immediately", async () => {
    const created = await createStaffViaKey();
    const id = created.body.employee.id;

    const res = await request(app)
      .patch(`/api/admin/employees/${id}`)
      .set("x-admin-key", ADMIN_API_KEY)
      .send({ position: "Senior Check-in Officer", status: "ON_LEAVE", role: "BOARDING_OFFICER", department: "Airport Operations" });
    expect(res.status).toBe(200);
    expect(res.body.employee.position).toBe("Senior Check-in Officer");
    expect(res.body.employee.status).toBe("ON_LEAVE");
    expect(res.body.employee.user.role).toBe("BOARDING_OFFICER");

    const logs = await prisma.auditLog.findMany({ where: { action: "staff.update" } });
    expect(logs.length).toBe(1);
    expect(JSON.parse(logs[0].metadata!).fields).toEqual(
      expect.arrayContaining(["position", "status", "role"]),
    );
  });

  it("password reset: the new password signs in, the old one does not, and neither is logged", async () => {
    const created = await createStaffViaKey();
    const id = created.body.employee.id;

    const res = await request(app)
      .patch(`/api/admin/employees/${id}`)
      .set("x-admin-key", ADMIN_API_KEY)
      .send({ password: "brand-new-pass-2" });
    expect(res.status).toBe(200);

    const oldLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: newStaff.email, password: newStaff.password });
    expect(oldLogin.status).toBe(401);
    const newLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: newStaff.email, password: "brand-new-pass-2" });
    expect(newLogin.status).toBe(200);

    const logs = await prisma.auditLog.findMany({ where: { action: "staff.update" } });
    expect(logs[0].metadata).not.toContain("brand-new-pass-2");
    expect(JSON.parse(logs[0].metadata!).fields).toEqual(["password"]);
  });

  it("400 on invalid fields, 400 on an empty update, 409 on an email clash, 404 on an unknown id", async () => {
    const created = await createStaffViaKey();
    const id = created.body.employee.id;
    await createStaffViaKey({ email: "someone-else@skylineair.example" });

    const badRole = await request(app)
      .patch(`/api/admin/employees/${id}`)
      .set("x-admin-key", ADMIN_API_KEY)
      .send({ role: "PASSENGER" });
    expect(badRole.status).toBe(400);

    const empty = await request(app)
      .patch(`/api/admin/employees/${id}`)
      .set("x-admin-key", ADMIN_API_KEY)
      .send({});
    expect(empty.status).toBe(400);

    const clash = await request(app)
      .patch(`/api/admin/employees/${id}`)
      .set("x-admin-key", ADMIN_API_KEY)
      .send({ email: "someone-else@skylineair.example" });
    expect(clash.status).toBe(409);

    const missing = await request(app)
      .patch("/api/admin/employees/does-not-exist")
      .set("x-admin-key", ADMIN_API_KEY)
      .send({ status: "ACTIVE" });
    expect(missing.status).toBe(404);
  });
});
