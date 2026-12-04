"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import {
  AdminFlight,
  AdminPassenger,
  AdminStats,
  Airport,
  AuditLog,
  Booking,
  EMPLOYEE_CATEGORIES,
  EMPLOYEE_STATUSES,
  Employee,
  NotificationRecord,
  PassengerProfile,
  STAFF_ROLES,
  SUPPORT_TICKET_STATUSES,
  SupportTicket,
  api,
  fareClassLabel,
  fetchAirports,
  formatDate,
  formatMoney,
  formatTime,
  getAdminKey,
  setAdminKey,
} from "../../lib/api";
import OpsSections from "./ops";
import FinanceSection from "./finance";
import AnalyticsSection from "./analytics";

function statusBadge(status: string) {
  const cls =
    status === "CONFIRMED" || status === "SCHEDULED" || status === "CHECKED_IN"
      ? "badge-green"
      : status === "CANCELLED"
        ? "badge-red"
        : "badge-amber";
  return <span className={`badge ${cls}`}>{status}</span>;
}

function empStatusBadge(status: string) {
  const cls = status === "ACTIVE" ? "badge-green" : status === "ON_LEAVE" ? "badge-amber" : "badge-red";
  return <span className={`badge ${cls}`}>{status}</span>;
}

const EMPTY_EMP_FORM = {
  firstName: "",
  lastName: "",
  email: "",
  password: "",
  phone: "",
  role: "CHECK_IN_OFFICER",
  department: "",
  position: "",
  category: "GROUND_OPERATIONS",
  status: "ACTIVE",
};

