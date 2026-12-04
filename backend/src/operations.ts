// Phase 3 (airline operations) — domain constants and helpers for
// Modules B (flights), G (fleet) and H (routes & airports).
//
// Flight status vocabulary: the spec's eight statuses (SKYLINE_MASTER
// SPEC §4 Module B). This reconciles the earlier design enum
// (SCHEDULED/DELAYED/CANCELLED/DEPARTED/ARRIVED in the draft schema):
// ARRIVED is superseded by LANDED → COMPLETED, and BOARDING /
// IN_TRANSIT are added. Existing rows only ever used SCHEDULED, so no
// data migration of values is needed; statuses are still stored as
// strings on SQLite (enums arrive with the PostgreSQL switch).
//
// Statuses are operational records entered by staff — they are NOT
// live aircraft tracking (spec Module B honesty rule), and the UI
// labels them as schedule data.

export const FLIGHT_STATUSES = [
  "SCHEDULED",
  "BOARDING",
  "DEPARTED",
  "IN_TRANSIT",
  "LANDED",
  "COMPLETED",
  "DELAYED",
  "CANCELLED",
] as const;

export type FlightStatus = (typeof FLIGHT_STATUSES)[number];

export function isFlightStatus(v: unknown): v is FlightStatus {
  return typeof v === "string" && (FLIGHT_STATUSES as readonly string[]).includes(v);
}

// Valid status transitions. A flight moves forward through its
// operational lifecycle; DELAYED is a side-state reachable before
// departure; CANCELLED is reachable from any pre-departure state.
// Terminal states (COMPLETED, CANCELLED) have no outgoing transitions.
export const FLIGHT_STATUS_TRANSITIONS: Record<FlightStatus, FlightStatus[]> = {
  SCHEDULED: ["BOARDING", "DEPARTED", "DELAYED", "CANCELLED"],
  DELAYED: ["SCHEDULED", "BOARDING", "DEPARTED", "CANCELLED"],
  BOARDING: ["DEPARTED", "DELAYED", "CANCELLED"],
  DEPARTED: ["IN_TRANSIT"],
  IN_TRANSIT: ["LANDED"],
  LANDED: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransitionFlight(from: string, to: string): boolean {
  if (!isFlightStatus(from) || !isFlightStatus(to)) return false;
  return FLIGHT_STATUS_TRANSITIONS[from].includes(to);
}

// Aircraft statuses — the spec Module G six values.
export const AIRCRAFT_STATUSES = [
  "AVAILABLE",
  "ASSIGNED",
  "IN_SERVICE",
  "UNDER_MAINTENANCE",
  "GROUNDED",
  "RETIRED",
] as const;

export type AircraftStatus = (typeof AIRCRAFT_STATUSES)[number];

export function isAircraftStatus(v: unknown): v is AircraftStatus {
  return typeof v === "string" && (AIRCRAFT_STATUSES as readonly string[]).includes(v);
}

// Aircraft in these states cannot be assigned to a flight.
export const AIRCRAFT_UNASSIGNABLE: AircraftStatus[] = ["UNDER_MAINTENANCE", "GROUNDED", "RETIRED"];

export const MAINTENANCE_KINDS = ["SCHEDULED", "INSPECTION", "REPAIR"] as const;

export function isMaintenanceKind(v: unknown): boolean {
  return typeof v === "string" && (MAINTENANCE_KINDS as readonly string[]).includes(v);
}

// IATA airport codes: exactly three uppercase letters (spec Module H
// validation). Codes are stored uppercase; input is normalised.
export const IATA_RE = /^[A-Z]{3}$/;

export function normalizeAirportCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const code = v.trim().toUpperCase();
  return IATA_RE.test(code) ? code : null;
}

// Flight numbers in this system: two letters + 1–4 digits (e.g. SA100).
export const FLIGHT_NUMBER_RE = /^[A-Z]{2}\d{1,4}$/;

