"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import styles from "./admin.module.css";
import { TableControls, useTable } from "./table-controls";
import {
  AdminFlight,
  AdminPassenger,
  AdminStats,
  Airport,
  AuditLog,
  AuthUser,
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
  getToken,
  isStaffRole,
  setAdminKey,
  setToken,
} from "../../lib/api";
import { HERO_IMAGE } from "../../lib/images";
import dynamic from "next/dynamic";
const OpsSections = dynamic(() => import("./ops"), { loading: () => <div className="skeleton" /> });
const FinanceSection = dynamic(() => import("./finance"), { loading: () => <div className="skeleton" /> });
const AnalyticsSection = dynamic(() => import("./analytics"), { loading: () => <div className="skeleton" /> });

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

export type AdminSection =
  | "overview" | "flights" | "fleet" | "network" | "bookings" | "passengers"
  | "finance" | "reports" | "staff" | "support" | "audit";

// How this tab is authorised: a signed-in staff account (primary —
// email + password at the gate, JWT via lib/api setToken) or the shared
// integration key (secondary, sessionStorage only). The API accepts
// either credential and enforces role permissions server-side.
type ConsoleIdentity = { kind: "staff"; user: AuthUser } | { kind: "key" };

const NAV: { group: string; items: { section: AdminSection; label: string; href: string }[] }[] = [
  { group: "Console", items: [{ section: "overview", label: "Overview", href: "/admin" }] },
  {
    group: "Operations",
    items: [
      { section: "flights", label: "Flights", href: "/admin/flights" },
      { section: "fleet", label: "Fleet & maintenance", href: "/admin/fleet" },
      { section: "network", label: "Airports & routes", href: "/admin/network" },
    ],
  },
  {
    group: "Commercial",
    items: [
      { section: "bookings", label: "Bookings", href: "/admin/bookings" },
      { section: "passengers", label: "Passengers & CRM", href: "/admin/passengers" },
      { section: "finance", label: "Finance", href: "/admin/finance" },
      { section: "reports", label: "Analytics & reports", href: "/admin/reports" },
    ],
  },
  {
    group: "People & support",
    items: [
      { section: "staff", label: "Staff", href: "/admin/staff" },
      { section: "support", label: "Support & notifications", href: "/admin/support" },
      { section: "audit", label: "Audit log", href: "/admin/audit" },
    ],
  },
];

const SECTION_COPY: Record<AdminSection, { title: string; blurb: string }> = {
  overview: { title: "Operations overview", blurb: "The Skyline Air network at a glance — flights, reservations, fleet and crew, computed from the operations database every time this page loads or refreshes." },
  flights: { title: "Flights", blurb: "The live schedule with occupancy, plus flight creation, status transitions and crew assignment. Statuses are schedule records entered by staff — not live aircraft tracking." },
  fleet: { title: "Fleet & maintenance", blurb: "The aircraft registry and maintenance records. Operational records only — they do not replace certified maintenance systems." },
  network: { title: "Airports & routes", blurb: "The network as data: airports and the routes between them, exactly as the booking engine reads them." },
  bookings: { title: "Bookings", blurb: "The latest reservations on the network, with payment state shown truthfully — a stub or TEST payment is never presented as collected revenue." },
  passengers: { title: "Passengers & CRM", blurb: "Registered passengers, their bookings and CRM profiles. Permission-gated and recorded in the audit log." },
  finance: { title: "Finance", blurb: "Collected revenue, refunds and expenses, computed from payment records. Only provider-verified payments count as collected." },
  reports: { title: "Analytics & reports", blurb: "Charts and exports computed from live records for the selected period. Booked value is labelled separately and is not revenue." },
  staff: { title: "Staff", blurb: "Staff accounts and roles. Permissions follow each account's role; only a Super Administrator can create or change a Super Administrator." },
  support: { title: "Support & notifications", blurb: "The passenger support queue and the notification delivery log, with truthful delivery statuses." },
  audit: { title: "Audit log", blurb: "Permission-gated reads and every staff-account change, newest first." },
};

