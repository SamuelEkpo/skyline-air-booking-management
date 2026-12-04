// Phase 3 — authentication & admin protection.
//
// Passenger accounts: bcrypt password hashes (bcryptjs) + JWT bearer
// tokens (jsonwebtoken, HS256). Admin endpoints: a static API key sent in
// the `x-admin-key` header, compared in constant time.
//
// Secrets come from the environment; the fallbacks below are DOCUMENTED
// DEVELOPMENT DEFAULTS ONLY (see docs/BUILD_NOTES.md and .env.example) —
// set real JWT_SECRET / ADMIN_API_KEY values in any deployed environment.
import { Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { timingSafeEqual } from "crypto";
import { prisma } from "./prisma";

export const JWT_SECRET = process.env.JWT_SECRET ?? "skyline-dev-jwt-secret-change-me";
export const ADMIN_API_KEY = process.env.ADMIN_API_KEY ?? "skyline-admin-dev-key";
const TOKEN_TTL = "7d";

export interface AuthUser {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function userJson(u: any): AuthUser {
  return { id: u.id, firstName: u.firstName, lastName: u.lastName, email: u.email, role: u.role };
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function issueToken(u: AuthUser): string {
  return jwt.sign({ sub: u.id, email: u.email, role: u.role }, JWT_SECRET, { expiresIn: TOKEN_TTL });
}

function bearerToken(req: Request): string | null {
  const h = req.header("authorization");
  if (!h || !h.startsWith("Bearer ")) return null;
  return h.slice("Bearer ".length).trim() || null;
}

// Resolve the bearer token to a user, or null when absent/invalid/expired.
export async function resolveAuthUser(req: Request) {
  const token = bearerToken(req);
  if (!token) return null;
  try {
    const payload = jwt.verify(token, JWT_SECRET) as { sub?: string };
    if (!payload.sub) return null;
    return await prisma.user.findUnique({ where: { id: payload.sub } });
  } catch {
    return null;
  }
}

// Express request augmentation for the resolved account (set by
// optionalAuth / requireAuth).
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      // Set when an /api/admin/* request was authorized by the shared
      // admin API key rather than a staff JWT (see src/rbac.ts).
      adminViaKey?: boolean;
    }
  }
}

function deny(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

// Attaches req.authUser when a valid token is present. A token that is
// present but invalid is rejected (a client that thinks it is logged in
// should learn it is not); no token at all passes through as guest.
export async function optionalAuth(req: Request, res: Response, next: NextFunction) {
  if (!bearerToken(req)) return next();
  const user = await resolveAuthUser(req);
  if (!user) return deny(res, 401, "INVALID_TOKEN", "Your session has expired or is invalid. Please sign in again.");
  req.authUser = userJson(user);
  return next();
}

// Requires a valid bearer token (account-only endpoints).
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = await resolveAuthUser(req);
  if (!user) return deny(res, 401, "AUTH_REQUIRED", "Sign in is required for this endpoint.");
  req.authUser = userJson(user);
  return next();
}

// Constant-time check of the `x-admin-key` header against ADMIN_API_KEY.
export function hasValidAdminKey(req: Request): boolean {
  const provided = req.header("x-admin-key") ?? "";
  const a = Buffer.from(provided);
  const b = Buffer.from(ADMIN_API_KEY);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Requires the admin API key in the `x-admin-key` header.
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!hasValidAdminKey(req)) return deny(res, 401, "ADMIN_KEY_REQUIRED", "A valid admin key (x-admin-key header) is required.");
  req.adminViaKey = true;
  return next();
}
