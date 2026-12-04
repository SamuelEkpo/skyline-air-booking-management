"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AuthUser,
  Booking,
  api,
  formatDate,
  formatMoney,
  getToken,
  setToken,
  ticketPdfUrl,
} from "../../lib/api";

// Phase 3 — passenger accounts: register / sign in, and "My bookings".
// The JWT is kept in localStorage (see lib/api.ts); bookings made while
// signed in are linked to the account automatically at creation time.
export default function AccountPage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [form, setForm] = useState({ firstName: "", lastName: "", email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Phase 5 — profile self-update (PATCH /api/auth/me).
  const [profile, setProfile] = useState({ firstName: "", lastName: "", phone: "" });
  const [profileNotice, setProfileNotice] = useState<string | null>(null);

  const loadBookings = useCallback(async () => {
    try {
      const data = await api<{ bookings: Booking[] }>("/api/auth/bookings");
      setBookings(data.bookings);
    } catch {
      setBookings([]);
    }
  }, []);

  useEffect(() => {
    (async () => {
      if (!getToken()) {
        setLoading(false);
        return;
      }
      try {
        const data = await api<{ user: AuthUser }>("/api/auth/me");
        setUser(data.user);
        setProfile({
          firstName: data.user.firstName,
          lastName: data.user.lastName,
          phone: data.user.phone ?? "",
        });
        await loadBookings();
      } catch {
        setToken(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [loadBookings]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const path = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const body =
        mode === "register"
          ? form
          : { email: form.email, password: form.password };
      const data = await api<{ token: string; user: AuthUser }>(path, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setToken(data.token);
      setUser(data.user);
      await loadBookings();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    setToken(null);
    setUser(null);
    setBookings([]);
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setProfileNotice(null);
    try {
      const data = await api<{ user: AuthUser }>("/api/auth/me", {
        method: "PATCH",
        body: JSON.stringify({
          firstName: profile.firstName,
          lastName: profile.lastName,
          phone: profile.phone || null,
        }),
      });
      setUser(data.user);
      setProfileNotice("Profile saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your profile.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <main className="container">
        <div className="skeleton" />
        <div className="skeleton" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="container">
        <h1 className="page-title">{mode === "register" ? "Create your account" : "Welcome back"}</h1>
        <p className="page-sub">
          {mode === "register"
            ? "An account links your bookings together, so you can see every trip in one place."
            : "Sign in to see your bookings and book faster."}
        </p>

        <form className="panel" style={{ marginTop: 0, maxWidth: 520 }} onSubmit={submit}>
          {mode === "register" && (
            <div className="form-grid">
              <label className="field">
                First name
                <input
                  value={form.firstName}
                  onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                  required
                  autoComplete="given-name"
                />
              </label>
              <label className="field">
                Last name
                <input
                  value={form.lastName}
                  onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                  required
                  autoComplete="family-name"
                />
              </label>
            </div>
          )}
          <div className="form-grid">
            <label className="field">
              Email
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                required
                autoComplete="email"
              />
            </label>
            <label className="field">
              Password
              <input
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                required
                minLength={8}
                autoComplete={mode === "register" ? "new-password" : "current-password"}
              />
            </label>
          </div>
          {mode === "register" && (
            <p style={{ color: "var(--muted)", fontSize: "0.88rem" }}>
              At least 8 characters. If you have booked with us as a guest using this email, those
              bookings will appear in your account automatically.
            </p>
          )}
          {error && <div className="error-box">{error}</div>}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Please wait…" : mode === "register" ? "Create account" : "Sign in"}
          </button>
          <p style={{ marginTop: "1rem", color: "var(--muted)" }}>
            {mode === "register" ? (
              <>
                Already have an account?{" "}
                <button type="button" className="linklike" onClick={() => setMode("login")}>
                  Sign in
                </button>
              </>
            ) : (
              <>
                New to Skyline Air?{" "}
                <button type="button" className="linklike" onClick={() => setMode("register")}>
                  Create an account
                </button>
              </>
            )}
          </p>
        </form>
      </main>
    );
  }

  return (
    <main className="container">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "0.6rem" }}>
        <div>
          <h1 className="page-title">My bookings</h1>
          <p className="page-sub">
            Signed in as {user.firstName} {user.lastName} ({user.email})
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={signOut}>
          Sign out
        </button>
      </div>

      <form className="panel" style={{ marginTop: "1rem" }} onSubmit={saveProfile}>
        <h2 style={{ marginTop: 0 }}>Profile</h2>
        <div className="form-grid">
          <label className="field">
            First name
            <input
              value={profile.firstName}
              onChange={(e) => setProfile({ ...profile, firstName: e.target.value })}
              required
              autoComplete="given-name"
            />
          </label>
          <label className="field">
            Last name
            <input
              value={profile.lastName}
              onChange={(e) => setProfile({ ...profile, lastName: e.target.value })}
              required
              autoComplete="family-name"
            />
          </label>
          <label className="field">
            Phone
            <input
              value={profile.phone}
              onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
              autoComplete="tel"
              placeholder="+234…"
            />
          </label>
        </div>
        <p style={{ color: "var(--muted)", fontSize: "0.88rem" }}>
          Your email ({user.email}) is your account identity and can&apos;t be changed here.
        </p>
        {error && <div className="error-box">{error}</div>}
        {profileNotice && (
          <div className="notice notice-sky" role="status">
            {profileNotice}
          </div>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save profile"}
        </button>
      </form>

      {bookings.length === 0 && (
        <div className="empty-state">
          No bookings on this account yet. <Link href="/">Search for a flight</Link> — bookings you make
          while signed in will show up here.
        </div>
      )}

      {bookings.map((b) => (
        <section className="panel" key={b.reference} style={{ marginTop: "1rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "0.6rem", alignItems: "center" }}>
            <h2 style={{ margin: 0 }}>
              {b.flight.origin} → {b.flight.destination}{" "}
              <span style={{ color: "var(--muted)", fontSize: "0.95rem", fontWeight: 500 }}>
                {b.flight.flightNumber} · {formatDate(b.flight.departureAt)}
              </span>
            </h2>
            <span
              className={`badge ${
                b.status === "CONFIRMED" || b.status === "CHECKED_IN"
                  ? "badge-green"
                  : b.status === "CANCELLED"
                    ? "badge-red"
                    : "badge-amber"
              }`}
            >
              {b.status}
            </span>
          </div>
          <p style={{ color: "var(--muted)", margin: "0.5rem 0 0" }}>
            Reference <strong style={{ color: "inherit" }}>{b.reference}</strong> · {b.seats} seat
            {b.seats === 1 ? "" : "s"} · {formatMoney(b.totalAmount, b.currency)}
            {b.checkIn ? ` · Seat ${b.checkIn.seat} · Gate ${b.checkIn.gate}` : ""}
          </p>
          {b.tickets && b.tickets.length > 0 && (
            <div style={{ marginTop: "0.7rem" }}>
              <strong style={{ fontSize: "0.92rem" }}>Tickets &amp; boarding passes</strong>
              <ul style={{ margin: "0.35rem 0 0", paddingLeft: "1.1rem" }}>
                {b.tickets.map((t) => {
                  const pass = b.boardingPasses?.find((bp) => bp.ticketNumber === t.ticketNumber);
                  return (
                    <li key={t.ticketNumber}>
                      {t.ticketNumber}
                      {t.passenger ? ` — ${t.passenger.firstName} ${t.passenger.lastName}` : ""} ·{" "}
                      {t.status === "VOID" ? (
                        <span className="badge badge-red">VOID</span>
                      ) : t.validForTravel ? (
                        <span className="badge badge-green">Valid for travel</span>
                      ) : (
                        <span className="badge badge-amber">
                          {t.payment?.provider === "PAYSTACK" ? "Payment not collected yet" : "Payment not collected — stub"}
                        </span>
                      )}
                      {pass
                        ? ` · Boarding pass: seat ${pass.seat ?? "lap infant"}, gate ${pass.gate}${pass.boardedAt ? " · Boarded" : ""}`
                        : ""}{" "}
                      <a className="linklike" href={ticketPdfUrl(t.ticketNumber)}>
                        PDF
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <p style={{ margin: "0.7rem 0 0" }}>
            <Link className="linklike" href={`/manage?ref=${b.reference}`}>
              {b.status === "CHECKED_IN" ? "View boarding pass →" : "Manage / check in →"}
            </Link>
          </p>
        </section>
      ))}
    </main>
  );
}
