"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Airport,
  AuthUser,
  Booking,
  FALLBACK_AIRPORTS,
  NotificationRecord,
  OAuthProvider,
  SUPPORT_TICKET_TYPES,
  SupportTicket,
  api,
  airportCity,
  fetchAirports,
  fetchOAuthProviders,
  formatDate,
  formatMoney,
  formatTime,
  getToken,
  oauthStartUrl,
  setToken,
  ticketPdfUrl,
} from "../../lib/api";
import { FlightProgressPanel } from "../../components/live";
import { HERO_IMAGE } from "../../lib/images";
import styles from "./account.module.css";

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
  // Phase 7 — notification inbox (Module L) and support tickets (Module K).
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [supportTickets, setSupportTickets] = useState<SupportTicket[]>([]);
  const [staffQueue, setStaffQueue] = useState<SupportTicket[]>([]);
  const [openTicket, setOpenTicket] = useState<SupportTicket | null>(null);
  const [ticketForm, setTicketForm] = useState({ type: "ENQUIRY", subject: "", message: "", bookingReference: "" });
  const [replyDraft, setReplyDraft] = useState("");
  const [supportNotice, setSupportNotice] = useState<string | null>(null);
  // Redesign: the signed-in view is a sidebar dashboard; `section`
  // picks which panel the main column shows.
  const [section, setSection] = useState<"bookings" | "details" | "flight" | "inbox" | "support">("bookings");
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  // Social sign-in: only the providers the backend reports as
  // configured get a button (GET /api/auth/providers).
  const [providers, setProviders] = useState<OAuthProvider[]>([]);

  useEffect(() => {
    fetchAirports().then(setAirports);
    fetchOAuthProviders().then(setProviders);
  }, []);

  const loadBookings = useCallback(async () => {
    try {
      const data = await api<{ bookings: Booking[] }>("/api/auth/bookings");
      setBookings(data.bookings);
    } catch {
      setBookings([]);
    }
  }, []);

  const loadInbox = useCallback(async () => {
    try {
      const data = await api<{ notifications: NotificationRecord[]; unreadCount: number }>("/api/auth/notifications");
      setNotifications(data.notifications);
      setUnreadCount(data.unreadCount);
    } catch {
      setNotifications([]);
      setUnreadCount(0);
    }
  }, []);

  const loadSupport = useCallback(async () => {
    try {
      const data = await api<{ tickets: SupportTicket[] }>("/api/support/tickets");
      setSupportTickets(data.tickets);
    } catch {
      setSupportTickets([]);
    }
  }, []);

  // Phase 7 — staff queue: accounts whose role holds support:manage
  // (e.g. customer service representatives) also work the shared
  // queue from here, because conversation replies are account-based.
  // For ordinary passengers the gated call simply fails and the
  // section stays hidden.
  const loadStaffQueue = useCallback(async () => {
    try {
      const data = await api<{ tickets: SupportTicket[] }>("/api/admin/support/tickets?limit=50");
      setStaffQueue(data.tickets);
    } catch {
      setStaffQueue([]);
    }
  }, []);

  useEffect(() => {
    (async () => {
      // Social sign-in returns here with the session token in the URL
      // fragment (#token=…) or a generic failure flag (#auth_error=…).
      // Consume it before anything else reads the session, then scrub
      // the fragment from the address bar so the token is not kept in
      // browser history.
      if (window.location.hash.length > 1) {
        const frag = new URLSearchParams(window.location.hash.slice(1));
        const socialToken = frag.get("token");
        if (socialToken) setToken(socialToken);
        if (frag.get("auth_error")) {
          setError("Social sign-in didn't work. Please try again, or use your email and password.");
        }
        if (socialToken || frag.get("auth_error")) {
          window.history.replaceState(null, "", window.location.pathname + window.location.search);
        }
      }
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
        await loadInbox();
        await loadSupport();
        await loadStaffQueue();
      } catch {
        setToken(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [loadBookings, loadInbox, loadSupport, loadStaffQueue]);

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
      await loadInbox();
      await loadSupport();
      await loadStaffQueue();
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
    setNotifications([]);
    setUnreadCount(0);
    setSupportTickets([]);
    setStaffQueue([]);
    setOpenTicket(null);
  }

  // Phase 7 — inbox + support actions.
  async function markRead(id: string) {
    try {
      const data = await api<{ notification: NotificationRecord }>(`/api/auth/notifications/${id}/read`, {
        method: "PATCH",
        body: JSON.stringify({}),
      });
      setNotifications((prev) => prev.map((n) => (n.id === id ? data.notification : n)));
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch {
      // Leave the row unread; the next load reconciles.
    }
  }

  async function viewTicket(id: string) {
    try {
      const data = await api<{ ticket: SupportTicket }>(`/api/support/tickets/${id}`);
      setOpenTicket(data.ticket);
      setReplyDraft("");
    } catch (err) {
      setSupportNotice(err instanceof Error ? err.message : "Could not open that ticket.");
    }
  }

  async function createTicket(e: React.FormEvent) {
    e.preventDefault();
    setSupportNotice(null);
    try {
      const data = await api<{ ticket: SupportTicket }>("/api/support/tickets", {
        method: "POST",
        body: JSON.stringify({
          type: ticketForm.type,
          subject: ticketForm.subject,
          message: ticketForm.message,
          bookingReference: ticketForm.bookingReference.trim() || undefined,
        }),
      });
      setTicketForm({ type: "ENQUIRY", subject: "", message: "", bookingReference: "" });
      setSupportNotice(`Ticket ${data.ticket.reference} opened — our team will reply here.`);
      await loadSupport();
      await loadInbox();
      setOpenTicket(data.ticket);
    } catch (err) {
      setSupportNotice(err instanceof Error ? err.message : "Could not open the ticket.");
    }
  }

  async function sendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!openTicket || !replyDraft.trim()) return;
    try {
      const data = await api<{ ticket: SupportTicket }>(`/api/support/tickets/${openTicket.id}/messages`, {
        method: "POST",
        body: JSON.stringify({ body: replyDraft }),
      });
      setOpenTicket(data.ticket);
      setReplyDraft("");
      await loadSupport();
      await loadStaffQueue();
    } catch (err) {
      setSupportNotice(err instanceof Error ? err.message : "Could not send your reply.");
    }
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
      <main className="container" id="main">
        <div className="skeleton" />
        <div className="skeleton" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="container" id="main">
        <div className={styles.authLayout}>
          <div className={styles.authVisual}>
            {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
            <img className={styles.authVisualImg} src={HERO_IMAGE.src} alt={HERO_IMAGE.alt} width={1200} height={900} decoding="async" fetchPriority="high" />
            <div className={styles.authVisualCopy}>
              <h2 className="display">
                Your trips, <span>one place.</span>
              </h2>
              <p>
                Bookings, e-tickets, boarding passes, notifications and support — together under one
                sign-in. Booking itself never needs an account.
              </p>
            </div>
          </div>
          <form className={styles.authForm} onSubmit={submit}>
            <h1>{mode === "register" ? "Create your account" : "Welcome back"}</h1>
            <p className={styles.authNote}>
              {mode === "register"
                ? "An account links your bookings together, so you can see every trip in one place."
                : "Sign in to see your bookings and book faster."}
            </p>
            <div className={styles.authTabs} role="tablist" aria-label="Sign in or create account">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                className={`${styles.authTab}${mode === "login" ? ` ${styles.active}` : ""}`}
                onClick={() => setMode("login")}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "register"}
                className={`${styles.authTab}${mode === "register" ? ` ${styles.active}` : ""}`}
                onClick={() => setMode("register")}
              >
                Create account
              </button>
            </div>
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
            <p className={styles.mutedSmall}>
              At least 8 characters. If you have booked with us as a guest using this email, those
              bookings will appear in your account automatically.
            </p>
          )}
          {error && <div className="error-box">{error}</div>}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Please wait…" : mode === "register" ? "Create account" : "Sign in"}
          </button>
          <p className={styles.authSwitch}>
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
          {providers.length > 0 && (
            <div className="social-auth">
              <div className="social-divider">or continue with</div>
              {providers.map((p) => (
                <a key={p.id} className="btn btn-social" href={oauthStartUrl(p.id)}>
                  <span className="social-mark" aria-hidden="true">
                    {p.label.charAt(0)}
                  </span>
                  Continue with {p.label}
                </a>
              ))}
            </div>
          )}
            <p className={styles.guestNote}>
              Just travelling? <Link href="/#book">Book as a guest</Link> or{" "}
              <Link href="/manage">manage a booking</Link> with its reference — no account needed.
            </p>
          </form>
        </div>
      </main>
    );
  }

  // The next trip that still lies ahead (with a small grace window so
  // a just-departed flight remains the "current" trip for a while).
  const nextBooking =
    bookings
      .filter(
        (b) =>
          b.status !== "CANCELLED" &&
          new Date(b.flight.departureAt).getTime() >= Date.now() - 2 * 3600_000,
      )
      .sort((a, b) => +new Date(a.flight.departureAt) - +new Date(b.flight.departureAt))[0] ?? null;

  const sideItem = (key: typeof section, icon: string, label: string, badge?: number) => (
    <button
      type="button"
      className={`side-item${section === key ? " active" : ""}`}
      onClick={() => setSection(key)}
      aria-current={section === key ? "page" : undefined}
    >
      <span className="side-icon" aria-hidden="true">
        {icon}
      </span>
      {label}
      {badge !== undefined && badge > 0 && <span className="side-badge badge badge-amber">{badge}</span>}
    </button>
  );

  return (
    <main className="container" id="main">
      <div className="dash-layout">
        <aside className="dash-sidebar" aria-label="My trips navigation">
          <Link className="side-item" href="/">
            <span className="side-icon" aria-hidden="true">✈</span>
            Book Tickets
          </Link>
          {sideItem("bookings", "▦", "Manage Bookings", bookings.length)}
          <Link
            className="side-item"
            href={nextBooking ? `/manage?ref=${nextBooking.reference}` : "/manage"}
          >
            <span className="side-icon" aria-hidden="true">✓</span>
            Check In
          </Link>
          {sideItem("details", "♟", "Passenger Details")}
          {sideItem("flight", "◷", "Flight Details")}
          {sideItem("inbox", "✉", "Notifications", unreadCount)}
          {sideItem("support", "☎", "Support", supportTickets.filter((t) => t.status === "OPEN").length)}
          <div className="profile-chip">
            <span className="avatar-circle" aria-hidden="true">
              {user.firstName.slice(0, 1)}
              {user.lastName.slice(0, 1)}
            </span>
            <span>
              <span className="pc-name">
                {user.firstName} {user.lastName}
              </span>
              <br />
              <span className="pc-sub">{user.email}</span>
            </span>
          </div>
          <button type="button" className="side-item" onClick={signOut}>
            <span className="side-icon" aria-hidden="true">⎋</span>
            Sign out
          </button>
        </aside>

        <div className="dash-main">
          <div className="dash-topbar">
            <h1>Welcome back, {user.firstName}</h1>
            <span className="live-src">
              {bookings.length} booking{bookings.length === 1 ? "" : "s"} on this account
            </span>
          </div>

          {section === "details" && (
            <>
              <form className={`panel ${styles.panelFlush}`} onSubmit={saveProfile}>
        <h2 className={styles.panelTitle}>Profile</h2>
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
        <p className={styles.mutedSmall}>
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
            </>
          )}

          {section === "flight" && (
            <>
              {nextBooking ? (
                <>
                  <div className="plan-panel">
                    <div className="plan-panel-inner">
                      <span className={`label ${styles.labelLight}`}>Your next flight</span>
                      <h2 className="display">
                        {airportCity(airports, nextBooking.flight.origin)} →{" "}
                        {airportCity(airports, nextBooking.flight.destination)}
                      </h2>
                      <p>
                        {nextBooking.flight.flightNumber} · {formatDate(nextBooking.flight.departureAt)} ·
                        departs {formatTime(nextBooking.flight.departureAt)} · Ref {nextBooking.reference}
                      </p>
                    </div>
                  </div>
                  <FlightProgressPanel flight={nextBooking.flight} airports={airports} />
                </>
              ) : (
                <div className="empty-state">
                  No upcoming flight to track yet. When you book a trip, its live progress will appear here.
                </div>
              )}
            </>
          )}

          {section === "bookings" && (
            <>
              {nextBooking && (
                <section className={`panel ${styles.panelFlush}`}>
                  <div className={styles.headRow}>
                    <span className="label">Upcoming trip</span>
                    <span className={`badge ${nextBooking.status === "CHECKED_IN" ? "badge-sky" : "badge-green"}`}>
                      ● {nextBooking.status === "CHECKED_IN" ? "Checked in" : "Confirmed"}
                    </span>
                  </div>
                  <div className={`route-big ${styles.routeBigSpaced}`}>
                    <div className="code">
                      {nextBooking.flight.origin}
                      <small>
                        {airportCity(airports, nextBooking.flight.origin)} · {formatTime(nextBooking.flight.departureAt)}
                      </small>
                    </div>
                    <div className="plane-line">
                      ✈
                      <small>
                        {nextBooking.flight.flightNumber} · {formatDate(nextBooking.flight.departureAt)}
                      </small>
                    </div>
                    <div className={`code ${styles.codeRight}`}>
                      {nextBooking.flight.destination}
                      <small>
                        {airportCity(airports, nextBooking.flight.destination)} · {formatTime(nextBooking.flight.arrivalAt)}
                      </small>
                    </div>
                  </div>
                  <div className="meta-grid">
                    <div className="meta-tile">
                      <div className="mt-label">Date</div>
                      <div className="mt-value">{formatDate(nextBooking.flight.departureAt)}</div>
                    </div>
                    <div className="meta-tile">
                      <div className="mt-label">Seat</div>
                      <div className="mt-value">
                        {nextBooking.checkIn?.seat ?? nextBooking.passengers[0]?.seat ?? "At check-in"}
                      </div>
                    </div>
                    <div className="meta-tile">
                      <div className="mt-label">Booking ref</div>
                      <div className="mt-value">{nextBooking.reference}</div>
                    </div>
                    <div className="meta-tile">
                      <div className="mt-label">Ticket</div>
                      <div className="mt-value">{nextBooking.tickets?.[0]?.ticketNumber ?? "Issued at payment"}</div>
                    </div>
                  </div>
                  <div className={styles.actionRow}>
                    <Link className="btn btn-primary btn-sm" href={`/manage?ref=${nextBooking.reference}`}>
                      {nextBooking.status === "CHECKED_IN" ? "View boarding pass" : "Check in"}
                    </Link>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSection("flight")}>
                      Flight details
                    </button>
                  </div>
                </section>
              )}

              {bookings.length === 0 && (
        <div className="empty-state">
          No bookings on this account yet. <Link href="/">Search for a flight</Link> — bookings you make
          while signed in will show up here.
        </div>
      )}

      {bookings.map((b) => (
        <section className={`panel ${styles.panelSpaced}`} key={b.reference}>
          <div className={styles.tripHeadRow}>
            <h2 className={styles.tripTitle}>
              {b.flight.origin} → {b.flight.destination}{" "}
              <span className={styles.tripTitleSub}>
                {b.flight.flightNumber} · {formatDate(b.flight.departureAt)}
              </span>
            </h2>
            <span
              className={`badge ${styles.chip} ${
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
          <p className={styles.tripMeta}>
            Reference <strong>{b.reference}</strong> · {b.seats} seat
            {b.seats === 1 ? "" : "s"} · {formatMoney(b.totalAmount, b.currency)}
            {b.checkIn ? ` · Seat ${b.checkIn.seat} · Gate ${b.checkIn.gate}` : ""}
          </p>
          {b.tickets && b.tickets.length > 0 && (
            <div className={styles.ticketsBlock}>
              <strong className={styles.ticketsTitle}>Tickets &amp; boarding passes</strong>
              <ul className={styles.plainList}>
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
                      <a className="linklike" href={ticketPdfUrl(t.ticketNumber, b.passenger.lastName)}>
                        PDF
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <p className={styles.manageLink}>
            <Link className="linklike" href={`/manage?ref=${b.reference}`}>
              {b.status === "CHECKED_IN" ? "View boarding pass →" : "Manage / check in →"}
            </Link>
          </p>
        </section>
      ))}
            </>
          )}

          {section === "inbox" && (
            <>
              <section className={`panel ${styles.panelFlush}`}>
        <h2 className={styles.panelTitle}>
          Notifications{" "}
          {unreadCount > 0 && <span className="badge badge-amber">{unreadCount} unread</span>}
        </h2>
        {notifications.length === 0 && (
          <p className={styles.emptyNote}>
            Nothing yet — booking confirmations, payment receipts, flight updates and support replies
            will appear here.
          </p>
        )}
        <ul className={styles.plainListFlush}>
          {notifications.map((n) => (
            <li key={n.id} className={`${styles.notifItem}${n.readAt ? ` ${styles.notifRead}` : ""}`}>
              <strong>{n.subject}</strong>{" "}
              <span className={styles.supportMeta}>
                {formatDate(n.createdAt)} · {formatTime(n.createdAt)}
              </span>
              <div className={styles.notifBody}>{n.body}</div>
              {!n.readAt && (
                <button type="button" className="linklike" onClick={() => void markRead(n.id)}>
                  Mark as read
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
            </>
          )}

          {section === "support" && (
            <>
      <section className={`panel ${styles.panelFlush}`}>
        <h2 className={styles.panelTitle}>Support</h2>
        {supportNotice && (
          <div className={`notice notice-sky ${styles.noticeSpaced}`} role="status">
            {supportNotice}
          </div>
        )}
        {supportTickets.length === 0 && (
          <p className={styles.muted}>You have no support tickets yet.</p>
        )}
        {supportTickets.length > 0 && (
          <ul className={styles.supportList}>
            {supportTickets.map((t) => (
              <li key={t.id} className={styles.supportItem}>
                <button type="button" className="linklike" onClick={() => void viewTicket(t.id)}>
                  {t.reference} — {t.subject}
                </button>{" "}
                <span className={`badge ${t.status === "OPEN" ? "badge-amber" : t.status === "IN_PROGRESS" ? "badge-sky" : "badge-green"}`}>
                  {t.status}
                </span>{" "}
                <span className={styles.supportMeta}>
                  {t.type}
                  {t.bookingReference ? ` · booking ${t.bookingReference}` : ""} · {t.messageCount ?? 0} message
                  {t.messageCount === 1 ? "" : "s"}
                </span>
              </li>
            ))}
          </ul>
        )}

        {staffQueue.length > 0 && (
          <div className={styles.staffQueue}>
            <h3 className={styles.staffTitle}>Support queue (staff)</h3>
            <ul className={styles.plainListFlush}>
              {staffQueue.map((t) => (
                <li key={t.id} className={styles.supportItem}>
                  <button type="button" className="linklike" onClick={() => void viewTicket(t.id)}>
                    {t.reference} — {t.subject}
                  </button>{" "}
                  <span className={`badge ${t.status === "OPEN" ? "badge-amber" : t.status === "IN_PROGRESS" ? "badge-sky" : "badge-green"}`}>
                    {t.status}
                  </span>{" "}
                  <span className={styles.supportMeta}>
                    {t.passenger ? `${t.passenger.firstName} ${t.passenger.lastName} (${t.passenger.email})` : ""}
                    {t.bookingReference ? ` · booking ${t.bookingReference}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {openTicket && (
          <div className={styles.thread}>
            <h3 className={styles.threadTitle}>
              {openTicket.reference} — {openTicket.subject}{" "}
              <span className="badge badge-amber">{openTicket.status}</span>
            </h3>
            <div className={styles.messages}>
              {(openTicket.messages ?? []).map((m) => (
                <div key={m.id} className={styles.message}>
                  <strong>
                    {m.authorId === user.id
                      ? "You"
                      : openTicket.passenger && m.authorId === openTicket.passenger.id
                        ? `${openTicket.passenger.firstName} ${openTicket.passenger.lastName}`
                        : "Skyline Air support"}
                  </strong>{" "}
                  <span className={styles.messageMeta}>
                    {formatDate(m.createdAt)} · {formatTime(m.createdAt)}
                  </span>
                  <div className={styles.messageBody}>{m.body}</div>
                </div>
              ))}
            </div>
            <form onSubmit={sendReply} className={styles.replyForm}>
              <input
                value={replyDraft}
                onChange={(e) => setReplyDraft(e.target.value)}
                placeholder="Write a reply…"
                className={styles.replyInput}
                required
              />
              <button type="submit" className="btn btn-primary btn-sm">
                Send reply
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpenTicket(null)}>
                Close
              </button>
            </form>
          </div>
        )}

        <form onSubmit={createTicket}>
          <h3 className={styles.contactTitle}>Contact support</h3>
          <div className="form-grid">
            <label className="field">
              Type
              <select value={ticketForm.type} onChange={(e) => setTicketForm({ ...ticketForm, type: e.target.value })}>
                {SUPPORT_TICKET_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Booking reference (optional)
              <input
                value={ticketForm.bookingReference}
                onChange={(e) => setTicketForm({ ...ticketForm, bookingReference: e.target.value })}
                placeholder="SKY-XXXXXX"
              />
            </label>
          </div>
          <label className="field">
            Subject
            <input
              value={ticketForm.subject}
              onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })}
              required
              maxLength={140}
            />
          </label>
          <label className="field">
            Message
            <textarea
              value={ticketForm.message}
              onChange={(e) => setTicketForm({ ...ticketForm, message: e.target.value })}
              required
              rows={4}
              maxLength={5000}
            />
          </label>
          <button type="submit" className={`btn btn-primary ${styles.submitSpaced}`}>
            Open ticket
          </button>
        </form>
      </section>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
