// Social login (passenger accounts) — OAuth 2.0 authorization-code
// flow for the three free providers Samuel selected on 2026-12-05:
// Google, Facebook and Microsoft. GitHub is deliberately NOT offered.
//
// Design notes:
// - Each provider is configured INDEPENDENTLY by its own pair of env
//   vars (GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET, FACEBOOK_*, MICROSOFT_*).
//   A provider whose vars are unset simply does not exist: it is absent
//   from GET /api/auth/providers, its buttons never render, and its
//   start/callback routes answer 404. There is no half-configured or
//   "demo" mode (spec §12 rule 1 — no fake functionality).
// - The session issued on success is exactly the passenger session the
//   password login issues: issueToken() from src/auth.ts, handed to the
//   frontend in the redirect fragment (#token=…) so the token never
//   appears in a server access log or Referer header. The frontend
//   stores it with the same setToken() the login form uses.
// - Accounts are keyed by email, like the rest of the system: a social
//   sign-in whose verified provider email matches an existing account
//   signs into THAT account (a password set earlier keeps working; a
//   guest record created by a booking is claimed, exactly as register
//   claims it). No duplicate accounts, no user enumeration — every
//   failure lands on the same generic frontend error.
// - Social login is for PASSENGER accounts only. Staff accounts (any
//   non-PASSENGER role) are refused here; staff keep the password /
//   admin-key paths, which this module never touches.
// - CSRF / replay protection: the `state` parameter is a short-lived
//   (10 minute) JWT signed with JWT_SECRET carrying the provider id, a
//   random nonce and — for providers that support it (Google,
//   Microsoft) — the PKCE code verifier; the callback verifies the
//   signature, expiry and provider match before exchanging the code,
//   and the provider's authorization code is itself single-use.
// - Verified email: where the provider reports an email-verification
//   flag (Google's `email_verified`) it must be true. Facebook and
//   Microsoft report no such flag on the profile endpoints used here,
//   so a present email is accepted (see docs/social-login-setup.md).
// - Provider token/profile endpoint URLs can be overridden by env
//   (OAUTH_<PROVIDER>_TOKEN_URL / OAUTH_<PROVIDER>_PROFILE_URL) — used
//   by the test-suite to point at a local stub provider, the same
//   pattern as PAYSTACK_API_BASE_URL / FLUTTERWAVE_API_BASE_URL.
import { createHash, randomBytes } from "crypto";
import jwt from "jsonwebtoken";
import { prisma } from "./prisma";
import { JWT_SECRET, issueToken, userJson, type AuthUser } from "./auth";

export type OAuthProviderId = "google" | "facebook" | "microsoft";

export interface OAuthProviderDef {
  id: OAuthProviderId;
  label: string;
  clientIdEnv: string;
  clientSecretEnv: string;
  authUrl: string;
  tokenUrl: string;
  profileUrl: string;
  scope: string;
  usePkce: boolean;
}

export const OAUTH_PROVIDERS: OAuthProviderDef[] = [
  {
    id: "google",
    label: "Google",
    clientIdEnv: "GOOGLE_CLIENT_ID",
    clientSecretEnv: "GOOGLE_CLIENT_SECRET",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    profileUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email profile",
    usePkce: true,
  },
  {
    id: "facebook",
    label: "Facebook",
    clientIdEnv: "FACEBOOK_CLIENT_ID",
    clientSecretEnv: "FACEBOOK_CLIENT_SECRET",
    authUrl: "https://www.facebook.com/v19.0/dialog/oauth",
    tokenUrl: "https://graph.facebook.com/v19.0/oauth/access_token",
    profileUrl: "https://graph.facebook.com/v19.0/me?fields=id,first_name,last_name,email",
    scope: "email public_profile",
    usePkce: false,
  },
  {
    id: "microsoft",
    label: "Microsoft",
    clientIdEnv: "MICROSOFT_CLIENT_ID",
    clientSecretEnv: "MICROSOFT_CLIENT_SECRET",
    authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    profileUrl: "https://graph.microsoft.com/v1.0/me",
    scope: "openid email profile",
    usePkce: true,
  },
];