// Roles a crew member can hold on a flight, and the Employee category +
// account role that qualify someone for each (spec Module I: crew
// assignments account for qualifications and authorization).
export const CREW_ROLES = ["CAPTAIN", "FIRST_OFFICER", "LEAD_CABIN_CREW", "CABIN_CREW"] as const;

export type CrewRole = (typeof CREW_ROLES)[number];

export function isCrewRole(v: unknown): v is CrewRole {
  return typeof v === "string" && (CREW_ROLES as readonly string[]).includes(v);
}

export const CREW_QUALIFICATIONS: Record<CrewRole, { category: string; userRole: string }> = {
  CAPTAIN: { category: "PILOT", userRole: "PILOT" },
  FIRST_OFFICER: { category: "PILOT", userRole: "PILOT" },
  LEAD_CABIN_CREW: { category: "CABIN_CREW", userRole: "CABIN_CREW" },
  CABIN_CREW: { category: "CABIN_CREW", userRole: "CABIN_CREW" },
};

// Duty-time guardrail (operational support only — NOT proof of
// aviation regulatory compliance, spec §13): the total block time of
// flights a crew member is assigned to inside any rolling 24-hour
// window that includes a new assignment may not exceed this internal
// policy limit. Overlapping assignments are always rejected.
export const MAX_DUTY_MINUTES_PER_24H = 14 * 60;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function airportJson(a: any) {
  return { id: a.id, code: a.code, city: a.city, name: a.name, country: a.country };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function routeJson(r: any) {
  return {
    id: r.id,
    origin: r.originCode,
    destination: r.destinationCode,
    distanceKm: r.distanceKm,
    estimatedDurationMinutes: r.estimatedDurationMinutes,
    departureTerminal: r.departureTerminal,
    arrivalTerminal: r.arrivalTerminal,
    isInternational: r.isInternational,
    type: r.isInternational ? "INTERNATIONAL" : "DOMESTIC",
  };
}

// Maintenance state is derived, never stored: COMPLETED once a
// completion time exists, OVERDUE when the due time has passed without
// completion, otherwise SCHEDULED.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function maintenanceJson(m: any) {
  const status = m.completedAt ? "COMPLETED" : m.dueAt.getTime() < Date.now() ? "OVERDUE" : "SCHEDULED";
  return {
    id: m.id,
    aircraftId: m.aircraftId,
    title: m.title,
    kind: m.kind,
    dueAt: m.dueAt.toISOString(),
    completedAt: m.completedAt ? m.completedAt.toISOString() : null,
    notes: m.notes,
    status,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function aircraftJson(a: any) {
  const records = a.maintenance ?? [];
  const open = records
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .filter((m: any) => !m.completedAt)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .sort((x: any, y: any) => x.dueAt.getTime() - y.dueAt.getTime());
  return {
    id: a.id,
    registration: a.registration,
    model: a.model,
    manufacturer: a.manufacturer,
    category: a.category,
    totalSeats: a.totalSeats,
    cabinConfig: a.cabinConfig,
    status: a.status,
    // Next open maintenance item — the "due reminder" surface for the
    // fleet view (derived from real records, never hardcoded).
    nextMaintenance: open.length > 0 ? maintenanceJson(open[0]) : null,
    maintenanceOverdue: open.some((m: { dueAt: Date }) => m.dueAt.getTime() < Date.now()),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function crewAssignmentJson(c: any) {
  return {
    id: c.id,
    flightId: c.flightId,
    roleOnFlight: c.roleOnFlight,
    employee: c.employee
      ? {
          id: c.employee.id,
          employeeId: c.employee.employeeId,
          category: c.employee.category,
          status: c.employee.status,
          name: c.employee.user ? `${c.employee.user.firstName} ${c.employee.user.lastName}` : null,
          role: c.employee.user?.role ?? null,
        }
      : null,
    createdAt: c.createdAt.toISOString(),
  };
}
