"use client";

// Phase 3 (airline operations) admin sections: flight creation + status
// transitions + crew assignment (Module B), airports & routes as data
// (Module H), and the aircraft fleet with maintenance (Module G).
//
// Each section loads under its own backend permission gate, exactly
// like the Phase 2 sections on the dashboard: a credential that may not
// read a section simply doesn't see it, and write controls are only
// offered after a read succeeded (the API re-checks every write).
// Flight statuses shown here are schedule records entered by staff —
// NOT live aircraft tracking.

import { Fragment, useCallback, useEffect, useState } from "react";
import {
  AIRCRAFT_STATUSES,
  AdminFlight,
  Aircraft,
  Airport,
  CREW_ROLES,
  CrewAssignment,
  Employee,
  FLIGHT_STATUS_TRANSITIONS,
  MaintenanceRecord,
  Route,
  api,
  formatDate,
  formatTime,
} from "../../lib/api";
import styles from "./admin.module.css";
import { TableControls, useTable } from "./table-controls";

function badge(status: string) {
  const cls =
    status === "SCHEDULED" || status === "COMPLETED" || status === "AVAILABLE" || status === "IN_SERVICE"
      ? "badge-green"
      : status === "CANCELLED" || status === "GROUNDED" || status === "RETIRED" || status === "OVERDUE"
        ? "badge-red"
        : "badge-amber";
  return <span className={`badge ${cls}`}>{status}</span>;
}