export function providerDef(id: string): OAuthProviderDef | null {
  return OAUTH_PROVIDERS.find((p) => p.id === id) ?? null;
}

export interface OAuthProviderConfig {
  def: OAuthProviderDef;
  clientId: string;
  clientSecret: string;
}

// Config is read from the environment on every call (never cached at
// module load) so configuration is a pure deployment concern — and so
// tests can configure/unconfigure providers per case.
export function providerConfig(def: OAuthProviderDef): OAuthProviderConfig | null {
  const clientId = process.env[def.clientIdEnv];
  const clientSecret = process.env[def.clientSecretEnv];
  if (!clientId || !clientSecret) return null;
  return { def, clientId, clientSecret };
}

export function configuredProviders(): { id: OAuthProviderId; label: string }[] {
  return OAUTH_PROVIDERS.filter((def) => providerConfig(def) !== null).map((def) => ({
    id: def.id,
    label: def.label,
  }));
}

function endpointOverride(def: OAuthProviderDef, kind: "TOKEN" | "PROFILE", fallback: string): string {
  const v = process.env[`OAUTH_${def.id.toUpperCase()}_${kind}_URL`];
  return v && v.trim() ? v.trim() : fallback;
}

// Where the OAuth flow starts and ends. The backend base is only used
// to build the redirect_uri registered with each provider console;
// PUBLIC_API_URL overrides it for deployments where the service's own
// view of its URL differs (Render sets RENDER_EXTERNAL_URL).
export function apiBaseUrl(reqBase?: string): string {
  const v =
    process.env.PUBLIC_API_URL ??
    process.env.RENDER_EXTERNAL_URL ??
    reqBase ??
    "http://localhost:4000";
  return v.replace(/\/$/, "");
}

export function redirectUriFor(def: OAuthProviderDef, reqBase?: string): string {
  return `${apiBaseUrl(reqBase)}/api/auth/oauth/${def.id}/callback`;
}

// Where the browser is sent back to after the callback. FRONTEND_URL
// names the deployed frontend; the first CORS_ORIGIN entry is the
// fallback (production already allowlists the frontend there), then
// the local dev frontend.
export function frontendBaseUrl(): string {
  const fromEnv = process.env.FRONTEND_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  const corsFirst = (process.env.CORS_ORIGIN ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)[0];
  if (corsFirst) return corsFirst.replace(/\/$/, "");
  return "http://localhost:3000";
}

export function frontendCallbackUrl(fragment: string): string {
  return `${frontendBaseUrl()}/account#${fragment}`;
}

// --- state + PKCE -----------------------------------------------------------

const STATE_TTL = "10m";

interface OAuthState {
  purpose: "oauth-state";
  provider: OAuthProviderId;
  nonce: string;
  codeVerifier?: string;
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function buildAuthorizationUrl(
  cfg: OAuthProviderConfig,
  reqBase?: string,
): string {
  const { def } = cfg;
  const codeVerifier = def.usePkce ? randomBytes(32).toString("base64url") : undefined;
  const state = jwt.sign(
    {
      purpose: "oauth-state",
      provider: def.id,
      nonce: randomBytes(16).toString("hex"),
      ...(codeVerifier ? { codeVerifier } : {}),
    } satisfies OAuthState,
    JWT_SECRET,
    { expiresIn: STATE_TTL },
  );
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUriFor(def, reqBase),
    response_type: "code",
    scope: def.scope,
    state,
  });
  if (def.id === "google") params.set("access_type", "online");
  if (codeVerifier) {
    params.set("code_challenge", pkceChallenge(codeVerifier));
    params.set("code_challenge_method", "S256");
  }
  return `${def.authUrl}?${params.toString()}`;
}

export function verifyState(state: string, provider: OAuthProviderId): OAuthState | null {
  try {
    const payload = jwt.verify(state, JWT_SECRET) as Partial<OAuthState>;
    if (payload.purpose !== "oauth-state" || payload.provider !== provider) return null;
    return payload as OAuthState;
  } catch {
    return null;
  }
}

