import { describe, it, expect } from "vitest";
import {
  ensureInitialAdmin,
  parseInitialAdminConfig,
  planInitialAdmin,
  type InitialAdminDb,
} from "../src/initial-admin";
import { verifyPassword } from "../src/auth";

// Initial administrator bootstrap (src/initial-admin.ts): the env-based
// create-or-promote that lets the owner sign in at /admin with email +
// password instead of the shared admin API key. These tests run
// against an in-memory fake of the minimal database surface, so they
// need no database; the staff JWT/RBAC behaviour after sign-in is
// covered by tests/rbac.test.ts.

const PASSWORD = "correct-horse-battery"; // test fixture only, >= 12 chars

type FakeUser = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  passwordHash: string | null;
  role: string;
};
type FakeEmployee = {
  id: string;
  userId: string;
  employeeId: string;
  department: string;
  position: string;
  category: string;
  status: string;
};

function fakeDb(seedUsers: FakeUser[] = [], seedEmployees: FakeEmployee[] = []) {
  const users = [...seedUsers];
  const employees = [...seedEmployees];
  let seq = 0;
  const db: InitialAdminDb = {
    user: {
      findFirst: async ({ where }) => {
        const wanted = String(where.email.equals).toLowerCase();
        return users.find((u) => u.email.toLowerCase() === wanted) ?? null;
      },
      create: async ({ data }) => {
        seq += 1;
        const user = { id: `user-${seq}`, passwordHash: null, ...data };
        users.push(user);
        return user;
      },
      update: async ({ where, data }) => {
        const user = users.find((u) => u.id === where.id)!;
        Object.assign(user, data);
        return user;
      },
    },
    employee: {
      findUnique: async ({ where }) =>
        employees.find((e) => e.userId === where.userId) ?? null,
      create: async ({ data }) => {
        seq += 1;
        const employee = { id: `emp-${seq}`, ...data };
        employees.push(employee);
        return employee;
      },
      update: async ({ where, data }) => {
        const employee = employees.find((e) => e.id === where.id)!;
        Object.assign(employee, data);
        return employee;
      },
    },
  };
  return { db, users, employees };
}

const silentLogger = { info: () => {}, error: () => {} };

describe("parseInitialAdminConfig", () => {
  it("is disabled when neither variable is set", () => {
    expect(parseInitialAdminConfig({})).toEqual({ status: "disabled" });
    expect(
      parseInitialAdminConfig({ INITIAL_ADMIN_EMAIL: "  ", INITIAL_ADMIN_PASSWORD: "" }),
    ).toEqual({ status: "disabled" });
  });

  it("rejects one variable without the other, a bad email, and a short password", () => {
    expect(parseInitialAdminConfig({ INITIAL_ADMIN_EMAIL: "a@b.example" }).status).toBe("invalid");
    expect(parseInitialAdminConfig({ INITIAL_ADMIN_PASSWORD: PASSWORD }).status).toBe("invalid");
    expect(
      parseInitialAdminConfig({ INITIAL_ADMIN_EMAIL: "not-an-email", INITIAL_ADMIN_PASSWORD: PASSWORD }).status,
    ).toBe("invalid");
    expect(
      parseInitialAdminConfig({ INITIAL_ADMIN_EMAIL: "a@b.example", INITIAL_ADMIN_PASSWORD: "short" }).status,
    ).toBe("invalid");
  });

  it("accepts a valid pair and parses the reset flag strictly", () => {
    const parsed = parseInitialAdminConfig({
      INITIAL_ADMIN_EMAIL: " owner@skyline.example ",
      INITIAL_ADMIN_PASSWORD: PASSWORD,
      INITIAL_ADMIN_RESET_PASSWORD: "true",
    });
    expect(parsed.status).toBe("configured");
    if (parsed.status === "configured") {
      expect(parsed.config.email).toBe("owner@skyline.example");
      expect(parsed.config.resetPassword).toBe(true);
    }
    const noReset = parseInitialAdminConfig({
      INITIAL_ADMIN_EMAIL: "owner@skyline.example",
      INITIAL_ADMIN_PASSWORD: PASSWORD,
      INITIAL_ADMIN_RESET_PASSWORD: "yes",
    });
    if (noReset.status === "configured") expect(noReset.config.resetPassword).toBe(false);
  });
});