export default function AdminPage() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [flights, setFlights] = useState<AdminFlight[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  // Phase 2 remainder: staff/employees section + passengers section.
  // Each rides along with its own permission gate (employees:read /
  // passengers:read), exactly like the audit view: a credential that may
  // not read a section simply doesn't see it.
  const [employees, setEmployees] = useState<Employee[]>([]);
  // True only when the employees read succeeded — the section (and its
  // create form, which must also work when no staff exist yet) renders
  // on this, not on the list being non-empty.
  const [employeesVisible, setEmployeesVisible] = useState(false);
  const [empWritable, setEmpWritable] = useState(false);
  const [empForm, setEmpForm] = useState(EMPTY_EMP_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ department: "", position: "", category: "GROUND_OPERATIONS", role: "CHECK_IN_OFFICER", status: "ACTIVE" });
  const [empBusy, setEmpBusy] = useState(false);
  const [empNotice, setEmpNotice] = useState<string | null>(null);
  const [empError, setEmpError] = useState<string | null>(null);
  const [airports, setAirports] = useState<Airport[]>([]);
  const [passengers, setPassengers] = useState<AdminPassenger[]>([]);
  const [selectedPassenger, setSelectedPassenger] = useState<AdminPassenger | null>(null);
  const [passengerBookings, setPassengerBookings] = useState<Booking[] | null>(null);
  const [passengerBookingsError, setPassengerBookingsError] = useState<string | null>(null);
  // Phase 7 — support queue (Module K), notification delivery log
  // (Module L) and the CRM profile panel. Each rides under its own
  // permission gate and stays hidden when the credential lacks it.
  const [supportTickets, setSupportTickets] = useState<SupportTicket[]>([]);
  const [supportVisible, setSupportVisible] = useState(false);
  const [openSupport, setOpenSupport] = useState<SupportTicket | null>(null);
  const [supportError, setSupportError] = useState<string | null>(null);
  const [deliveryLog, setDeliveryLog] = useState<NotificationRecord[]>([]);
  const [dispatchNotice, setDispatchNotice] = useState<string | null>(null);
  const [crmProfile, setCrmProfile] = useState<PassengerProfile | null>(null);
  const [crmError, setCrmError] = useState<string | null>(null);
  const [crmNoteDraft, setCrmNoteDraft] = useState("");
  const [crmTagsDraft, setCrmTagsDraft] = useState("");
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
      // Phase 3: the airport directory (now served from the database)
      // feeds the operations sections' airport selectors.
      setAirports(await fetchAirports());
      // Phase 2: the audit view rides along, but it is gated by its own
      // permission (admin:audit) — if this credential may not read it,
      // the section simply stays hidden instead of failing the dashboard.
      try {
        const a = await api<{ auditLogs: AuditLog[] }>("/api/admin/audit-logs?limit=25");
        setAuditLogs(a.auditLogs);
      } catch {
        setAuditLogs([]);
      }
      // Employees (employees:read) and passengers (passengers:read) ride
      // along under their own gates, like the audit view above.
      try {
        const e = await api<{ employees: Employee[] }>("/api/admin/employees?limit=50");
        setEmployees(e.employees);
        setEmployeesVisible(true);
        // Capability probe for employees:write: a POST with an empty
        // body is stopped by the permission gate (403) before it can
        // reach validation, and by validation (400) when the permission
        // IS held — nothing is created either way, so the create/edit
        // controls below can be hidden when they would only fail.
        try {
          await api("/api/admin/employees", { method: "POST", body: JSON.stringify({}) });
          setEmpWritable(false);
        } catch (probeErr) {
          setEmpWritable(
            !(probeErr instanceof Error && probeErr.message.toLowerCase().includes("permission")),
          );
        }
      } catch {
        setEmployees([]);
        setEmployeesVisible(false);
        setEmpWritable(false);
      }
      try {
        const p = await api<{ passengers: AdminPassenger[] }>("/api/admin/passengers?limit=50");
        setPassengers(p.passengers);
      } catch {
        setPassengers([]);
      }
      // Phase 7: the support queue + notification delivery log ride
      // under support:manage — hidden (not an error) without it.
      try {
        const q = await api<{ tickets: SupportTicket[] }>("/api/admin/support/tickets?limit=50");
        setSupportTickets(q.tickets);
        setSupportVisible(true);
        const log = await api<{ notifications: NotificationRecord[] }>("/api/admin/notifications?limit=50");
        setDeliveryLog(log.notifications);
      } catch {
        setSupportTickets([]);
        setSupportVisible(false);
        setDeliveryLog([]);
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
        setEmployees([]);
        setEmployeesVisible(false);
        setEmpWritable(false);
        setPassengers([]);
        setSelectedPassenger(null);
        setPassengerBookings(null);
        setSupportTickets([]);
        setSupportVisible(false);
        setOpenSupport(null);
        setDeliveryLog([]);
        setCrmProfile(null);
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
    setEmployees([]);
    setEmployeesVisible(false);
    setEmpWritable(false);
    setEditingId(null);
    setEmpNotice(null);
    setEmpError(null);
    setPassengers([]);
    setSelectedPassenger(null);
    setPassengerBookings(null);
    setSupportTickets([]);
    setSupportVisible(false);
    setOpenSupport(null);
    setDeliveryLog([]);
    setCrmProfile(null);
    setLocked(true);
  }

  async function createEmployee(e: React.FormEvent) {
    e.preventDefault();
    setEmpBusy(true);
    setEmpError(null);
    setEmpNotice(null);
    try {
      const body: Record<string, string> = { ...empForm };
      if (!body.phone) delete body.phone;
      const res = await api<{ employee: Employee }>("/api/admin/employees", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setEmployees((prev) => [res.employee, ...prev]);
      setEmpForm(EMPTY_EMP_FORM);
      setEmpNotice(`Created ${res.employee.employeeId} — ${res.employee.user.firstName} ${res.employee.user.lastName} (${res.employee.user.role}). They can sign in with the password set here.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not create the staff account.";
      // A permission refusal means the controls should not have been
      // offered — hide them, mirroring the gated sections.
      if (message.toLowerCase().includes("permission")) setEmpWritable(false);
      setEmpError(message);
    } finally {
      setEmpBusy(false);
    }
  }

  function startEdit(emp: Employee) {
    setEditingId(emp.id);
    setEditForm({
      department: emp.department,
      position: emp.position,
      category: emp.category,
      role: emp.user.role,
      status: emp.status,
    });
    setEmpError(null);
    setEmpNotice(null);
  }

  async function saveEdit(id: string) {
    setEmpBusy(true);
    setEmpError(null);
    setEmpNotice(null);
    try {
      const res = await api<{ employee: Employee }>(`/api/admin/employees/${id}`, {
        method: "PATCH",
        body: JSON.stringify(editForm),
      });
      setEmployees((prev) => prev.map((x) => (x.id === id ? res.employee : x)));
      setEditingId(null);
      setEmpNotice(`Updated ${res.employee.employeeId} — ${res.employee.user.firstName} ${res.employee.user.lastName}.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not update the staff account.";
      if (message.toLowerCase().includes("permission")) setEmpWritable(false);
      setEmpError(message);
    } finally {
      setEmpBusy(false);
    }
  }

  async function viewPassengerBookings(p: AdminPassenger) {
    setSelectedPassenger(p);
    setPassengerBookings(null);
    setPassengerBookingsError(null);
    try {
      const res = await api<{ bookings: Booking[] }>(`/api/admin/passengers/${p.id}/bookings`);
      setPassengerBookings(res.bookings);
    } catch (err) {
      setPassengerBookingsError(err instanceof Error ? err.message : "Could not load this passenger's bookings.");
    }
  }

  // Phase 7 — CRM profile (Modules D/K): aggregates + notes + tags.
  async function viewCrmProfile(p: AdminPassenger) {
    setCrmError(null);
    setCrmProfile(null);
    setCrmNoteDraft("");
    try {
      const res = await api<PassengerProfile>(`/api/admin/passengers/${p.id}/profile`);
      setCrmProfile(res);
      setCrmTagsDraft(res.passenger.crmTags.join(", "));
    } catch (err) {
      setCrmError(err instanceof Error ? err.message : "Could not load the CRM profile.");
    }
  }

  async function addCrmNote(e: React.FormEvent) {
    e.preventDefault();
    if (!crmProfile || !crmNoteDraft.trim()) return;
    setCrmError(null);
    try {
      await api(`/api/admin/passengers/${crmProfile.passenger.id}/notes`, {
        method: "POST",
        body: JSON.stringify({ body: crmNoteDraft }),
      });
      const p = passengers.find((x) => x.id === crmProfile.passenger.id);
      if (p) await viewCrmProfile(p);
    } catch (err) {
      setCrmError(err instanceof Error ? err.message : "Could not add the note.");
    }
  }

  async function saveCrmTags(e: React.FormEvent) {
    e.preventDefault();
    if (!crmProfile) return;
    setCrmError(null);
    try {
      const tags = crmTagsDraft.split(",").map((t) => t.trim()).filter(Boolean);
      const res = await api<{ crmTags: string[] }>(`/api/admin/passengers/${crmProfile.passenger.id}/crm`, {
        method: "PATCH",
        body: JSON.stringify({ tags }),
      });
      setCrmProfile({ ...crmProfile, passenger: { ...crmProfile.passenger, crmTags: res.crmTags } });
      setCrmTagsDraft(res.crmTags.join(", "));
    } catch (err) {
      setCrmError(err instanceof Error ? err.message : "Could not save the tags.");
    }
  }

  // Phase 7 — support queue actions (Module K).
  async function openSupportTicket(id: string) {
    setSupportError(null);
    try {
      const res = await api<{ ticket: SupportTicket }>(`/api/admin/support/tickets/${id}`);
      setOpenSupport(res.ticket);
    } catch (err) {
      setSupportError(err instanceof Error ? err.message : "Could not open that ticket.");
    }
  }

  // Note: conversation replies are posted from a signed-in staff
  // account (the message endpoint is account-based), so this
  // key-based dashboard offers the queue, the thread and status
  // changes — the reply itself happens on the account page when a
  // CSR is signed in there. Nothing here pretends otherwise.
  async function setSupportStatus(status: string) {
    if (!openSupport) return;
    setSupportError(null);
    try {
      const res = await api<{ ticket: SupportTicket }>(`/api/admin/support/tickets/${openSupport.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      setOpenSupport(res.ticket);
      setSupportTickets((prev) => prev.map((t) => (t.id === res.ticket.id ? { ...t, status: res.ticket.status, updatedAt: res.ticket.updatedAt } : t)));
    } catch (err) {
      setSupportError(err instanceof Error ? err.message : "Could not change the ticket status.");
    }
  }

  async function runCheckInDispatch() {
    setDispatchNotice(null);
    try {
      const res = await api<{ created: number; bookingsChecked: number }>(
        "/api/admin/notifications/dispatch-check-in-opened",
        { method: "POST", body: JSON.stringify({}) },
      );
      setDispatchNotice(`Dispatch ran: ${res.created} check-in-opened notification(s) created across ${res.bookingsChecked} confirmed booking(s).`);
      const log = await api<{ notifications: NotificationRecord[] }>("/api/admin/notifications?limit=50");
      setDeliveryLog(log.notifications);
    } catch (err) {
      setDispatchNotice(err instanceof Error ? err.message : "Dispatch failed.");
    }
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
                sub: "confirmed bookings (not collected revenue — see Finance)",
              },
              {
                label: "Network occupancy",
                value: `${stats.occupancy.soldPercent}%`,
                sub: `${stats.occupancy.capacity.toLocaleString()} seats of capacity`,
              },
              {
                label: "Fleet",
                value: String(stats.totals.aircraft ?? 0),
                sub: `${stats.totals.aircraftAvailable ?? 0} available · ${stats.totals.aircraftUnderMaintenance ?? 0} in maintenance`,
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

      {stats && (
        <>
          <OpsSections flights={flights} airports={airports} onChanged={() => void load()} />

          {/* Phase 6: finance (Module J) — self-gating on finance:read. */}
          <FinanceSection />

          {/* Phase 8: analytics & reports (Module M) — self-gating on reports:read. */}
          <AnalyticsSection />
        </>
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
                <th>Class</th>
                <th>Travellers</th>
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
                  <td>{fareClassLabel(b.fareClass)}</td>
                  <td>
                    {b.passengers && b.passengers.length > 0
                      ? b.passengers
                          .map((p) => `${p.firstName} ${p.lastName} (${p.type}${p.seat ? `, ${p.seat}` : ""})`)
                          .join("; ")
                      : "—"}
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

      {employeesVisible && (
        <section className="table-wrap">
          <h3>Staff / employees ({employees.length})</h3>
          {empNotice && (
            <div className="notice notice-sky" style={{ margin: "0 1.2rem 1rem" }}>{empNotice}</div>
          )}
          {empError && (
            <div className="error-box" style={{ margin: "0 1.2rem 1rem" }}>{empError}</div>
          )}
          {employees.length === 0 && (
            <p style={{ padding: "0 1.2rem", color: "var(--muted)" }}>
              No staff accounts yet{empWritable ? " — create the first one with the form below." : "."}
            </p>
          )}
          <table className="data">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Name</th>
                <th>Role</th>
                <th>Department</th>
                <th>Position</th>
                <th>Category</th>
                <th>Status</th>
                {empWritable && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {employees.map((emp) => (
                <Fragment key={emp.id}>
                  <tr>
                    <td>
                      <strong>{emp.employeeId}</strong>
                    </td>
                    <td>
                      {emp.user.firstName} {emp.user.lastName}
                      <br />
                      <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{emp.user.email}</span>
                      {emp.user.phone && (
                        <>
                          <br />
                          <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{emp.user.phone}</span>
                        </>
                      )}
                    </td>
                    <td>{emp.user.role}</td>
                    <td>{emp.department}</td>
                    <td>{emp.position}</td>
                    <td>{emp.category}</td>
                    <td>{empStatusBadge(emp.status)}</td>
                    {empWritable && (
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => (editingId === emp.id ? setEditingId(null) : startEdit(emp))}
                        >
                          {editingId === emp.id ? "Close" : "Edit"}
                        </button>
                      </td>
                    )}
                  </tr>
                  {empWritable && editingId === emp.id && (
                    <tr key={`${emp.id}-edit`}>
                      <td colSpan={8}>
                        <form
                          className="form-grid"
                          style={{ padding: "0.6rem 0.2rem" }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void saveEdit(emp.id);
                          }}
                        >
                          <label className="field">
                            Department
                            <input
                              value={editForm.department}
                              onChange={(e) => setEditForm({ ...editForm, department: e.target.value })}
                              required
                            />
                          </label>
                          <label className="field">
                            Position
                            <input
                              value={editForm.position}
                              onChange={(e) => setEditForm({ ...editForm, position: e.target.value })}
                              required
                            />
                          </label>
                          <label className="field">
                            Role
                            <select value={editForm.role} onChange={(e) => setEditForm({ ...editForm, role: e.target.value })}>
                              {STAFF_ROLES.map((r) => (
                                <option key={r} value={r}>{r}</option>
                              ))}
                            </select>
                          </label>
                          <label className="field">
                            Category
                            <select value={editForm.category} onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}>
                              {EMPLOYEE_CATEGORIES.map((c) => (
                                <option key={c} value={c}>{c}</option>
                              ))}
                            </select>
                          </label>
                          <label className="field">
                            Status
                            <select value={editForm.status} onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}>
                              {EMPLOYEE_STATUSES.map((s) => (
                                <option key={s} value={s}>{s}</option>
                              ))}
                            </select>
                          </label>
                          <div style={{ display: "flex", alignItems: "end", gap: "0.5rem" }}>
                            <button type="submit" className="btn btn-primary btn-sm" disabled={empBusy}>
                              {empBusy ? "Saving…" : "Save changes"}
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingId(null)}>
                              Cancel
                            </button>
                          </div>
                        </form>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          <p style={{ padding: "0 1.2rem 0.8rem", color: "var(--muted)", fontSize: "0.88rem" }}>
            Staff sign in with their own account — permissions follow their role (Phase 2 RBAC).
            Only a Super Administrator can create or change a Super Administrator account.
          </p>

          {empWritable && (
            <form className="panel" style={{ margin: "0 1.2rem 1.2rem" }} onSubmit={createEmployee}>
              <h3 style={{ marginTop: 0 }}>Add a staff account</h3>
              <div className="form-grid">
                <label className="field">
                  First name
                  <input value={empForm.firstName} onChange={(e) => setEmpForm({ ...empForm, firstName: e.target.value })} required autoComplete="off" />
                </label>
                <label className="field">
                  Last name
                  <input value={empForm.lastName} onChange={(e) => setEmpForm({ ...empForm, lastName: e.target.value })} required autoComplete="off" />
                </label>
                <label className="field">
                  Email
                  <input type="email" value={empForm.email} onChange={(e) => setEmpForm({ ...empForm, email: e.target.value })} required autoComplete="off" />
                </label>
                <label className="field">
                  Password (min. 8 characters)
                  <input type="password" value={empForm.password} onChange={(e) => setEmpForm({ ...empForm, password: e.target.value })} required minLength={8} autoComplete="new-password" />
                </label>
                <label className="field">
                  Phone (optional)
                  <input value={empForm.phone} onChange={(e) => setEmpForm({ ...empForm, phone: e.target.value })} autoComplete="off" />
                </label>
                <label className="field">
                  Role
                  <select value={empForm.role} onChange={(e) => setEmpForm({ ...empForm, role: e.target.value })}>
                    {STAFF_ROLES.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Department
                  <input value={empForm.department} onChange={(e) => setEmpForm({ ...empForm, department: e.target.value })} required autoComplete="off" />
                </label>
                <label className="field">
                  Position
                  <input value={empForm.position} onChange={(e) => setEmpForm({ ...empForm, position: e.target.value })} required autoComplete="off" />
                </label>
                <label className="field">
                  Category
                  <select value={empForm.category} onChange={(e) => setEmpForm({ ...empForm, category: e.target.value })}>
                    {EMPLOYEE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Status
                  <select value={empForm.status} onChange={(e) => setEmpForm({ ...empForm, status: e.target.value })}>
                    {EMPLOYEE_STATUSES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </label>
              </div>
              <button type="submit" className="btn btn-primary" style={{ marginTop: "1rem" }} disabled={empBusy}>
                {empBusy ? "Creating…" : "Create staff account"}
              </button>
            </form>
          )}
        </section>
      )}

      {passengers.length > 0 && (
        <section className="table-wrap">
          <h3>Passengers ({passengers.length})</h3>
          <table className="data">
            <thead>
              <tr>
                <th>Passenger</th>
                <th>Phone</th>
                <th>Bookings</th>
                <th>Account</th>
                <th>Joined</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {passengers.map((p) => (
                <tr key={p.id}>
                  <td>
                    {p.firstName} {p.lastName}
                    <br />
                    <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{p.email}</span>
                  </td>
                  <td>{p.phone ?? "—"}</td>
                  <td>{p.bookingsCount}</td>
                  <td>{p.hasAccount ? "Registered" : "Guest"}</td>
                  <td>{formatDate(p.createdAt)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void viewPassengerBookings(p)}
                    >
                      {selectedPassenger?.id === p.id ? "Reload bookings" : "View bookings"}
                    </button>{" "}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void viewCrmProfile(p)}
                    >
                      CRM profile
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {selectedPassenger && (
            <div style={{ padding: "0 1.2rem 1rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "0.5rem" }}>
                <h4 style={{ margin: "0.4rem 0" }}>
                  Bookings — {selectedPassenger.firstName} {selectedPassenger.lastName}
                  <span style={{ color: "var(--muted)", fontWeight: 400 }}> ({selectedPassenger.email})</span>
                </h4>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setSelectedPassenger(null);
                    setPassengerBookings(null);
                    setPassengerBookingsError(null);
                  }}
                >
                  Close
                </button>
              </div>
              {passengerBookingsError && <div className="error-box">{passengerBookingsError}</div>}
              {passengerBookings === null && !passengerBookingsError && <div className="skeleton" />}
              {passengerBookings !== null && passengerBookings.length === 0 && (
                <div className="empty-state">This passenger has no bookings yet.</div>
              )}
              {passengerBookings !== null && passengerBookings.length > 0 && (
                <table className="data">
                  <thead>
                    <tr>
                      <th>Reference</th>
                      <th>Flight</th>
                      <th>Date</th>
                      <th>Class</th>
                      <th>Travellers</th>
                      <th>Seats</th>
                      <th>Total</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {passengerBookings.map((b) => (
                      <tr key={b.reference}>
                        <td>
                          <strong>{b.reference}</strong>
                        </td>
                        <td>
                          {b.flight.flightNumber} · {b.flight.origin} → {b.flight.destination}
                        </td>
                        <td>{formatDate(b.flight.departureAt)}</td>
                        <td>{fareClassLabel(b.fareClass)}</td>
                        <td>
                          {b.passengers && b.passengers.length > 0
                            ? b.passengers.map((p) => `${p.firstName} ${p.lastName} (${p.type})`).join("; ")
                            : "—"}
                        </td>
                        <td>{b.seats}</td>
                        <td>{formatMoney(b.totalAmount, b.currency)}</td>
                        <td>{statusBadge(b.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          <p style={{ padding: "0 1.2rem 0.8rem", color: "var(--muted)", fontSize: "0.88rem" }}>
            Viewing a passenger&apos;s bookings is permission-gated (passengers:read) and recorded in the audit log.
          </p>
        </section>
      )}

      {(crmProfile || crmError) && (
        <section className="table-wrap">
          <h3>CRM profile</h3>
          <div style={{ padding: "0 1.2rem 1rem" }}>
            {crmError && <div className="error-box">{crmError}</div>}
            {crmProfile && (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "0.5rem" }}>
                  <h4 style={{ margin: "0.4rem 0" }}>
                    {crmProfile.passenger.firstName} {crmProfile.passenger.lastName}
                    <span style={{ color: "var(--muted)", fontWeight: 400 }}> ({crmProfile.passenger.email})</span>
                  </h4>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCrmProfile(null)}>
                    Close
                  </button>
                </div>
                <p style={{ color: "var(--muted)", margin: "0.3rem 0 0.8rem" }}>
                  {crmProfile.stats.bookingsCount} booking(s)
                  {Object.entries(crmProfile.stats.bookingsByStatus).map(([s, c]) => ` · ${c} ${s}`).join("")}
                  {" · "}
                  {crmProfile.stats.ticketsCount} ticket(s) · {crmProfile.stats.openSupportTickets} open support ticket(s)
                  {crmProfile.stats.totalPaid.length > 0
                    ? ` · Collected: ${crmProfile.stats.totalPaid.map((t) => formatMoney(t.amount, t.currency)).join(", ")}`
                    : " · No payments collected yet"}
                </p>
                <form onSubmit={saveCrmTags} style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", marginBottom: "0.8rem" }}>
                  <label className="field" style={{ flex: "1 1 260px", margin: 0 }}>
                    CRM tags (comma-separated)
                    <input value={crmTagsDraft} onChange={(e) => setCrmTagsDraft(e.target.value)} placeholder="VIP, FREQUENT_FLYER" />
                  </label>
                  <button type="submit" className="btn btn-primary btn-sm">
                    Save tags
                  </button>
                </form>
                <div style={{ display: "grid", gap: "0.8rem" }}>
                  <div>
                    <strong style={{ fontSize: "0.92rem" }}>Internal notes</strong>
                    {crmProfile.notes.length === 0 && (
                      <p style={{ color: "var(--muted)", margin: "0.3rem 0" }}>No notes yet.</p>
                    )}
                    <ul style={{ margin: "0.3rem 0", paddingLeft: "1.1rem" }}>
                      {crmProfile.notes.map((n) => (
                        <li key={n.id}>
                          {n.body}{" "}
                          <span style={{ color: "var(--muted)", fontSize: "0.82rem" }}>
                            — {n.author}, {formatDate(n.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <form onSubmit={addCrmNote} style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                      <input
                        value={crmNoteDraft}
                        onChange={(e) => setCrmNoteDraft(e.target.value)}
                        placeholder="Add an internal note (never shown to the passenger)…"
                        style={{ flex: "1 1 300px" }}
                        maxLength={2000}
                        required
                      />
                      <button type="submit" className="btn btn-ghost btn-sm">
                        Add note
                      </button>
                    </form>
                  </div>
                  <div>
                    <strong style={{ fontSize: "0.92rem" }}>Recent support tickets</strong>
                    {crmProfile.supportTickets.length === 0 && (
                      <p style={{ color: "var(--muted)", margin: "0.3rem 0" }}>None.</p>
                    )}
                    <ul style={{ margin: "0.3rem 0", paddingLeft: "1.1rem" }}>
                      {crmProfile.supportTickets.map((t) => (
                        <li key={t.id}>
                          {t.reference} — {t.subject}{" "}
                          <span className="badge badge-amber">{t.status}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </>
            )}
          </div>
        </section>
      )}

      {supportVisible && (
        <section className="table-wrap">
          <h3>Support queue ({supportTickets.length})</h3>
          {supportError && (
            <div style={{ padding: "0 1.2rem" }}>
              <div className="error-box">{supportError}</div>
            </div>
          )}
          <table className="data">
            <thead>
              <tr>
                <th>Reference</th>
                <th>Passenger</th>
                <th>Type</th>
                <th>Subject</th>
                <th>Booking</th>
                <th>Status</th>
                <th>Updated</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {supportTickets.map((t) => (
                <tr key={t.id}>
                  <td>
                    <strong>{t.reference}</strong>
                  </td>
                  <td>
                    {t.passenger ? `${t.passenger.firstName} ${t.passenger.lastName}` : "—"}
                    {t.passenger && (
                      <>
                        <br />
                        <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{t.passenger.email}</span>
                      </>
                    )}
                  </td>
                  <td>{t.type}</td>
                  <td>{t.subject}</td>
                  <td>{t.bookingReference ?? "—"}</td>
                  <td>{statusBadge(t.status)}</td>
                  <td>{formatDate(t.updatedAt)}</td>
                  <td>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void openSupportTicket(t.id)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {supportTickets.length === 0 && <div className="empty-state">No support tickets yet.</div>}

          {openSupport && (
            <div style={{ padding: "0 1.2rem 1rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "0.5rem" }}>
                <h4 style={{ margin: "0.4rem 0" }}>
                  {openSupport.reference} — {openSupport.subject}
                </h4>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpenSupport(null)}>
                  Close
                </button>
              </div>
              <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.7rem" }}>
                {SUPPORT_TICKET_STATUSES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`btn btn-sm ${openSupport.status === s ? "btn-primary" : "btn-ghost"}`}
                    onClick={() => void setSupportStatus(s)}
                  >
                    {s}
                  </button>
                ))}
              </div>
              <div style={{ display: "grid", gap: "0.6rem" }}>
                {(openSupport.messages ?? []).map((m) => (
                  <div key={m.id} style={{ fontSize: "0.93rem" }}>
                    <strong>
                      {openSupport.passenger && m.authorId === openSupport.passenger.id
                        ? `${openSupport.passenger.firstName} ${openSupport.passenger.lastName}`
                        : "Skyline Air support"}
                    </strong>{" "}
                    <span style={{ color: "var(--muted)", fontSize: "0.82rem" }}>
                      {m.authorRole ?? ""} · {formatDate(m.createdAt)} · {formatTime(m.createdAt)}
                    </span>
                    <div style={{ whiteSpace: "pre-wrap" }}>{m.body}</div>
                  </div>
                ))}
              </div>
              <p style={{ color: "var(--muted)", fontSize: "0.88rem", marginTop: "0.7rem" }}>
                Replies are posted from a signed-in staff account: a customer service representative
                signs in on the account page, where this queue and the reply box are available.
                Status changes made here notify the passenger immediately.
              </p>
            </div>
          )}
          <p style={{ padding: "0 1.2rem 0.8rem", color: "var(--muted)", fontSize: "0.88rem" }}>
            Permission-gated (support:manage) and audit-logged. Booking-assistance actions (cancel /
            modify) run from the bookings tools under the same RBAC.
          </p>
        </section>
      )}

      {supportVisible && (
        <section className="table-wrap">
          <h3>Notification delivery log ({deliveryLog.length})</h3>
          <div style={{ padding: "0 1.2rem 0.8rem", display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runCheckInDispatch()}>
              Run check-in-opened dispatch
            </button>
            {dispatchNotice && <span style={{ fontSize: "0.9rem" }}>{dispatchNotice}</span>}
          </div>
          <table className="data">
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Channel</th>
                <th>Recipient</th>
                <th>Status</th>
                <th>Provider / detail</th>
              </tr>
            </thead>
            <tbody>
              {deliveryLog.map((n) => (
                <tr key={n.id}>
                  <td>
                    {formatDate(n.createdAt)}
                    <br />
                    <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{formatTime(n.createdAt)}</span>
                  </td>
                  <td>
                    <code>{n.event}</code>
                  </td>
                  <td>{n.channel}</td>
                  <td>{n.recipientEmail}</td>
                  <td>
                    {n.status === "SENT" ? (
                      <span className="badge badge-green">SENT</span>
                    ) : n.status === "FAILED" ? (
                      <span className="badge badge-red">FAILED</span>
                    ) : n.status === "NOT_CONFIGURED" ? (
                      <span className="badge badge-amber">NOT CONFIGURED</span>
                    ) : (
                      <span className="badge badge-sky">{n.status}</span>
                    )}
                  </td>
                  <td>
                    <span style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                      {n.channel === "EMAIL"
                        ? `${n.provider ?? "—"}${n.providerReference ? ` · ${n.providerReference}` : ""}${n.failureReason ? ` · ${n.failureReason}` : ""}`
                        : "in-app inbox"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ padding: "0 1.2rem 0.8rem", color: "var(--muted)", fontSize: "0.88rem" }}>
            Statuses are truthful: NOT CONFIGURED means no email provider is configured, so the email
            was not sent (provider choice pending — roadmap §6.3). In-app notifications are delivered
            to the passenger&apos;s account inbox.
          </p>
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