// --- provider profile -------------------------------------------------------

export interface OAuthProfile {
  email: string;
  firstName: string;
  lastName: string;
  // null when the provider reports no verification flag at all.
  emailVerified: boolean | null;
}

function splitName(name: string | undefined, first: string, last: string): { firstName: string; lastName: string } {
  if (first || last) return { firstName: first || "Skyline", lastName: last || "Passenger" };
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] ?? "Skyline",
    lastName: parts.slice(1).join(" ") || "Passenger",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeProfile(def: OAuthProviderDef, raw: any): OAuthProfile | null {
  if (!raw || typeof raw !== "object") return null;
  if (def.id === "google") {
    const email = typeof raw.email === "string" ? raw.email.trim() : "";
    if (!email) return null;
    return {
      email,
      ...splitName(raw.name, raw.given_name ?? "", raw.family_name ?? ""),
      emailVerified: raw.email_verified === true,
    };
  }
  if (def.id === "facebook") {
    const email = typeof raw.email === "string" ? raw.email.trim() : "";
    if (!email) return null;
    return {
      email,
      ...splitName(undefined, raw.first_name ?? "", raw.last_name ?? ""),
      emailVerified: null,
    };
  }
  // microsoft: /me reports mail, or userPrincipalName for accounts
  // without a mailbox (personal Microsoft accounts use it as the email).
  const email =
    (typeof raw.mail === "string" && raw.mail.trim()) ||
    (typeof raw.userPrincipalName === "string" && raw.userPrincipalName.trim()) ||
    "";
  if (!email) return null;
  return {
    email,
    ...splitName(raw.displayName, raw.givenName ?? "", raw.surname ?? ""),
    emailVerified: null,
  };
}

// Exchange the authorization code and fetch the provider profile.
// Returns null on ANY failure — callers map it to one generic error so
// no provider detail (or account detail) leaks to the browser.
export async function exchangeCodeForProfile(
  cfg: OAuthProviderConfig,
  code: string,
  state: OAuthState,
  reqBase?: string,
): Promise<OAuthProfile | null> {
  const { def } = cfg;
  try {
    const tokenRes = await fetch(endpointOverride(def, "TOKEN", def.tokenUrl), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUriFor(def, reqBase),
        ...(state.codeVerifier ? { code_verifier: state.codeVerifier } : {}),
      }),
    });
    if (!tokenRes.ok) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tokenJson: any = await tokenRes.json().catch(() => null);
    const accessToken = tokenJson?.access_token;
    if (typeof accessToken !== "string" || !accessToken) return null;

    const profileRes = await fetch(endpointOverride(def, "PROFILE", def.profileUrl), {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    });
    if (!profileRes.ok) return null;
    const raw = await profileRes.json().catch(() => null);
    return normalizeProfile(def, raw);
  } catch {
    return null;
  }
}

// --- account resolution -----------------------------------------------------

export type OAuthAccountResult =
  | { ok: true; token: string; user: AuthUser }
  | { ok: false; reason: "email_unverified" | "staff_account" };

// Find-or-create the passenger account for a provider profile, keyed
// by email. An existing account with that email is signed into as-is
// (its password, if any, keeps working; a guest booking record is
// claimed with its bookings attached). Staff accounts are refused.
export async function resolveOAuthAccount(profile: OAuthProfile): Promise<OAuthAccountResult> {
  if (profile.emailVerified === false) {
    return { ok: false, reason: "email_unverified" };
  }
  const existing = await prisma.user.findUnique({ where: { email: profile.email } });
  if (existing) {
    if (existing.role !== "PASSENGER") return { ok: false, reason: "staff_account" };
    const u = userJson(existing);
    return { ok: true, token: issueToken(u), user: u };
  }
  const created = await prisma.user.create({
    data: {
      firstName: profile.firstName,
      lastName: profile.lastName,
      email: profile.email,
      passwordHash: null,
    },
  });
  const u = userJson(created);
  return { ok: true, token: issueToken(u), user: u };
}