describe("planInitialAdmin", () => {
  const config = {
    email: "owner@skyline.example",
    password: PASSWORD,
    resetPassword: false,
    firstName: "Skyline",
    lastName: "Administrator",
  };
  it("creates with a password, promotes without touching it, resets only on request", () => {
    expect(planInitialAdmin(null, config)).toEqual({ create: true, setPassword: true });
    const existing = { id: "u1", role: "PASSENGER", passwordHash: "$2a$10$existing" };
    expect(planInitialAdmin(existing, config)).toEqual({ create: false, setPassword: false });
    expect(planInitialAdmin(existing, { ...config, resetPassword: true })).toEqual({
      create: false,
      setPassword: true,
    });
  });
});

describe("ensureInitialAdmin", () => {
  it("creates a SUPER_ADMINISTRATOR with a bcrypt password and an employee profile", async () => {
    const { db, users, employees } = fakeDb();
    const logs: string[] = [];
    const result = await ensureInitialAdmin(
      { INITIAL_ADMIN_EMAIL: "owner@skyline.example", INITIAL_ADMIN_PASSWORD: PASSWORD },
      db,
      { info: (m) => logs.push(m), error: (m) => logs.push(m) },
    );
    expect(result).toMatchObject({ status: "created", passwordSet: true, passwordMissing: false });
    expect(users).toHaveLength(1);
    expect(users[0].role).toBe("SUPER_ADMINISTRATOR");
    expect(users[0].passwordHash).not.toBe(PASSWORD);
    // The stored hash is what POST /api/auth/login verifies against.
    await expect(verifyPassword(PASSWORD, users[0].passwordHash!)).resolves.toBe(true);
    await expect(verifyPassword("wrong-password", users[0].passwordHash!)).resolves.toBe(false);
    expect(employees).toHaveLength(1);
    expect(employees[0]).toMatchObject({ userId: users[0].id, category: "ADMINISTRATION", status: "ACTIVE" });
    expect(employees[0].employeeId).toMatch(/^EMP-[A-Z0-9]{6}$/);
    // Logs name the account but never the password or its hash.
    expect(logs.join("\n")).toContain("owner@skyline.example");
    expect(logs.join("\n")).not.toContain(PASSWORD);
    expect(logs.join("\n")).not.toContain(users[0].passwordHash);
  });

  it("promotes an existing account without replacing its password", async () => {
    const { db, users } = fakeDb([
      {
        id: "u1",
        firstName: "Sam",
        lastName: "Owner",
        email: "Owner@Skyline.example",
        passwordHash: "$2a$10$existinghash",
        role: "PASSENGER",
      },
    ]);
    const result = await ensureInitialAdmin(
      { INITIAL_ADMIN_EMAIL: "owner@skyline.example", INITIAL_ADMIN_PASSWORD: PASSWORD },
      db,
      silentLogger,
    );
    expect(result).toMatchObject({ status: "promoted", passwordSet: false, passwordMissing: false });
    expect(users).toHaveLength(1); // promoted, not duplicated (case-insensitive match)
    expect(users[0].role).toBe("SUPER_ADMINISTRATOR");
    expect(users[0].passwordHash).toBe("$2a$10$existinghash");
  });

  it("replaces the password only when INITIAL_ADMIN_RESET_PASSWORD=true", async () => {
    const { db, users } = fakeDb([
      {
        id: "u1",
        firstName: "Ops",
        lastName: "Manager",
        email: "ops@skylineair.example",
        passwordHash: null,
        role: "ADMIN",
      },
    ]);
    const env = { INITIAL_ADMIN_EMAIL: "ops@skylineair.example", INITIAL_ADMIN_PASSWORD: PASSWORD };
    // Without the reset flag a password-less account is promoted but
    // still cannot sign in, and the result says so plainly.
    const first = await ensureInitialAdmin(env, db, silentLogger);
    expect(first).toMatchObject({ status: "promoted", passwordSet: false, passwordMissing: true });
    expect(users[0].passwordHash).toBeNull();

    const second = await ensureInitialAdmin(
      { ...env, INITIAL_ADMIN_RESET_PASSWORD: "true" },
      db,
      silentLogger,
    );
    expect(second).toMatchObject({ status: "promoted", passwordSet: true, passwordMissing: false });
    await expect(verifyPassword(PASSWORD, users[0].passwordHash!)).resolves.toBe(true);
  });

  it("does nothing when unconfigured, and skips (without throwing) when misconfigured", async () => {
    const { db, users } = fakeDb();
    await expect(ensureInitialAdmin({}, db, silentLogger)).resolves.toEqual({ status: "disabled" });
    const invalid = await ensureInitialAdmin(
      { INITIAL_ADMIN_EMAIL: "owner@skyline.example", INITIAL_ADMIN_PASSWORD: "short" },
      db,
      silentLogger,
    );
    expect(invalid.status).toBe("invalid");
    expect(users).toHaveLength(0);
  });
});
