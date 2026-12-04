"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AdminFlight,
  AdminStats,
  AuditLog,
  Booking,
  api,
  formatDate,
  formatMoney,
  formatTime,
  getAdminKey,
  setAdminKey,
} from "../../lib/api";

function statusBadge(status: string) {
  const cls =
    status === "CONFIRMED" || status === "SCHEDULED" || status === "CHECKED_IN"
      ? "badge-green"
      : status === "CANCELLED"
        ? "badge-red"
        : "badge-amber";
  return <span className={`badge ${cls}`}>{status}</span>;
}

export default function AdminPage() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [flights, setFlights] = useState<AdminFlight[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Phase 3: the dashboard sits behind the admin key. The key is kept in
  // sessionStorage only (cleared when the tab closes) and sent as the
  // x-admin-key header by the shared API client.
  const [locked, setLocked] = useState(false);
  const [keyInput, setKeyInput] = useState("");

  const load = useCallback(async () => {
    if (!getAdminKey()) {
      setLocked(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [s, f, b] = await Promise.all([
        api<AdminStats>("/api/admin/stats"),
        api<{ flights: AdminFlight[] }>("/api/admin/flights"),
        api<{ bookings: Booking[] }>("/api/admin/bookings?limit=25"),
      ]);
      setStats(s);
      setFlights(f.flights);
      setBookings(b.bookings);
      setLocked(false);
      // Phase 2: the audit view rides along, but it is gated by its own
      // permission (admin:audit) — if this credential may not read it,
      // the section simply stays hidden instead of failing the dashboard.
      try {
        const a = await api<{ auditLogs: AuditLog[] }>("/api/admin/audit-logs?limit=25");
        setAuditLogs(a.auditLogs);
      } catch {
        setAuditLogs([]);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not load dashboard data.";
      if (message.toLowerCase().includes("admin key")) {
        // Wrong/expired key: drop it and return to the locked state.
        setAdminKey(null);
        setLocked(true);
        setStats(null);
        setFlights([]);
        setBookings([]);
        setAuditLogs([]);
        setError("That admin key was not accepted. Please try again.");
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function unlock(e: React.FormEvent) {
    e.preventDefault();
    setAdminKey(keyInput.trim());
    setKeyInput("");
    void load();
  }

  function lock() {
    setAdminKey(null);
    setStats(null);
    setFlights([]);
    setBookings([]);
    setAuditLogs([]);
    setLocked(true);
  }

  return (
    <main className="container">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "0.6rem" }}>
        <div>
          <h1 className="page-title">Operations dashboard</h1>
          <p className="page-sub">Live view of the Skyline Air network, flights and reservations.</p>
        </div>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={load} disabled={loading}>
            {loading ? "Refreshing…" : "↻ Refresh"}
          </button>
          {!locked && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={lock}>
              Lock
            </button>
          )}
        </div>
      </div>

      <div className="notice notice-amber" style={{ marginTop: 0, marginBottom: "1.2rem" }}>
        Staff only — this dashboard is protected by the admin key (Phase 3). Payments are still a stub:
        “booked value” below is the value of confirmed bookings, not collected revenue.
      </div>

      {error && <div className="error-box">{error}</div>}

      {locked && (
        <form className="panel" style={{ marginTop: 0, maxWidth: 520 }} onSubmit={unlock}>
          <h2 style={{ marginTop: 0 }}>🔒 Dashboard locked</h2>
          <p style={{ color: "var(--muted)" }}>
            Enter the admin key to view operations data. It is kept only for this browser tab.
          </p>
          <label className="field">
            Admin key
            <input
              type="password"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              required
              autoComplete="off"
              placeholder="Admin API key"
            />
          </label>
          <button type="submit" className="btn btn-primary" style={{ marginTop: "1rem" }} disabled={loading}>
            {loading ? "Checking…" : "Unlock dashboard"}
          </button>
        </form>
      )}

      {loading && !stats && (
        <>
          <div className="skeleton" />
          <div className="skeleton" />
          <div className="skeleton" />
        </>
      )}

      {stats && (
        <>
          <section className="stat-grid">
            {[
              { label: "Flights scheduled", value: String(stats.totals.flights), sub: `${stats.totals.upcomingFlights} upcoming` },
              { label: "Bookings", value: String(stats.totals.bookings), sub: `${stats.totals.seatsSold} seats sold` },
              { label: "Passengers", value: String(stats.totals.passengers), sub: "registered in bookings" },
              {
                label: "Booked value",
                value: formatMoney(stats.totals.bookedRevenue, stats.totals.currency),
                sub: "confirmed bookings (stub payments)",
              },
              {
                label: "Network occupancy",
                value: `${stats.occupancy.soldPercent}%`,
                sub: `${stats.occupancy.capacity.toLocaleString()} seats of capacity`,
              },
            ].map((c, i) => (
              <div className="stat-card" key={c.label} style={{ animationDelay: `${i * 80}ms` }}>
                <div className="stat-label">{c.label}</div>
                <div className="stat-value">{c.value}</div>
                <div className="stat-sub">{c.sub}</div>
              </div>
            ))}
          </section>

          <section className="table-wrap" style={{ paddingBottom: "1.1rem" }}>
            <h3>Network health</h3>
            <div style={{ padding: "0.4rem 1.2rem 0" }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.9rem", color: "var(--muted)", marginBottom: "0.4rem" }}>
                <span>Seats sold across all flights</span>
                <span>{stats.occupancy.soldPercent}%</span>
              </div>
              <div className="bar" style={{ minWidth: "100%" }}>
                <div style={{ width: `${Math.min(100, stats.occupancy.soldPercent)}%` }} />
              </div>
              <div style={{ marginTop: "1rem" }}>
                <div style={{ fontWeight: 700, marginBottom: "0.5rem" }}>Bookings by status</div>
                <div className="chip-row">
                  {Object.entries(stats.bookingsByStatus).map(([status, count]) => (
                    <span key={status}>
                      {statusBadge(status)} × {count}
                    </span>
                  ))}
                  {Object.keys(stats.bookingsByStatus).length === 0 && <span style={{ color: "var(--muted)" }}>No bookings yet</span>}
                </div>
              </div>
              {stats.topRoutes.length > 0 && (
                <div style={{ marginTop: "1rem" }}>
                  <div style={{ fontWeight: 700, marginBottom: "0.5rem" }}>Busiest flights</div>
                  <div className="chip-row">
                    {stats.topRoutes.map((r) => (
                      <span key={r.route} className="badge badge-sky">
                        {r.route} — {r.bookings} booking{r.bookings === 1 ? "" : "s"}, {r.seats} seats
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        </>
      )}

      {flights.length > 0 && (
        <section className="table-wrap">
          <h3>Flights ({flights.length})</h3>
          <table className="data">
            <thead>
              <tr>
                <th>Flight</th>
                <th>Route</th>
                <th>Departure</th>
                <th>Aircraft</th>
                <th>Seats sold</th>
                <th>Occupancy</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {flights.slice(0, 40).map((f) => (
                <tr key={f.id}>
                  <td>
                    <strong>{f.flightNumber}</strong>
                    <br />
                    <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{f.airline}</span>
                  </td>
                  <td>
                    {f.origin} → {f.destination}
                  </td>
                  <td>
                    {formatDate(f.departureAt)}
                    <br />
                    <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{formatTime(f.departureAt)}</span>
                  </td>
                  <td>{f.aircraft ?? "—"}</td>
                  <td>
                    {f.seatsSold} / {f.totalSeats}
                  </td>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                      <div className="bar">
                        <div style={{ width: `${Math.min(100, f.occupancyPercent)}%` }} />
                      </div>
                      <span>{f.occupancyPercent}%</span>
                    </div>
                  </td>
                  <td>{statusBadge(f.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {flights.length > 40 && (
            <p style={{ padding: "0 1.2rem 0.8rem", color: "var(--muted)", fontSize: "0.88rem" }}>
              Showing the next 40 departures of {flights.length} scheduled flights.
            </p>
          )}
        </section>
      )}

      {bookings.length > 0 && (
        <section className="table-wrap">
          <h3>Latest bookings ({bookings.length})</h3>
          <table className="data">
            <thead>
              <tr>
                <th>Reference</th>
                <th>Passenger</th>
                <th>Flight</th>
                <th>Seats</th>
                <th>Total</th>
                <th>Payment</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {bookings.map((b) => (
                <tr key={b.reference}>
                  <td>
                    <strong>{b.reference}</strong>
                  </td>
                  <td>
                    {b.passenger.firstName} {b.passenger.lastName}
                    <br />
                    <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{b.passenger.email}</span>
                  </td>
                  <td>
                    {b.flight.flightNumber} · {b.flight.origin} → {b.flight.destination}
                    <br />
                    <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{formatDate(b.flight.departureAt)}</span>
                  </td>
                  <td>{b.seats}</td>
                  <td>{formatMoney(b.totalAmount, b.currency)}</td>
                  <td>{b.payment ? `${b.payment.status} (stub)` : "—"}</td>
                  <td>{statusBadge(b.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {auditLogs.length > 0 && (
        <section className="table-wrap">
          <h3>Audit log ({auditLogs.length})</h3>
          <table className="data">
            <thead>
              <tr>
                <th>Time</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {auditLogs.map((l) => (
                <tr key={l.id}>
                  <td>
                    {formatDate(l.createdAt)}
                    <br />
                    <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{formatTime(l.createdAt)}</span>
                  </td>
                  <td>
                    {l.actor === "admin-key" ? "Admin key" : l.actor}
                    {l.actorRole && (
                      <>
                        <br />
                        <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{l.actorRole}</span>
                      </>
                    )}
                  </td>
                  <td>
                    <code>{l.action}</code>
                  </td>
                  <td>
                    {l.entity}
                    {l.entityId && (
                      <>
                        <br />
                        <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{l.entityId}</span>
                      </>
                    )}
                  </td>
                  <td>
                    <span style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                      {l.metadata ? JSON.stringify(l.metadata) : "—"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ padding: "0 1.2rem 0.8rem", color: "var(--muted)", fontSize: "0.88rem" }}>
            Newest first. Permission-gated reads of passenger and staff data, and every staff-account
            change, are recorded here (Phase 2 audit logging).
          </p>
        </section>
      )}

      {!loading && !error && stats && flights.length === 0 && (
        <div className="empty-state">No flights in the system yet — run the seed to populate the network.</div>
      )}
    </main>
  );
}