export default function OpsSections({
  flights,
  airports,
  onChanged,
  part,
}: {
  flights: AdminFlight[];
  airports: Airport[];
  onChanged: () => void;
  part: "flights" | "fleet" | "network";
}) {
  const [opsAirports, setOpsAirports] = useState<Airport[] | null>(null);
  const [routes, setRoutes] = useState<Route[] | null>(null);
  const [fleet, setFleet] = useState<Aircraft[] | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);

  // Flight create form
  const [flightForm, setFlightForm] = useState({
    flightNumber: "", airline: "Skyline Air", origin: "LOS", destination: "ABV",
    departureAt: "", arrivalAt: "", price: "", totalSeats: "120", aircraftId: "",
  });
  // Airports / routes forms
  const [airportForm, setAirportForm] = useState({ code: "", city: "", name: "", country: "" });
  const [routeForm, setRouteForm] = useState({
    origin: "LOS", destination: "ABV", distanceKm: "", estimatedDurationMinutes: "",
    departureTerminal: "", arrivalTerminal: "",
  });
  // Fleet forms
  const [aircraftForm, setAircraftForm] = useState({
    registration: "", model: "", manufacturer: "", category: "NARROW_BODY", totalSeats: "160", cabinConfig: "",
  });
  const [maintAircraftId, setMaintAircraftId] = useState<string>("");
  const [maintRecords, setMaintRecords] = useState<MaintenanceRecord[]>([]);
  const [maintForm, setMaintForm] = useState({ title: "", kind: "SCHEDULED", dueAt: "" });
  // Crew
  const [crewFlightId, setCrewFlightId] = useState<string | null>(null);
  const [crew, setCrew] = useState<CrewAssignment[]>([]);
  const [crewForm, setCrewForm] = useState({ employeeId: "", roleOnFlight: "CAPTAIN" });

  const loadOps = useCallback(async () => {
    try {
      const a = await api<{ airports: Airport[] }>("/api/admin/airports");
      setOpsAirports(a.airports);
    } catch { setOpsAirports(null); }
    try {
      const r = await api<{ routes: Route[] }>("/api/admin/routes");
      setRoutes(r.routes);
    } catch { setRoutes(null); }
    try {
      const f = await api<{ aircraft: Aircraft[] }>("/api/admin/aircraft");
      setFleet(f.aircraft);
    } catch { setFleet(null); }
    try {
      const e = await api<{ employees: Employee[] }>("/api/admin/employees?limit=100");
      setEmployees(e.employees);
    } catch { setEmployees([]); }
    setChecked(true);
  }, []);

  useEffect(() => { void loadOps(); }, [loadOps]);

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : "The operation failed.");
    } finally {
      setBusy(false);
    }
  }

  async function createFlight(e: React.FormEvent) {
    e.preventDefault();
    await act(async () => {
      const body: Record<string, unknown> = {
        flightNumber: flightForm.flightNumber.trim().toUpperCase(),
        airline: flightForm.airline,
        origin: flightForm.origin,
        destination: flightForm.destination,
        departureAt: new Date(flightForm.departureAt).toISOString(),
        arrivalAt: new Date(flightForm.arrivalAt).toISOString(),
        price: Number(flightForm.price),
        totalSeats: Number(flightForm.totalSeats),
      };
      if (flightForm.aircraftId) body.aircraftId = flightForm.aircraftId;
      const f = await api<AdminFlight>("/api/admin/flights", { method: "POST", body: JSON.stringify(body) });
      setFlightForm((prev) => ({ ...prev, flightNumber: "" }));
      onChanged();
      return `Created flight ${f.flightNumber} (${f.origin} → ${f.destination}).`;
    });
  }

  async function changeStatus(flight: AdminFlight, status: string) {
    if (!status || status === flight.status) return;
    await act(async () => {
      await api(`/api/admin/flights/${flight.id}/status`, { method: "POST", body: JSON.stringify({ status }) });
      onChanged();
      return `${flight.flightNumber} is now ${status}.`;
    });
  }

  async function openCrew(flight: AdminFlight) {
    if (crewFlightId === flight.id) { setCrewFlightId(null); return; }
    setCrewFlightId(flight.id);
    setCrew([]);
    try {
      const res = await api<{ crew: CrewAssignment[] }>(`/api/admin/flights/${flight.id}/crew`);
      setCrew(res.crew);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load crew.");
    }
  }

  async function assignCrew(e: React.FormEvent, flight: AdminFlight) {
    e.preventDefault();
    await act(async () => {
      await api(`/api/admin/flights/${flight.id}/crew`, {
        method: "POST",
        body: JSON.stringify(crewForm),
      });
      const res = await api<{ crew: CrewAssignment[] }>(`/api/admin/flights/${flight.id}/crew`);
      setCrew(res.crew);
      return "Crew member assigned.";
    });
  }

  async function removeCrew(flight: AdminFlight, assignmentId: string) {
    await act(async () => {
      await api(`/api/admin/flights/${flight.id}/crew/${assignmentId}`, { method: "DELETE" });
      const res = await api<{ crew: CrewAssignment[] }>(`/api/admin/flights/${flight.id}/crew`);
      setCrew(res.crew);
      return "Crew assignment removed.";
    });
  }

  async function createAirport(e: React.FormEvent) {
    e.preventDefault();
    await act(async () => {
      const res = await api<{ airport: Airport }>("/api/admin/airports", {
        method: "POST", body: JSON.stringify(airportForm),
      });
      setAirportForm({ code: "", city: "", name: "", country: "" });
      await loadOps();
      onChanged();
      return `Airport ${res.airport.code} added to the directory.`;
    });
  }

  async function deleteAirport(a: Airport) {
    if (!a.id) return;
    await act(async () => {
      await api(`/api/admin/airports/${a.id}`, { method: "DELETE" });
      await loadOps();
      onChanged();
      return `Airport ${a.code} deleted.`;
    });
  }

  async function createRoute(e: React.FormEvent) {
    e.preventDefault();
    await act(async () => {
      const body: Record<string, unknown> = {
        origin: routeForm.origin,
        destination: routeForm.destination,
        estimatedDurationMinutes: Number(routeForm.estimatedDurationMinutes),
      };
      if (routeForm.distanceKm) body.distanceKm = Number(routeForm.distanceKm);
      if (routeForm.departureTerminal) body.departureTerminal = routeForm.departureTerminal;
      if (routeForm.arrivalTerminal) body.arrivalTerminal = routeForm.arrivalTerminal;
      const res = await api<{ route: Route }>("/api/admin/routes", { method: "POST", body: JSON.stringify(body) });
      await loadOps();
      return `Route ${res.route.origin} → ${res.route.destination} (${res.route.type.toLowerCase()}) added.`;
    });
  }

  async function deleteRoute(r: Route) {
    await act(async () => {
      await api(`/api/admin/routes/${r.id}`, { method: "DELETE" });
      await loadOps();
      onChanged();
      return `Route ${r.origin} → ${r.destination} removed from the catalogue.`;
    });
  }

  async function createAircraft(e: React.FormEvent) {
    e.preventDefault();
    await act(async () => {
      const body: Record<string, unknown> = {
        registration: aircraftForm.registration,
        model: aircraftForm.model,
        manufacturer: aircraftForm.manufacturer,
        category: aircraftForm.category,
        totalSeats: Number(aircraftForm.totalSeats),
      };
      if (aircraftForm.cabinConfig) body.cabinConfig = aircraftForm.cabinConfig;
      const res = await api<{ aircraft: Aircraft }>("/api/admin/aircraft", { method: "POST", body: JSON.stringify(body) });
      setAircraftForm({ registration: "", model: "", manufacturer: "", category: "NARROW_BODY", totalSeats: "160", cabinConfig: "" });
      await loadOps();
      return `Aircraft ${res.aircraft.registration} registered.`;
    });
  }

  async function changeAircraftStatus(a: Aircraft, status: string) {
    await act(async () => {
      await api(`/api/admin/aircraft/${a.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await loadOps();
      return `${a.registration} is now ${status}.`;
    });
  }

  async function loadMaintenance(aircraftId: string) {
    setMaintAircraftId(aircraftId);
    setMaintRecords([]);
    if (!aircraftId) return;
    try {
      const res = await api<{ maintenance: MaintenanceRecord[] }>(`/api/admin/aircraft/${aircraftId}/maintenance`);
      setMaintRecords(res.maintenance);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load maintenance records.");
    }
  }

  async function addMaintenance(e: React.FormEvent) {
    e.preventDefault();
    if (!maintAircraftId) return;
    await act(async () => {
      await api(`/api/admin/aircraft/${maintAircraftId}/maintenance`, {
        method: "POST",
        body: JSON.stringify({ ...maintForm, dueAt: new Date(maintForm.dueAt).toISOString() }),
      });
      setMaintForm({ title: "", kind: "SCHEDULED", dueAt: "" });
      await loadMaintenance(maintAircraftId);
      await loadOps();
      return "Maintenance record added.";
    });
  }

  async function completeMaintenance(m: MaintenanceRecord) {
    await act(async () => {
      await api(`/api/admin/maintenance/${m.id}`, { method: "PATCH", body: JSON.stringify({ completed: true }) });
      await loadMaintenance(m.aircraftId);
      await loadOps();
      return "Maintenance record marked completed.";
    });
  }

  const airportOptions = (opsAirports ?? airports);
  const flightOpsTable = useTable(flights, (f) => `${f.flightNumber} ${f.origin} ${f.destination} ${f.status} ${f.aircraftRegistration ?? ""}`, (f) => f.status, 15);
  const airportsTable = useTable(opsAirports ?? [], (a) => `${a.code} ${a.city} ${a.name} ${a.country}`);
  const routesTable = useTable(routes ?? [], (r) => `${r.origin} ${r.destination} ${r.type}`, (r) => r.type);
  const fleetTable = useTable(fleet ?? [], (a) => `${a.registration} ${a.manufacturer} ${a.model} ${a.category} ${a.status}`, (a) => a.status);
  const crewCandidates = employees.filter((e) => e.category === "PILOT" || e.category === "CABIN_CREW");

  return (
    <>
      {notice && <div className={`notice notice-sky ${styles.mb1}`}>{notice}</div>}
      {error && <div className={`error-box ${styles.mb1}`}>{error}</div>}

      {/* --- Flight management (Module B) --- */}
      {part === "flights" && (
      <section className="table-wrap">
        <h3>Flight management</h3>
        <p className={styles.introPad}>
          Statuses are schedule records entered by staff — not live aircraft tracking.
          Use the status control on a flight to move it through its lifecycle; invalid moves are rejected by the API.
        </p>
        <form className={styles.formGrid150} onSubmit={createFlight}>
          <label className="field">Flight number
            <input value={flightForm.flightNumber} onChange={(e) => setFlightForm({ ...flightForm, flightNumber: e.target.value })} placeholder="SA100" required />
          </label>
          <label className="field">Airline
            <input value={flightForm.airline} onChange={(e) => setFlightForm({ ...flightForm, airline: e.target.value })} required />
          </label>
          <label className="field">Origin
            <select value={flightForm.origin} onChange={(e) => setFlightForm({ ...flightForm, origin: e.target.value })}>
              {airportOptions.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.city}</option>)}
            </select>
          </label>
          <label className="field">Destination
            <select value={flightForm.destination} onChange={(e) => setFlightForm({ ...flightForm, destination: e.target.value })}>
              {airportOptions.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.city}</option>)}
            </select>
          </label>
          <label className="field">Departure
            <input type="datetime-local" value={flightForm.departureAt} onChange={(e) => setFlightForm({ ...flightForm, departureAt: e.target.value })} required />
          </label>
          <label className="field">Arrival
            <input type="datetime-local" value={flightForm.arrivalAt} onChange={(e) => setFlightForm({ ...flightForm, arrivalAt: e.target.value })} required />
          </label>
          <label className="field">Price (NGN)
            <input type="number" min="1" value={flightForm.price} onChange={(e) => setFlightForm({ ...flightForm, price: e.target.value })} required />
          </label>
          <label className="field">Total seats
            <input type="number" min="1" value={flightForm.totalSeats} onChange={(e) => setFlightForm({ ...flightForm, totalSeats: e.target.value })} required />
          </label>
          <label className="field">Aircraft (optional)
            <select value={flightForm.aircraftId} onChange={(e) => setFlightForm({ ...flightForm, aircraftId: e.target.value })}>
              <option value="">— unassigned —</option>
              {(fleet ?? []).map((a) => <option key={a.id} value={a.id}>{a.registration} — {a.manufacturer} {a.model} ({a.totalSeats} seats, {a.status})</option>)}
            </select>
          </label>
          <div className={styles.flexEnd}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Create flight</button>
          </div>
        </form>
        <TableControls id="flight-ops" label="flights" table={flightOpsTable} />
        <table className="data">
          <thead>
            <tr><th scope="col">Flight</th><th scope="col">Departure</th><th scope="col">Status</th><th scope="col">Change status</th><th scope="col">Crew</th></tr>
          </thead>
          <tbody>
            {flightOpsTable.paged.map((f) => (
              <Fragment key={f.id}>
                <tr>
                  <td><strong>{f.flightNumber}</strong><br /><span className={styles.mutedSm}>{f.origin} → {f.destination}{f.aircraftRegistration ? ` · ${f.aircraftRegistration}` : ""}</span></td>
                  <td>{formatDate(f.departureAt)}<br /><span className={styles.mutedSm}>{formatTime(f.departureAt)}</span></td>
                  <td>{badge(f.status)}</td>
                  <td>
                    <select
                      aria-label={`Change status of flight ${f.flightNumber}`}
                      value=""
                      disabled={busy || (FLIGHT_STATUS_TRANSITIONS[f.status] ?? []).length === 0}
                      onChange={(e) => void changeStatus(f, e.target.value)}
                    >
                      <option value="">{(FLIGHT_STATUS_TRANSITIONS[f.status] ?? []).length === 0 ? "Terminal state" : "Move to…"}</option>
                      {(FLIGHT_STATUS_TRANSITIONS[f.status] ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </td>
                  <td>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void openCrew(f)}>
                      {crewFlightId === f.id ? "Close" : "Crew"}
                    </button>
                  </td>
                </tr>
                {crewFlightId === f.id && (
                  <tr key={`${f.id}-crew`}>
                    <td colSpan={5}>
                      {crew.length === 0 && <p className={styles.mutedMy}>No crew assigned yet.</p>}
                      {crew.map((c) => (
                        <div className={styles.rowBetweenTight} key={c.id}>
                          <span>{c.roleOnFlight} — {c.employee?.name ?? "—"} ({c.employee?.employeeId ?? ""})</span>
                          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void removeCrew(f, c.id)}>Remove</button>
                        </div>
                      ))}
                      <form onSubmit={(e) => void assignCrew(e, f)} className={styles.flexWrapMt}>
                        <select aria-label="Crew member" value={crewForm.employeeId} onChange={(e) => setCrewForm({ ...crewForm, employeeId: e.target.value })} required>
                          <option value="">Select crew member…</option>
                          {crewCandidates.map((emp) => (
                            <option key={emp.id} value={emp.id}>{emp.employeeId} — {emp.user.firstName} {emp.user.lastName} ({emp.category})</option>
                          ))}
                        </select>
                        <select aria-label="Crew role" value={crewForm.roleOnFlight} onChange={(e) => setCrewForm({ ...crewForm, roleOnFlight: e.target.value })}>
                          {CREW_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                        </select>
                        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Assign</button>
                      </form>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        <p className={styles.notePad}>
          Status and crew work runs over the {flights.length} flights loaded from the API — search or page to find one.
        </p>
      </section>
      )}

      {/* --- Airports & routes (Module H) --- */}
      {part === "network" && checked && !opsAirports && !routes && (
        <div className={styles.empty}><b>Airports and routes not available to this credential.</b> The network read permissions are required; the API enforces them on every request.</div>
      )}
      {part === "network" && opsAirports && (
        <section className="table-wrap">
          <h3>Airports ({opsAirports.length})</h3>
          <TableControls id="airports" label="airports" table={airportsTable} />
          <table className="data">
            <thead><tr><th scope="col">Code</th><th scope="col">City</th><th scope="col">Airport</th><th scope="col">Country</th><th scope="col"></th></tr></thead>
            <tbody>
              {airportsTable.paged.map((a) => (
                <tr key={a.code}>
                  <td><strong>{a.code}</strong></td><td>{a.city}</td><td>{a.name}</td><td>{a.country}</td>
                  <td><button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void deleteAirport(a)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <form className={styles.formGrid140} onSubmit={createAirport}>
            <label className="field">IATA code<input value={airportForm.code} onChange={(e) => setAirportForm({ ...airportForm, code: e.target.value })} placeholder="ABC" required /></label>
            <label className="field">City<input value={airportForm.city} onChange={(e) => setAirportForm({ ...airportForm, city: e.target.value })} required /></label>
            <label className="field">Airport name<input value={airportForm.name} onChange={(e) => setAirportForm({ ...airportForm, name: e.target.value })} required /></label>
            <label className="field">Country<input value={airportForm.country} onChange={(e) => setAirportForm({ ...airportForm, country: e.target.value })} required /></label>
            <div className={styles.flexEnd}><button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Add airport</button></div>
          </form>
        </section>
      )}

      {part === "network" && routes && (
        <section className="table-wrap">
          <h3>Routes ({routes.length})</h3>
          <TableControls id="routes" label="routes" table={routesTable} statusLabel="Type" />
          <table className="data">
            <thead><tr><th scope="col">Route</th><th scope="col">Type</th><th scope="col">Distance</th><th scope="col">Est. duration</th><th scope="col">Terminals</th><th scope="col"></th></tr></thead>
            <tbody>
              {routesTable.paged.map((r) => (
                <tr key={r.id}>
                  <td><strong>{r.origin} → {r.destination}</strong></td>
                  <td>{badge(r.type)}</td>
                  <td>{r.distanceKm ? `${r.distanceKm} km` : "—"}</td>
                  <td>{r.estimatedDurationMinutes} min</td>
                  <td>{r.departureTerminal ?? "—"} → {r.arrivalTerminal ?? "—"}</td>
                  <td><button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void deleteRoute(r)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <form className={styles.formGrid140} onSubmit={createRoute}>
            <label className="field">Origin
              <select value={routeForm.origin} onChange={(e) => setRouteForm({ ...routeForm, origin: e.target.value })}>
                {airportOptions.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.city}</option>)}
              </select>
            </label>
            <label className="field">Destination
              <select value={routeForm.destination} onChange={(e) => setRouteForm({ ...routeForm, destination: e.target.value })}>
                {airportOptions.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.city}</option>)}
              </select>
            </label>
            <label className="field">Distance (km)<input type="number" min="1" value={routeForm.distanceKm} onChange={(e) => setRouteForm({ ...routeForm, distanceKm: e.target.value })} /></label>
            <label className="field">Duration (min)<input type="number" min="1" value={routeForm.estimatedDurationMinutes} onChange={(e) => setRouteForm({ ...routeForm, estimatedDurationMinutes: e.target.value })} required /></label>
            <label className="field">Departure terminal<input value={routeForm.departureTerminal} onChange={(e) => setRouteForm({ ...routeForm, departureTerminal: e.target.value })} /></label>
            <label className="field">Arrival terminal<input value={routeForm.arrivalTerminal} onChange={(e) => setRouteForm({ ...routeForm, arrivalTerminal: e.target.value })} /></label>
            <div className={styles.flexEnd}><button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Add route</button></div>
          </form>
        </section>
      )}

      {/* --- Fleet & maintenance (Module G) --- */}
      {part === "fleet" && checked && !fleet && (
        <div className={styles.empty}><b>Fleet registry not available to this credential.</b> The fleet read permission is required; the API enforces it on every request.</div>
      )}
      {part === "fleet" && fleet && (
        <section className="table-wrap">
          <h3>Fleet ({fleet.length})</h3>
          <p className={styles.introPad}>
            Operational registry only — these records do not replace certified maintenance systems.
          </p>
          <TableControls id="fleet" label="aircraft" table={fleetTable} />
          <table className="data">
            <thead><tr><th scope="col">Registration</th><th scope="col">Aircraft</th><th scope="col">Category</th><th scope="col">Seats</th><th scope="col">Next maintenance</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {fleetTable.paged.map((a) => (
                <tr key={a.id}>
                  <td><strong>{a.registration}</strong></td>
                  <td>{a.manufacturer} {a.model}{a.cabinConfig ? <><br /><span className={styles.mutedSm}>{a.cabinConfig}</span></> : null}</td>
                  <td>{a.category}</td>
                  <td>{a.totalSeats}</td>
                  <td>
                    {a.nextMaintenance ? (
                      <>{a.nextMaintenance.title}<br /><span className={styles.mutedSm}>due {formatDate(a.nextMaintenance.dueAt)}</span> {badge(a.nextMaintenance.status)}</>
                    ) : "—"}
                  </td>
                  <td>
                    <select aria-label={`Status of aircraft ${a.registration}`} value={a.status} disabled={busy} onChange={(e) => void changeAircraftStatus(a, e.target.value)}>
                      {AIRCRAFT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <form className={styles.formGrid140} onSubmit={createAircraft}>
            <label className="field">Registration<input value={aircraftForm.registration} onChange={(e) => setAircraftForm({ ...aircraftForm, registration: e.target.value })} placeholder="5N-XXX" required /></label>
            <label className="field">Manufacturer<input value={aircraftForm.manufacturer} onChange={(e) => setAircraftForm({ ...aircraftForm, manufacturer: e.target.value })} required /></label>
            <label className="field">Model<input value={aircraftForm.model} onChange={(e) => setAircraftForm({ ...aircraftForm, model: e.target.value })} required /></label>
            <label className="field">Category
              <select value={aircraftForm.category} onChange={(e) => setAircraftForm({ ...aircraftForm, category: e.target.value })}>
                <option value="NARROW_BODY">NARROW_BODY</option>
                <option value="WIDE_BODY">WIDE_BODY</option>
                <option value="REGIONAL">REGIONAL</option>
              </select>
            </label>
            <label className="field">Total seats<input type="number" min="1" value={aircraftForm.totalSeats} onChange={(e) => setAircraftForm({ ...aircraftForm, totalSeats: e.target.value })} required /></label>
            <label className="field">Cabin config<input value={aircraftForm.cabinConfig} onChange={(e) => setAircraftForm({ ...aircraftForm, cabinConfig: e.target.value })} placeholder="C16 Y144" /></label>
            <div className={styles.flexEnd}><button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Register aircraft</button></div>
          </form>

          <div className={styles.padXb}>
            <div className={styles.boldMb}>Maintenance records</div>
            <label className={`field ${styles.maxw360}`}>Aircraft
              <select value={maintAircraftId} onChange={(e) => void loadMaintenance(e.target.value)}>
                <option value="">Select an aircraft…</option>
                {fleet.map((a) => <option key={a.id} value={a.id}>{a.registration} — {a.manufacturer} {a.model}</option>)}
              </select>
            </label>
            {maintAircraftId && (
              <>
                {maintRecords.length === 0 && <p className={styles.muted}>No maintenance records for this aircraft yet.</p>}
                {maintRecords.map((m) => (
                  <div className={styles.rowBetweenCentre} key={m.id}>
                    <span>{m.title} ({m.kind}) — due {formatDate(m.dueAt)} {badge(m.status)}</span>
                    {!m.completedAt && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void completeMaintenance(m)}>Mark completed</button>}
                  </div>
                ))}
                <form className={styles.formGridPlain} onSubmit={addMaintenance}>
                  <label className="field">Title<input value={maintForm.title} onChange={(e) => setMaintForm({ ...maintForm, title: e.target.value })} required /></label>
                  <label className="field">Kind
                    <select value={maintForm.kind} onChange={(e) => setMaintForm({ ...maintForm, kind: e.target.value })}>
                      <option value="SCHEDULED">SCHEDULED</option>
                      <option value="INSPECTION">INSPECTION</option>
                      <option value="REPAIR">REPAIR</option>
                    </select>
                  </label>
                  <label className="field">Due date<input type="date" value={maintForm.dueAt} onChange={(e) => setMaintForm({ ...maintForm, dueAt: e.target.value })} required /></label>
                  <div className={styles.flexEnd}><button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Add record</button></div>
                </form>
              </>
            )}
          </div>
        </section>
      )}
    </>
  );
}
