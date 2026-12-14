// Initial administrator bootstrap — first staff sign-in without the
// shared admin API key.
//
// When INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD (>= 12 characters)
// are set in the environment, server start creates that account — or
// promotes the existing account with that email — to
// SUPER_ADMINISTRATOR, so the owner can sign in at /admin with email +
// password (POST /api/auth/login) and then create further staff
// accounts from the console.
//
// Safety rules:
//   - No password is ever hard-coded or logged; the password comes only
//     from the environment and is stored as a bcrypt hash.
//   - An existing account's password is replaced ONLY when
//     INITIAL_ADMIN_RESET_PASSWORD=true. Otherwise promoting an
//     existing account leaves its current password untouched (so a
//     restart can never silently reset a credential).
//   - While the variables stay set, every restart re-asserts the
//     SUPER_ADMINISTRATOR role for that email. Remove
//     INITIAL_ADMIN_EMAIL / INITIAL_ADMIN_PASSWORD from the environment
//     after the first successful sign-in; re-add them (with
//     INITIAL_ADMIN_RESET_PASSWORD=true) only to recover access.
//   - Misconfiguration (one variable without the other, invalid email,
//     short password) is logged as an error and bootstrap is skipped —
//     the passenger site still starts.
import { hashPassword } from "./auth";
import { generateEmployeeId } from "./employees";
import { prisma } from "./prisma";

export interface InitialAdminConfig {
  email: string;
  password: string;
  resetPassword: boolean;
  firstName: string;
  lastName: string;
}

export type InitialAdminParse =
  | { status: "disabled" }
  | { status: "invalid"; reason: string }
  | { status: "configured"; config: InitialAdminConfig };

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const INITIAL_ADMIN_MIN_PASSWORD_LENGTH = 12;

// Pure env parsing, kept separate from the database work so it can be
// unit-tested without a database.
export function parseInitialAdminConfig(
  env: Record<string, string | undefined>,
): InitialAdminParse {
  const email = env.INITIAL_ADMIN_EMAIL?.trim() ?? "";
  const password = env.INITIAL_ADMIN_PASSWORD ?? "";
  if (!email && !password) return { status: "disabled" };
  if (!email || !password) {
    return {
      status: "invalid",
      reason: "INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD must be set together",
    };
  }
  if (!EMAIL_RE.test(email)) {
    return { status: "invalid", reason: "INITIAL_ADMIN_EMAIL is not a valid email address" };
  }
  if (password.length < INITIAL_ADMIN_MIN_PASSWORD_LENGTH) {
    return {
      status: "invalid",
      reason: `INITIAL_ADMIN_PASSWORD must be at least ${INITIAL_ADMIN_MIN_PASSWORD_LENGTH} characters`,
    };
  }
  return {
    status: "configured",
    config: {
      email,
      password,
      resetPassword: env.INITIAL_ADMIN_RESET_PASSWORD?.trim().toLowerCase() === "true",
      firstName: env.INITIAL_ADMIN_FIRST_NAME?.trim() || "Skyline",
      lastName: env.INITIAL_ADMIN_LAST_NAME?.trim() || "Administrator",
    },
  };
}

export interface ExistingInitialAdmin {
  id: string;
  role: string;
  passwordHash: string | null;
}

// Pure decision: what a bootstrap run should do to the account.
// The password is set for a brand-new account, or for an existing
// account only when a reset was explicitly requested.
export function planInitialAdmin(
  existing: ExistingInitialAdmin | null,
  config: InitialAdminConfig,
): { create: boolean; setPassword: boolean } {
  if (!existing) return { create: true, setPassword: true };
  return { create: false, setPassword: config.resetPassword };
}

// Minimal database surface, injectable so tests can use an in-memory
// fake instead of a real database.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbCall = (args: any) => Promise<any>;
export interface InitialAdminDb {
  user: { findFirst: DbCall; create: DbCall; update: DbCall };
  employee: { findUnique: DbCall; create: DbCall; update: DbCall };
}

export interface InitialAdminLogger {
  info: (message: string) => void;
  error: (message: string) => void;
}

export type InitialAdminResult =
  | { status: "disabled" }
  | { status: "invalid"; reason: string }
  | {
      status: "created" | "promoted";
      email: string;
      passwordSet: boolean;
      // True when the account existed without any password and no reset
      // was requested, so it still cannot sign in until a reset run.
      passwordMissing: boolean;
    };

export async function ensureInitialAdmin(
  env: Record<string, string | undefined> = process.env,
  db: InitialAdminDb = prisma as unknown as InitialAdminDb,
  logger: InitialAdminLogger = console,
  hash: (plain: string) => Promise<string> = hashPassword,
): Promise<InitialAdminResult> {
  const parsed = parseInitialAdminConfig(env);
  if (parsed.status === "disabled") return { status: "disabled" };
  if (parsed.status === "invalid") {
    logger.error(`Initial admin bootstrap skipped: ${parsed.reason}.`);
    return { status: "invalid", reason: parsed.reason };
  }
  const { config } = parsed;

  // Case-insensitive lookup so an existing account is promoted rather
  // than duplicated when the env email's casing differs. (Sign-in
  // itself matches the stored email exactly, as everywhere else.)
  const existing: ExistingInitialAdmin | null = await db.user.findFirst({
    where: { email: { equals: config.email, mode: "insensitive" } },
  });
  const plan = planInitialAdmin(existing, config);
  const passwordHash = plan.setPassword ? await hash(config.password) : undefined;

  const user = plan.create
    ? await db.user.create({
        data: {
          firstName: config.firstName,
          lastName: config.lastName,
          email: config.email,
          passwordHash,
          role: "SUPER_ADMINISTRATOR",
        },
      })
    : await db.user.update({
        where: { id: existing!.id },
        data: {
          role: "SUPER_ADMINISTRATOR",
          ...(plan.setPassword ? { passwordHash } : {}),
        },
      });

  // A staff account is a User plus its 1:1 Employee profile; make sure
  // the profile exists (and is active) so the administrator appears in
  // the console's Staff roster like every other staff account.
  const employee = await db.employee.findUnique({ where: { userId: user.id } });
  if (!employee) {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await db.employee.create({
          data: {
            userId: user.id,
            employeeId: generateEmployeeId(),
            department: "Administration",
            position: "Super Administrator",
            category: "ADMINISTRATION",
            status: "ACTIVE",
          },
        });
        lastError = null;
        break;
      } catch (err) {
        lastError = err; // employeeId collision — retry with a fresh id
      }
    }
    if (lastError) throw lastError;
  } else if (employee.status !== "ACTIVE") {
    await db.employee.update({ where: { id: employee.id }, data: { status: "ACTIVE" } });
  }

  const passwordMissing = !plan.create && !existing!.passwordHash && !plan.setPassword;
  logger.info(
    `Initial admin bootstrap: ${plan.create ? "created" : "promoted"} ${config.email} ` +
      `as SUPER_ADMINISTRATOR${plan.setPassword ? " (password set from environment)" : ""}.`,
  );
  if (passwordMissing) {
    logger.error(
      `Initial admin bootstrap: ${config.email} has no password yet and ` +
        "INITIAL_ADMIN_RESET_PASSWORD is not true, so it cannot sign in. " +
        "Set INITIAL_ADMIN_RESET_PASSWORD=true and restart to set its password.",
    );
  }
  return {
    status: plan.create ? "created" : "promoted",
    email: config.email,
    passwordSet: plan.setPassword,
    passwordMissing,
  };
}