// Inline SVG meter — replaces width-percentage divs so the admin
// files carry no inline styles.
function Meter({ pct, hot = false, label }: { pct: number; hot?: boolean; label: string }) {
  const w = Math.max(0, Math.min(100, pct));
  return (
    <svg className={styles.meter} viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label={label}>
      <rect width="100" height="8" rx="4" className={styles.meterTrack} />
      <rect width={w} height="8" rx="4" className={hot ? styles.meterFillHot : styles.meterFill} />
    </svg>
  );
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

export default function AdminConsole({ section }: { section: AdminSection }) {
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
  // Redesign (preview view 3): a wider bookings window powers the
  // bookings-by-day chart, and loadedAt stamps the header pill so the
  // page never implies fresher data than it actually holds.
  const [chartBookings, setChartBookings] = useState<Booking[]>([]);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The console sits behind staff sign-in (email + password, JWT in
  // localStorage via setToken) with the shared integration key as a
  // secondary option (sessionStorage only, cleared when the tab
  // closes). Both are sent by the shared API client; the API decides.
  const [locked, setLocked] = useState(false);
  const [identity, setIdentity] = useState<ConsoleIdentity | null>(null);
  const [emailInput, setEmailInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const resetConsoleData = useCallback(() => {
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
    setChartBookings([]);
    setLoadedAt(null);
  }, []);

  const load = useCallback(async () => {
    // Resolve who this tab is before loading anything: a stored staff
    // token wins, then the integration key. A passenger token (shared
    // with /account) never unlocks the console and is left untouched;
    // an expired/invalid token is dropped.
    let who: ConsoleIdentity | null = null;
    if (getToken()) {
      try {
        const me = await api<{ user: AuthUser }>("/api/auth/me");
        if (isStaffRole(me.user.role)) who = { kind: "staff", user: me.user };
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "INVALID_TOKEN" || code === "AUTH_REQUIRED") setToken(null);
      }
    }
    if (!who && getAdminKey()) who = { kind: "key" };
    setIdentity(who);
    if (!who) {
      resetConsoleData();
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
      // Redesign: the bookings-by-day chart reads a wider window than
      // the 25-row table below. Non-fatal — if it fails, the chart
      // falls back to the table's rows and says so in its caption.
      try {
        const wide = await api<{ bookings: Booking[] }>("/api/admin/bookings?limit=200");
        setChartBookings(wide.bookings);
      } catch {
        setChartBookings([]);
      }
      setLoadedAt(new Date().toISOString());
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not load dashboard data.";
      const code = (err as { code?: string }).code;
      if (code === "PERMISSION_DENIED" && who.kind === "staff") {
        // Signed in, but this role may not open the operations console
        // (admin:dashboard). Keep the identity so the gate can say who
        // is signed in and offer sign-out, instead of a bare form.
        resetConsoleData();
        setLocked(true);
        setError("Your staff role does not have access to the operations console.");
      } else if (
        code === "ADMIN_KEY_REQUIRED" ||
        code === "INVALID_TOKEN" ||
        code === "AUTH_REQUIRED" ||
        message.toLowerCase().includes("admin key")
      ) {
        // Credential not accepted (wrong integration key, or an expired
        // staff session): drop it and return to the locked state.
        if (who.kind === "key") setAdminKey(null);
        else setToken(null);
        setIdentity(null);
        resetConsoleData();
        setLocked(true);
        setError(
          who.kind === "key"
            ? "That integration key was not accepted. Please try again."
            : "Your session has expired. Please sign in again.",
        );
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  }, [resetConsoleData]);

  useEffect(() => {
    load();
  }, [load]);

  // Primary gate: staff email + password via the existing account login.
  // The token is stored only after the role is verified as staff — a
  // passenger account never unlocks the console (and its existing
  // /account session is not overwritten by a failed attempt here).
  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    setError(null);
    try {
      const data = await api<{ token: string; user: AuthUser }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: emailInput.trim(), password: passwordInput }),
      });
      if (!isStaffRole(data.user.role)) {
        setAuthError("That account does not have staff access to the operations console.");
        return;
      }
      setToken(data.token);
      setPasswordInput("");
      await load();
    } catch (err) {
      // Generic on purpose: never reveal whether the email exists or
      // which part failed.
      const code = (err as { code?: string }).code;
      setAuthError(
        code === "INVALID_CREDENTIALS"
          ? "Email or password is incorrect. Please try again."
          : "Could not sign in. Please try again.",
      );
    } finally {
      setAuthBusy(false);
    }
  }

  // Secondary gate: the shared integration key (break-glass /
  // integrations), kept only for this browser tab.
  function unlockWithKey(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setError(null);
    setAdminKey(keyInput.trim());
    setKeyInput("");
    void load();
  }

  // Sign out / lock: clear both credentials so the console is fully
  // locked again (the staff token is shared with /account, so this
  // signs the account out there too).
  function lock() {
    setToken(null);
    setAdminKey(null);
    setIdentity(null);
    setPasswordInput("");
    setAuthError(null);
    setError(null);
    resetConsoleData();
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
  // account (the message endpoint is account-based), so this console
  // offers the queue, the thread and status changes — the reply itself
  // happens on the account page when a CSR is signed in there (a staff
  // sign-in here shares that session). Nothing here pretends otherwise.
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

  // Redesign (preview view 3): everything in the ops strip, charts and
  // alert cards is computed here from the data loaded above — no
  // stored, sampled or sample statistics anywhere on this page.
  const todayKey = new Date().toDateString();
  const todaysFlights = flights.filter((f) => new Date(f.departureAt).toDateString() === todayKey);
  const airborneNow = flights.filter((f) => f.status === "DEPARTED" || f.status === "IN_TRANSIT").length;
  const delayedFlights = flights.filter((f) => f.status === "DELAYED");
  const cancelledToday = todaysFlights.filter((f) => f.status === "CANCELLED").length;
  const onTimeToday = todaysFlights.filter((f) => f.status !== "DELAYED" && f.status !== "CANCELLED").length;
  const onTimePct = todaysFlights.length > 0 ? Math.round((100 * onTimeToday) / todaysFlights.length) : null;
  const passengersToday = todaysFlights.reduce((sum, f) => sum + f.seatsSold, 0);
  const openSupportCount = supportTickets.filter((t) => t.status === "OPEN").length;

  // Bookings by day for the last seven days, from the widest bookings
  // window loaded (the chart fetch, falling back to the table's rows).
  const chartSource = chartBookings.length > 0 ? chartBookings : bookings;
  const dayBars = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    const key = d.toDateString();
    return {
      key,
      label: d.toLocaleDateString("en-GB", { weekday: "short" }),
      count: chartSource.filter((b) => new Date(b.createdAt).toDateString() === key).length,
    };
  });
  const dayBarMax = Math.max(1, ...dayBars.map((d) => d.count));
  const topRouteMax = Math.max(1, ...(stats?.topRoutes.map((r) => r.bookings) ?? [1]));

  const alertLines: { text: string; value: string }[] = [];
  for (const f of delayedFlights.slice(0, 3)) {
    alertLines.push({ text: `${f.flightNumber} ${f.origin} → ${f.destination} delayed`, value: formatTime(f.departureAt) });
  }
  if (delayedFlights.length > 3) {
    alertLines.push({ text: `+${delayedFlights.length - 3} more delayed flights`, value: "" });
  }
  if (cancelledToday > 0) {
    alertLines.push({ text: "Cancellations today", value: String(cancelledToday) });
  }
  if ((stats?.totals.aircraftUnderMaintenance ?? 0) > 0) {
    alertLines.push({ text: "Aircraft in maintenance", value: String(stats?.totals.aircraftUnderMaintenance) });
  }
  if (supportVisible && openSupportCount > 0) {
    alertLines.push({ text: "Open support tickets", value: String(openSupportCount) });
  }
  if ((stats?.bookingsByStatus.PENDING ?? 0) > 0) {
    alertLines.push({ text: "Bookings pending payment", value: String(stats?.bookingsByStatus.PENDING) });
  }

  // Client-side search/filter/pagination over the fetched rows.
  const flightsTable = useTable(flights, (f) => `${f.flightNumber} ${f.airline} ${f.origin} ${f.destination} ${f.status}`, (f) => f.status);
  const bookingsTable = useTable(bookings, (b) => `${b.reference} ${b.passenger.firstName} ${b.passenger.lastName} ${b.passenger.email} ${b.flight.flightNumber} ${b.status}`, (b) => b.status);
  const staffTable = useTable(employees, (e) => `${e.employeeId} ${e.user.firstName} ${e.user.lastName} ${e.user.email} ${e.department} ${e.position} ${e.category} ${e.status}`, (e) => e.status);
  const passengersTable = useTable(passengers, (x) => `${x.firstName} ${x.lastName} ${x.email} ${x.phone ?? ""}`);
  const supportTable = useTable(supportTickets, (t) => `${t.reference} ${t.subject} ${t.type} ${t.status} ${t.passenger?.email ?? ""} ${t.bookingReference ?? ""}`, (t) => t.status);
  const notificationsTable = useTable(deliveryLog, (n) => `${n.event} ${n.channel} ${n.recipientEmail} ${n.status} ${n.subject}`, (n) => n.status);
  const auditTable = useTable(auditLogs, (a) => `${a.actor} ${a.actorRole ?? ""} ${a.action} ${a.entity} ${a.entityId ?? ""}`, (a) => a.action);

  const copy = SECTION_COPY[section];

  // Locked state: full cinematic sign-in screen. Presentation only —
  // the same signIn / unlockWithKey / lock handlers and role checks
  // below gate the console; the integrated hero image is reused as-is.
  if (locked) {
    return (
      <main className={styles.loginShell} id="main">
        <div className={styles.loginCard}>
          <div className={styles.loginVisual}>
            {/* eslint-disable-next-line @next/next/no-img-element -- integrated hero asset, reused untouched */}
            <img
              className={styles.loginVisualImg}
              src={HERO_IMAGE.src}
              alt={HERO_IMAGE.alt}
              width={1600}
              height={900}
              fetchPriority="high"
              decoding="async"
            />
            <div className={styles.loginVisualTop}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/images/logo-mark.svg" alt="" width={38} height={38} decoding="async" />
              <div>
                <b>Skyline Air</b>
                <span>Operations console</span>
              </div>
            </div>
            <div className={styles.loginVisualCopy}>
              <p className={styles.loginEyebrow}>Staff only</p>
              <h2>
                Fly smarter. <span>Manage better.</span>
              </h2>
              <p>
                Flights, bookings, fleet, finance and support — one console, gated by your staff
                role&rsquo;s permissions and audit-logged.
              </p>
            </div>
          </div>
          <div className={styles.loginFormSide}>
            {identity?.kind === "staff" ? (
              <>
                <p className={styles.loginKicker}>Signed in</p>
                <h1>Console not available to this role</h1>
                <p className={styles.loginNote}>
                  Signed in as {identity.user.firstName} {identity.user.lastName} (
                  {identity.user.email} · {identity.user.role}). This account cannot open the
                  operations console — sign out and use an account whose role includes console
                  access, or use the integration key below.
                </p>
                {error && <div className="error-box">{error}</div>}
                <button type="button" className={styles.loginGhostBtn} onClick={lock}>
                  Sign out
                </button>
              </>
            ) : (
              <>
                <p className={styles.loginKicker}>Welcome back</p>
                <h1>Staff sign in</h1>
                <p className={styles.loginNote}>
                  Sign in with your staff email and password to view operations data. What you can
                  see and do follows your role&rsquo;s permissions.
                </p>
                {error && <div className="error-box">{error}</div>}
                {authError && <div className="error-box">{authError}</div>}
                <form onSubmit={signIn} className={styles.loginForm}>
                  <label className={styles.loginField}>
                    Staff email
                    <input
                      type="email"
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      required
                      autoComplete="username"
                      placeholder="you@skylineair.example"
                    />
                  </label>
                  <label className={styles.loginField}>
                    Password
                    <input
                      type="password"
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      required
                      autoComplete="current-password"
                      placeholder="Your staff password"
                    />
                  </label>
                  <button
                    type="submit"
                    className={styles.loginSubmit}
                    disabled={authBusy || loading}
                  >
                    {authBusy ? "Signing in…" : "Sign in to console"}
                    <span aria-hidden="true">→</span>
                  </button>
                </form>
              </>
            )}
            <details className={styles.loginKeyBox}>
              <summary>Use an integration key instead</summary>
              <p>
                For integrations and break-glass access only. The key is kept only for this browser
                tab.
              </p>
              <form onSubmit={unlockWithKey} className={styles.loginForm}>
                <label className={styles.loginField}>
                  Integration key
                  <input
                    type="password"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    required
                    autoComplete="off"
                    placeholder="Admin API key"
                  />
                </label>
                <button type="submit" className={styles.loginGhostBtn} disabled={loading}>
                  {loading ? "Checking…" : "Unlock with key"}
                </button>
              </form>
            </details>
            <p className={styles.loginFoot}>
              Card payments run in Flutterwave TEST mode — booked value is never collected revenue.
            </p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.sideBrand}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/images/logo-mark.svg" alt="" width={34} height={34} decoding="async" />
          <div>
            <b>Skyline Air</b>
            <span>Operations console</span>
          </div>
        </div>
        <nav aria-label="Admin sections">
          {NAV.map((g) => (
            <div key={g.group}>
              <div className={styles.sideGroup}>{g.group}</div>
              <div className={styles.sideNav}>
                {g.items.map((item) => (
                  <Link
                    key={item.section}
                    href={item.href}
                    className={`${styles.sideLink} ${section === item.section ? styles.sideLinkActive : ""}`}
                    aria-current={section === item.section ? "page" : undefined}
                  >
                    <span className={styles.sideDot} aria-hidden="true" />
                    {item.label}
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <p className={styles.sideFoot}>
          Staff only. Every section is permission-gated by the API and reads of passenger or staff
          data are audit-logged.
        </p>
      </aside>
      <main className={styles.content} id="main">
      <header className="admin-head">
        <div className="admin-head-copy">
          <span className="health-pill">
            <span className="live-dot" />
            {stats && loadedAt ? `Operations data · updated ${formatTime(loadedAt)}` : "Staff operations console"}
          </span>
          <h1>{copy.title}</h1>
          <p>{copy.blurb}</p>
          <div className={styles.headActions}>
            <button type="button" className="btn btn-primary btn-sm" onClick={load} disabled={loading}>
              {loading ? "Refreshing…" : "↻ Refresh"}
            </button>
            {!locked && identity?.kind === "staff" && (
              <>
                <span className={styles.mutedSm}>
                  Signed in as {identity.user.firstName} {identity.user.lastName} (
                  {identity.user.email} · {identity.user.role})
                </span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={lock}>
                  Sign out
                </button>
              </>
            )}
            {!locked && identity?.kind === "key" && (
              <>
                <span className={styles.mutedSm}>Integration key session</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={lock}>
                  Lock
                </button>
              </>
            )}
          </div>
        </div>
        <div className="admin-head-visual" aria-hidden="true">
          <div className={`cloudband ${styles.cloudTop}`} />
          <div className={`cloudband ${styles.cloudLow}`} />
          <svg viewBox="0 0 24 24" fill="#ffffff" role="presentation">
            <path d="M21.5 15.5v-2l-8.5-5V3.5a1.5 1.5 0 0 0-3 0v5l-8.5 5v2l8.5-2.5v5L7 20v1.5h3.5L12 20l1.5 1.5H17V20l-3.5-2v-5l8.5 2.5z" />
          </svg>
        </div>
      </header>

      <div className={`notice notice-amber ${styles.noticeGap}`}>
        Staff only — this console is protected by staff sign-in and role permissions. Card payments
        run in Flutterwave TEST mode (or the stub provider where configured), so “booked value” is
        the value of confirmed bookings, not collected revenue.
      </div>

      {error && <div className="error-box">{error}</div>}

      {loading && !stats && (
        <>
          <div className="skeleton" />
          <div className="skeleton" />
          <div className="skeleton" />
        </>
      )}

      {stats && section === "overview" && (
        <>
          <section className="ops-strip" aria-label="Operations right now">
            <div>
              <span className="live-badge on-dark">
                <span className="live-dot" /> Live
              </span>
              <div className="ops-lab">Skyline operations</div>
            </div>
            <div>
              <div className="ops-num">{airborneNow}</div>
              <div className="ops-lab">Airborne now</div>
            </div>
            <div>
              <div className="ops-num">{onTimePct === null ? "—" : `${onTimePct}%`}</div>
              <div className="ops-lab">On-time today</div>
            </div>
            <div>
              <div className="ops-num">{delayedFlights.length}</div>
              <div className="ops-lab">Active delays</div>
            </div>
            <div className="ops-side">
              <div className="ops-big">{todaysFlights.length} departures today</div>
              <div className="ops-small">
                {passengersToday.toLocaleString()} passengers booked on them · {formatDate(new Date().toISOString())}
              </div>
            </div>
          </section>

          <section className="stat-grid" id="overview">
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
            ].map((c) => (
              <div className="stat-card" key={c.label}>
                <div className="stat-label">{c.label}</div>
                <div className="stat-value">{c.value}</div>
                <div className="stat-sub">{c.sub}</div>
              </div>
            ))}
          </section>

          <section className={`table-wrap ${styles.padB}`}>
            <h3>Network health</h3>
            <div className="charts-grid">
              <div className="chart-card">
                <h4>Network load factor</h4>
                <div className="gauge-wrap">
                  <svg viewBox="0 0 200 112" width="100%" role="img" aria-label={`Load factor ${stats.occupancy.soldPercent} percent`}>
                    <path d="M20 100 A 80 80 0 0 1 180 100" fill="none" stroke="#e3edf5" strokeWidth="14" strokeLinecap="round" />
                    <path
                      d="M20 100 A 80 80 0 0 1 180 100"
                      fill="none"
                      stroke="#0b5fa5"
                      strokeWidth="14"
                      strokeLinecap="round"
                      pathLength={100}
                      strokeDasharray={`${Math.min(100, stats.occupancy.soldPercent)} 100`}
                    />
                  </svg>
                  <div className="gauge-num">{stats.occupancy.soldPercent}%</div>
                  <div className="gauge-lab">Seats sold</div>
                </div>
                <p className="chart-caption">
                  {(stats.occupancy.capacity - stats.occupancy.available).toLocaleString()} of{" "}
                  {stats.occupancy.capacity.toLocaleString()} seats sold across scheduled flights.
                </p>
              </div>
              <div className="chart-card">
                <h4>Bookings by day</h4>
                <div className="bars-row">
                  {dayBars.map((d) => (
                    <div key={d.key} className={`bar-col${d.count > 0 && d.count === dayBarMax ? " peak" : ""}`}>
                      <span className="bar-val">{d.count}</span>
                      <svg className={styles.dayBar} viewBox="0 0 44 100" preserveAspectRatio="none" role="img" aria-label={`${d.label}: ${d.count} bookings`}>
                        <rect x="0" y={100 - Math.max(4, (d.count / dayBarMax) * 100)} width="44" height={Math.max(4, (d.count / dayBarMax) * 100)} rx="4" className={d.count > 0 && d.count === dayBarMax ? styles.dayBarPeak : styles.dayBarFill} />
                      </svg>
                      <span className="bar-day">{d.label}</span>
                    </div>
                  ))}
                </div>
                <p className="chart-caption">
                  Bookings created per day over the last 7 days, counted from the latest {chartSource.length}{" "}
                  bookings
                  {chartSource.length < stats.totals.bookings
                    ? ` of ${stats.totals.bookings} in total.`
                    : " — every booking in the system."}
                </p>
              </div>
              <div className="chart-card">
                <h4>Top routes</h4>
                {stats.topRoutes.length === 0 && (
                  <p className="chart-caption">No bookings yet — routes appear here as reservations are made.</p>
                )}
                {stats.topRoutes.slice(0, 5).map((r, i) => (
                  <div key={r.route} className={`prog-row${i === 0 ? " hot" : ""}`}>
                    <span className="prog-label">{r.route}</span>
                    <span className="prog-pct">
                      {r.bookings} booking{r.bookings === 1 ? "" : "s"} · {r.seats} seats
                    </span>
                    <Meter pct={Math.max(4, (r.bookings / topRouteMax) * 100)} hot={i === 0} label={`${r.route}: ${r.bookings} bookings`} />
                  </div>
                ))}
                {stats.topRoutes.length > 0 && (
                  <p className="chart-caption">Busiest routes by bookings across the network.</p>
                )}
              </div>
            </div>
            <div className={styles.padTop}>
              <div className={styles.mt1}>
                <div className={styles.boldMb}>Bookings by status</div>
                {Object.keys(stats.bookingsByStatus).length === 0 ? (
                  <span className={styles.muted}>No bookings yet</span>
                ) : (
                  <div className={styles.donutRow}>
                    <svg viewBox="0 0 120 120" width="120" height="120" role="img" aria-label={`Bookings by status: ${Object.entries(stats.bookingsByStatus).map(([st, c]) => `${c} ${st}`).join(", ")}`}>
                      {(() => {
                        const entries = Object.entries(stats.bookingsByStatus);
                        const total = entries.reduce((sum, [, c]) => sum + c, 0) || 1;
                        const colours = ["#0b5fa5", "#22b8e6", "#f59e0b", "#0e9f6e", "#e05252", "#5a7186"];
                        let acc = 0;
                        return entries.map(([st, c], i) => {
                          const frac = c / total;
                          const dash = `${Math.max(0, frac * 100 - 1.5)} ${100 - Math.max(0, frac * 100 - 1.5)}`;
                          const offset = 25 - acc * 100;
                          acc += frac;
                          return (
                            <circle key={st} cx="60" cy="60" r="46" fill="none" stroke={colours[i % colours.length]} strokeWidth="16" pathLength={100} strokeDasharray={dash} strokeDashoffset={offset} />
                          );
                        });
                      })()}
                      <text x="60" y="58" textAnchor="middle" fontSize="20" fontWeight="800" fill="#0a4d8c">
                        {Object.values(stats.bookingsByStatus).reduce((a, b) => a + b, 0)}
                      </text>
                      <text x="60" y="74" textAnchor="middle" fontSize="9" fill="#54687c">bookings</text>
                    </svg>
                    <div className={styles.donutLegend}>
                      {Object.entries(stats.bookingsByStatus).map(([status, count]) => (
                        <span key={status}>
                          {statusBadge(status)} × {count}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          <div className="mini-grid">
            <div className="mini-card">
              <h4>⚠ Alerts</h4>
              {alertLines.length === 0 ? (
                <p className="mini-note">
                  No active alerts — no delayed flights, no cancellations today and no queues waiting on
                  attention.
                </p>
              ) : (
                <ul>
                  {alertLines.map((a) => (
                    <li key={a.text}>
                      {a.text}
                      {a.value && <span>{a.value}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="mini-card">
              <h4>Fleet status</h4>
              <div className="mini-big">{stats.totals.aircraft ?? 0}</div>
              <ul>
                <li>
                  Available <span>{stats.totals.aircraftAvailable ?? 0}</span>
                </li>
                <li>
                  In maintenance <span>{stats.totals.aircraftUnderMaintenance ?? 0}</span>
                </li>
              </ul>
              <p className="mini-note">
                From the aircraft registry. Airworthiness and maintenance decisions stay with qualified
                personnel — this card only reports status.
              </p>
            </div>
            {employeesVisible && (
              <div className="mini-card">
                <h4>Crew &amp; staff</h4>
                <div className="mini-big">{employees.length}</div>
                <ul>
                  <li>
                    Active <span>{employees.filter((e) => e.status === "ACTIVE").length}</span>
                  </li>
                  <li>
                    On leave <span>{employees.filter((e) => e.status === "ON_LEAVE").length}</span>
                  </li>
                </ul>
                <p className="mini-note">Staff accounts by status — the full roster is under Staff in the sidebar.</p>
              </div>
            )}
          </div>
        </>
      )}

      {section === "flights" && stats && loadedAt && flights.length === 0 && (
        <div className={styles.empty}><b>No flights loaded.</b> Either none are scheduled yet, or this credential cannot read the schedule.</div>
      )}
      {section === "flights" && flights.length > 0 && (
        <section className="table-wrap" id="flights">
          <h3>Flights ({flights.length})</h3>
          <TableControls id="flights" label="flights" table={flightsTable} />
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Flight</th>
                <th scope="col">Route</th>
                <th scope="col">Departure</th>
                <th scope="col">Aircraft</th>
                <th scope="col">Seats sold</th>
                <th scope="col">Occupancy</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {flightsTable.paged.map((f) => (
                <tr key={f.id}>
                  <td>
                    <strong>{f.flightNumber}</strong>
                    <br />
                    <span className={styles.mutedSm}>{f.airline}</span>
                  </td>
                  <td>
                    {f.origin} → {f.destination}
                  </td>
                  <td>
                    {formatDate(f.departureAt)}
                    <br />
                    <span className={styles.mutedSm}>{formatTime(f.departureAt)}</span>
                  </td>
                  <td>{f.aircraft ?? "—"}</td>
                  <td>
                    {f.seatsSold} / {f.totalSeats}
                  </td>
                  <td>
                    <div className={styles.flexCentre}>
                      <Meter pct={f.occupancyPercent} label={`${f.flightNumber} occupancy ${f.occupancyPercent} percent`} />
                      <span>{f.occupancyPercent}%</span>
                    </div>
                  </td>
                  <td>{statusBadge(f.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={styles.notePad}>
            Search and paging run over the {flights.length} flights loaded from the API.
          </p>
        </section>
      )}

      {stats && (section === "flights" || section === "fleet" || section === "network") && (
        <OpsSections
          flights={flights}
          airports={airports}
          onChanged={() => void load()}
          part={section === "flights" ? "flights" : section === "fleet" ? "fleet" : "network"}
        />
      )}

      {/* Phase 6: finance (Module J) — self-gating on finance:read. */}
      {stats && section === "finance" && <FinanceSection />}

      {/* Phase 8: analytics & reports (Module M) — self-gating on reports:read. */}
      {stats && section === "reports" && <AnalyticsSection />}

      {section === "bookings" && stats && loadedAt && bookings.length === 0 && (
        <div className={styles.empty}><b>No bookings loaded.</b> Either none exist yet, or this credential cannot read reservations.</div>
      )}
      {section === "bookings" && bookings.length > 0 && (
        <section className="table-wrap" id="bookings">
          <h3>Latest bookings ({bookings.length})</h3>
          <TableControls id="bookings" label="bookings" table={bookingsTable} />
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Passenger</th>
                <th scope="col">Flight</th>
                <th scope="col">Class</th>
                <th scope="col">Travellers</th>
                <th scope="col">Seats</th>
                <th scope="col">Total</th>
                <th scope="col">Payment</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {bookingsTable.paged.map((b) => (
                <tr key={b.reference}>
                  <td>
                    <strong>{b.reference}</strong>
                  </td>
                  <td>
                    {b.passenger.firstName} {b.passenger.lastName}
                    <br />
                    <span className={styles.mutedSm}>{b.passenger.email}</span>
                  </td>
                  <td>
                    {b.flight.flightNumber} · {b.flight.origin} → {b.flight.destination}
                    <br />
                    <span className={styles.mutedSm}>{formatDate(b.flight.departureAt)}</span>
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
                  <td>{b.payment ? `${b.payment.status}${b.payment.collected ? "" : " (not collected)"}` : "—"}</td>
                  <td>{statusBadge(b.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {section === "staff" && stats && loadedAt && !employeesVisible && (
        <div className={styles.empty}><b>Staff roster not available to this credential.</b> The employees:read permission is required; the API enforces it on every request.</div>
      )}
      {section === "staff" && employeesVisible && (
        <section className="table-wrap" id="staff">
          <h3>Staff / employees ({employees.length})</h3>
          <TableControls id="staff" label="staff" table={staffTable} />
          {empNotice && (
            <div className={`notice notice-sky ${styles.cardPad}`}>{empNotice}</div>
          )}
          {empError && (
            <div className={`error-box ${styles.cardPad}`}>{empError}</div>
          )}
          {employees.length === 0 && (
            <p className={styles.mutedPad}>
              No staff accounts yet{empWritable ? " — create the first one with the form below." : "."}
            </p>
          )}
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Department</th>
                <th scope="col">Position</th>
                <th scope="col">Category</th>
                <th scope="col">Status</th>
                {empWritable && <th scope="col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {staffTable.paged.map((emp) => (
                <Fragment key={emp.id}>
                  <tr>
                    <td>
                      <strong>{emp.employeeId}</strong>
                    </td>
                    <td>
                      {emp.user.firstName} {emp.user.lastName}
                      <br />
                      <span className={styles.mutedSm}>{emp.user.email}</span>
                      {emp.user.phone && (
                        <>
                          <br />
                          <span className={styles.mutedSm}>{emp.user.phone}</span>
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
                          className={`form-grid ${styles.cellPad}`}
                         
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
                          <div className={styles.flexEnd}>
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
          <p className={styles.notePad}>
            Staff sign in with their own account — permissions follow their role (Phase 2 RBAC).
            Only a Super Administrator can create or change a Super Administrator account.
          </p>

          {empWritable && (
            <form className={`panel ${styles.cardPadLg}`} onSubmit={createEmployee}>
              <h3 className={styles.mt0}>Add a staff account</h3>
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
              <button type="submit" className={`btn btn-primary ${styles.mt1}`} disabled={empBusy}>
                {empBusy ? "Creating…" : "Create staff account"}
              </button>
            </form>
          )}
        </section>
      )}

      {section === "passengers" && stats && loadedAt && passengers.length === 0 && (
        <div className={styles.empty}><b>No passengers loaded.</b> Either none are registered yet, or this credential cannot read passenger records.</div>
      )}
      {section === "passengers" && passengers.length > 0 && (
        <section className="table-wrap" id="passengers">
          <h3>Passengers ({passengers.length})</h3>
          <TableControls id="passengers" label="passengers" table={passengersTable} />
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Passenger</th>
                <th scope="col">Phone</th>
                <th scope="col">Bookings</th>
                <th scope="col">Account</th>
                <th scope="col">Joined</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {passengersTable.paged.map((p) => (
                <tr key={p.id}>
                  <td>
                    {p.firstName} {p.lastName}
                    <br />
                    <span className={styles.mutedSm}>{p.email}</span>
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
            <div className={styles.padXb}>
              <div className={styles.rowBetween}>
                <h4 className={styles.my04}>
                  Bookings — {selectedPassenger.firstName} {selectedPassenger.lastName}
                  <span className={styles.muted}> ({selectedPassenger.email})</span>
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
                      <th scope="col">Reference</th>
                      <th scope="col">Flight</th>
                      <th scope="col">Date</th>
                      <th scope="col">Class</th>
                      <th scope="col">Travellers</th>
                      <th scope="col">Seats</th>
                      <th scope="col">Total</th>
                      <th scope="col">Status</th>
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
          <p className={styles.notePad}>
            Viewing a passenger&apos;s bookings is permission-gated (passengers:read) and recorded in the audit log.
          </p>
        </section>
      )}

      {section === "passengers" && (crmProfile || crmError) && (
        <section className="table-wrap">
          <h3>CRM profile</h3>
          <div className={styles.padXb}>
            {crmError && <div className="error-box">{crmError}</div>}
            {crmProfile && (
              <>
                <div className={styles.rowBetween}>
                  <h4 className={styles.my04}>
                    {crmProfile.passenger.firstName} {crmProfile.passenger.lastName}
                    <span className={styles.muted}> ({crmProfile.passenger.email})</span>
                  </h4>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCrmProfile(null)}>
                    Close
                  </button>
                </div>
                <p className={styles.mutedMy}>
                  {crmProfile.stats.bookingsCount} booking(s)
                  {Object.entries(crmProfile.stats.bookingsByStatus).map(([s, c]) => ` · ${c} ${s}`).join("")}
                  {" · "}
                  {crmProfile.stats.ticketsCount} ticket(s) · {crmProfile.stats.openSupportTickets} open support ticket(s)
                  {crmProfile.stats.totalPaid.length > 0
                    ? ` · Collected: ${crmProfile.stats.totalPaid.map((t) => formatMoney(t.amount, t.currency)).join(", ")}`
                    : " · No payments collected yet"}
                </p>
                <form className={styles.flexWrapMb} onSubmit={saveCrmTags}>
                  <label className={`field ${styles.flex1w260}`}>
                    CRM tags (comma-separated)
                    <input value={crmTagsDraft} onChange={(e) => setCrmTagsDraft(e.target.value)} placeholder="VIP, FREQUENT_FLYER" />
                  </label>
                  <button type="submit" className="btn btn-primary btn-sm">
                    Save tags
                  </button>
                </form>
                <div className={styles.gridGapLg}>
                  <div>
                    <strong className={styles.smallText}>Internal notes</strong>
                    {crmProfile.notes.length === 0 && (
                      <p className={styles.mutedMy}>No notes yet.</p>
                    )}
                    <ul className={styles.listIndent}>
                      {crmProfile.notes.map((n) => (
                        <li key={n.id}>
                          {n.body}{" "}
                          <span className={styles.mutedNote}>
                            — {n.author}, {formatDate(n.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <form className={styles.flexWrap} onSubmit={addCrmNote}>
                      <input
                        value={crmNoteDraft}
                        onChange={(e) => setCrmNoteDraft(e.target.value)}
                        placeholder="Add an internal note (never shown to the passenger)…"
                        className={styles.flex1w300}
                        maxLength={2000}
                        required
                      />
                      <button type="submit" className="btn btn-ghost btn-sm">
                        Add note
                      </button>
                    </form>
                  </div>
                  <div>
                    <strong className={styles.smallText}>Recent support tickets</strong>
                    {crmProfile.supportTickets.length === 0 && (
                      <p className={styles.mutedMy}>None.</p>
                    )}
                    <ul className={styles.listIndent}>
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

      {section === "support" && stats && loadedAt && !supportVisible && (
        <div className={styles.empty}><b>Support queue not available to this credential.</b> The support:manage permission is required; the API enforces it on every request.</div>
      )}
      {section === "support" && supportVisible && (
        <section className="table-wrap" id="support">
          <h3>Support queue ({supportTickets.length})</h3>
          <TableControls id="support" label="tickets" table={supportTable} />
          {supportError && (
            <div className={styles.padX}>
              <div className="error-box">{supportError}</div>
            </div>
          )}
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Passenger</th>
                <th scope="col">Type</th>
                <th scope="col">Subject</th>
                <th scope="col">Booking</th>
                <th scope="col">Status</th>
                <th scope="col">Updated</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {supportTable.paged.map((t) => (
                <tr key={t.id}>
                  <td>
                    <strong>{t.reference}</strong>
                  </td>
                  <td>
                    {t.passenger ? `${t.passenger.firstName} ${t.passenger.lastName}` : "—"}
                    {t.passenger && (
                      <>
                        <br />
                        <span className={styles.mutedSm}>{t.passenger.email}</span>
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
            <div className={styles.padXb}>
              <div className={styles.rowBetween}>
                <h4 className={styles.my04}>
                  {openSupport.reference} — {openSupport.subject}
                </h4>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpenSupport(null)}>
                  Close
                </button>
              </div>
              <div className={styles.flexWrapMb}>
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
              <div className={styles.gridGap}>
                {(openSupport.messages ?? []).map((m) => (
                  <div className={styles.smallText} key={m.id}>
                    <strong>
                      {openSupport.passenger && m.authorId === openSupport.passenger.id
                        ? `${openSupport.passenger.firstName} ${openSupport.passenger.lastName}`
                        : "Skyline Air support"}
                    </strong>{" "}
                    <span className={styles.mutedNote}>
                      {m.authorRole ?? ""} · {formatDate(m.createdAt)} · {formatTime(m.createdAt)}
                    </span>
                    <div className={styles.preWrap}>{m.body}</div>
                  </div>
                ))}
              </div>
              <p className={styles.mutedNote}>
                Replies are posted from a signed-in staff account: a customer service representative
                signs in on the account page, where this queue and the reply box are available.
                Status changes made here notify the passenger immediately.
              </p>
            </div>
          )}
          <p className={styles.notePad}>
            Permission-gated (support:manage) and audit-logged. Booking-assistance actions (cancel /
            modify) run from the bookings tools under the same RBAC.
          </p>
        </section>
      )}

      {section === "support" && supportVisible && (
        <section className="table-wrap" id="notifications">
          <h3>Notification delivery log ({deliveryLog.length})</h3>
          <TableControls id="notifications" label="notifications" table={notificationsTable} />
          <div className={styles.dispatchRow}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runCheckInDispatch()}>
              Run check-in-opened dispatch
            </button>
            {dispatchNotice && <span className={styles.smallText}>{dispatchNotice}</span>}
          </div>
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Event</th>
                <th scope="col">Channel</th>
                <th scope="col">Recipient</th>
                <th scope="col">Status</th>
                <th scope="col">Provider / detail</th>
              </tr>
            </thead>
            <tbody>
              {notificationsTable.paged.map((n) => (
                <tr key={n.id}>
                  <td>
                    {formatDate(n.createdAt)}
                    <br />
                    <span className={styles.mutedSm}>{formatTime(n.createdAt)}</span>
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
                    <span className={styles.mutedNote}>
                      {n.channel === "EMAIL"
                        ? `${n.provider ?? "—"}${n.providerReference ? ` · ${n.providerReference}` : ""}${n.failureReason ? ` · ${n.failureReason}` : ""}`
                        : "in-app inbox"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={styles.notePad}>
            Statuses are truthful: NOT CONFIGURED means no email provider is configured, so the email
            was not sent (provider choice pending — roadmap §6.3). In-app notifications are delivered
            to the passenger&apos;s account inbox.
          </p>
        </section>
      )}

      {section === "audit" && stats && loadedAt && auditLogs.length === 0 && (
        <div className={styles.empty}><b>No audit entries loaded.</b> Either nothing has been recorded yet, or this credential cannot read the audit log.</div>
      )}
      {section === "audit" && auditLogs.length > 0 && (
        <section className="table-wrap" id="audit">
          <h3>Audit log ({auditLogs.length})</h3>
          <TableControls id="audit" label="audit entries" table={auditTable} statusLabel="Action" />
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Actor</th>
                <th scope="col">Action</th>
                <th scope="col">Entity</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {auditTable.paged.map((l) => (
                <tr key={l.id}>
                  <td>
                    {formatDate(l.createdAt)}
                    <br />
                    <span className={styles.mutedSm}>{formatTime(l.createdAt)}</span>
                  </td>
                  <td>
                    {l.actor === "admin-key" ? "Admin key" : l.actor}
                    {l.actorRole && (
                      <>
                        <br />
                        <span className={styles.mutedSm}>{l.actorRole}</span>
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
                        <span className={styles.mutedSm}>{l.entityId}</span>
                      </>
                    )}
                  </td>
                  <td>
                    <span className={styles.mutedNote}>
                      {l.metadata ? JSON.stringify(l.metadata) : "—"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={styles.notePad}>
            Newest first. Permission-gated reads of passenger and staff data, and every staff-account
            change, are recorded here (Phase 2 audit logging).
          </p>
        </section>
      )}

      {!loading && !error && stats && flights.length === 0 && section === "overview" && (
        <div className="empty-state">No flights in the system yet — run the seed to populate the network.</div>
      )}
      </main>
    </div>
  );
}
