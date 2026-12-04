// Shared API client, types and formatting helpers for the Skyline Air
// frontend. The backend base URL is configured with NEXT_PUBLIC_API_URL
// (Render in production, localhost:4000 in development).

export const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export type Airport = { id?: string; code: string; city: string; name: string; country: string };

// Phase 3 (airline operations) — routes, fleet and crew (Modules B/G/H).
export type Route = {
  id: string;
  origin: string;
  destination: string;
  distanceKm: number | null;
  estimatedDurationMinutes: number;
  departureTerminal: string | null;
  arrivalTerminal: string | null;
  isInternational: boolean;
  type: string;
};

export type MaintenanceRecord = {
  id: string;
  aircraftId: string;
  title: string;
  kind: string;
  dueAt: string;
  completedAt: string | null;
  notes: string | null;
  status: string; // derived server-side: SCHEDULED | OVERDUE | COMPLETED
};

export type Aircraft = {
  id: string;
  registration: string;
  model: string;
  manufacturer: string;
  category: string;
  totalSeats: number;
  cabinConfig: string | null;
  status: string;
  nextMaintenance: MaintenanceRecord | null;
  maintenanceOverdue: boolean;
};

export type CrewAssignment = {
  id: string;
  flightId: string;
  roleOnFlight: string;
  employee: {
    id: string;
    employeeId: string;
    category: string;
    status: string;
    name: string | null;
    role: string | null;
  } | null;
  createdAt: string;
};

// The spec's eight flight statuses and their valid transitions — mirrors
// backend/src/operations.ts so the UI only offers legal moves; the API
// re-validates every transition server-side.
export const FLIGHT_STATUSES = [
  "SCHEDULED", "BOARDING", "DEPARTED", "IN_TRANSIT",
  "LANDED", "COMPLETED", "DELAYED", "CANCELLED",
] as const;

export const FLIGHT_STATUS_TRANSITIONS: Record<string, string[]> = {
  SCHEDULED: ["BOARDING", "DEPARTED", "DELAYED", "CANCELLED"],
  DELAYED: ["SCHEDULED", "BOARDING", "DEPARTED", "CANCELLED"],
  BOARDING: ["DEPARTED", "DELAYED", "CANCELLED"],
  DEPARTED: ["IN_TRANSIT"],
  IN_TRANSIT: ["LANDED"],
  LANDED: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

export const AIRCRAFT_STATUSES = [
  "AVAILABLE", "ASSIGNED", "IN_SERVICE", "UNDER_MAINTENANCE", "GROUNDED", "RETIRED",
] as const;

export const CREW_ROLES = ["CAPTAIN", "FIRST_OFFICER", "LEAD_CABIN_CREW", "CABIN_CREW"] as const;

export type Flight = {
  id: string;
  flightNumber: string;
  airline: string;
  origin: string;
  destination: string;
  departureAt: string;
  arrivalAt: string;
  durationMinutes: number;
  price: string;
  currency: string;
  aircraft: string | null;
  aircraftId?: string | null;
  aircraftRegistration?: string | null;
  routeId?: string | null;
  totalSeats: number;
  availableSeats: number;
  status: string;
};

export type Booking = {
  reference: string;
  status: string;
  seats: number;
  totalAmount: string;
  currency: string;
  passenger: { firstName: string; lastName: string; email: string };
  flight: Flight;
  payment: {
    status: string;
    provider: string;
    amount: string;
    currency: string;
    collected: boolean;
  } | null;
  // Phase 3: present once the booking has been checked in online.
  checkIn: {
    seat: string;
    gate: string;
    checkedInAt: string;
    boardingAt: string;
  } | null;
  createdAt: string;
};

export type AuthUser = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
};

// --- Phase 3 client session state -----------------------------------------
// Passenger JWT lives in localStorage (survives restarts); the admin key
// lives in sessionStorage only (gone when the tab closes) and is never
// baked into the build — staff type it into the /admin gate.
const TOKEN_KEY = "skyline-token";
const ADMIN_KEY = "skyline-admin-key";

export function getToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
export function setToken(token: string | null) {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}
export function getAdminKey(): string | null {
  try {
    return window.sessionStorage.getItem(ADMIN_KEY);
  } catch {
    return null;
  }
}
export function setAdminKey(key: string | null) {
  try {
    if (key) window.sessionStorage.setItem(ADMIN_KEY, key);
    else window.sessionStorage.removeItem(ADMIN_KEY);
  } catch {
    /* storage unavailable */
  }
}

export type AdminStats = {
  totals: {
    flights: number;
    upcomingFlights: number;
    bookings: number;
    passengers: number;
    seatsSold: number;
    bookedRevenue: string;
    currency: string;
    aircraft?: number;
    aircraftAvailable?: number;
    aircraftUnderMaintenance?: number;
  };
  occupancy: { capacity: number; available: number; soldPercent: number };
  bookingsByStatus: Record<string, number>;
  topRoutes: { route: string; bookings: number; seats: number }[];
};

export type AdminFlight = Flight & {
  bookingsCount: number;
  seatsSold: number;
  occupancyPercent: number;
};

// Phase 2: one staff account from GET /api/admin/employees — a User with
// a staff role plus its 1:1 Employee profile (backend/src/employees.ts).
export type Employee = {
  id: string;
  employeeId: string; // EMP-XXXXXX
  department: string;
  position: string;
  category: string;
  status: string;
  user: AuthUser & { phone: string | null };
  createdAt: string;
  updatedAt: string;
};

// Phase 2: one row from GET /api/admin/passengers.
export type AdminPassenger = AuthUser & {
  phone: string | null;
  bookingsCount: number;
  hasAccount: boolean;
  createdAt: string;
};

// The 15 spec roles (backend/src/rbac.ts) minus PASSENGER — the roles an
// admin may assign to a staff account. Mirrors the backend list for the
// form's <select>; the API re-validates every value server-side.
export const STAFF_ROLES = [
  "SUPER_ADMINISTRATOR",
  "ADMINISTRATOR",
  "OPERATIONS_MANAGER",
  "FLIGHT_OPERATIONS_OFFICER",
  "AIRPORT_MANAGER",
  "CHECK_IN_OFFICER",
  "BOARDING_OFFICER",
  "FLEET_MANAGER",
  "MAINTENANCE_PERSONNEL",
  "HR_MANAGER",
  "FINANCE_MANAGER",
  "CUSTOMER_SERVICE_REPRESENTATIVE",
  "PILOT",
  "CABIN_CREW",
] as const;

// The nine staff categories named in spec Module I
// (backend/src/employees.ts EMPLOYEE_CATEGORIES).
export const EMPLOYEE_CATEGORIES = [
  "PILOT",
  "CABIN_CREW",
  "GROUND_OPERATIONS",
  "CUSTOMER_SERVICE",
  "FLIGHT_OPERATIONS",
  "FINANCE",
  "HUMAN_RESOURCES",
  "ADMINISTRATION",
  "MAINTENANCE",
] as const;

export const EMPLOYEE_STATUSES = ["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"] as const;

// Phase 2: one audit-log row from GET /api/admin/audit-logs.
export type AuditLog = {
  id: string;
  actor: string; // user id, or "admin-key" for the shared-key path
  actorRole: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
};

// Fallback airport directory (mirrors GET /api/airports) so the search
// form still renders if the API is unreachable.
export const FALLBACK_AIRPORTS: Airport[] = [
  { code: "LOS", city: "Lagos", name: "Murtala Muhammed Intl", country: "Nigeria" },
  { code: "ABV", city: "Abuja", name: "Nnamdi Azikiwe Intl", country: "Nigeria" },
  { code: "PHC", city: "Port Harcourt", name: "Port Harcourt Intl", country: "Nigeria" },
  { code: "KAN", city: "Kano", name: "Mallam Aminu Kano Intl", country: "Nigeria" },
  { code: "ENU", city: "Enugu", name: "Akanu Ibiam Intl", country: "Nigeria" },
  { code: "ACC", city: "Accra", name: "Kotoka Intl", country: "Ghana" },
  { code: "LHR", city: "London", name: "Heathrow", country: "United Kingdom" },
  { code: "DXB", city: "Dubai", name: "Dubai Intl", country: "UAE" },
  { code: "JFK", city: "New York", name: "John F. Kennedy Intl", country: "United States" },
  { code: "ATL", city: "Atlanta", name: "Hartsfield–Jackson Intl", country: "United States" },
  { code: "JNB", city: "Johannesburg", name: "O.R. Tambo Intl", country: "South Africa" },
];

export function airportCity(airports: Airport[], code: string): string {
  return airports.find((a) => a.code === code)?.city ?? code;
}

export async function fetchAirports(): Promise<Airport[]> {
  try {
    const res = await fetch(`${API}/api/airports`);
    if (!res.ok) throw new Error("airports unavailable");
    const data = await res.json();
    return Array.isArray(data.airports) && data.airports.length > 0 ? data.airports : FALLBACK_AIRPORTS;
  } catch {
    return FALLBACK_AIRPORTS;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const authHeaders: Record<string, string> = {};
  const token = getToken();
  if (token) authHeaders["Authorization"] = `Bearer ${token}`;
  const adminKey = getAdminKey();
  if (adminKey) authHeaders["x-admin-key"] = adminKey;
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...authHeaders, ...(init?.headers ?? {}) },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export function formatMoney(amount: string | number, currency: string): string {
  const n = typeof amount === "string" ? Number(amount) : amount;
  try {
    return new Intl.NumberFormat("en-NG", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(n);
  } catch {
    return `${currency} ${n.toLocaleString()}`;
  }
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m.toString().padStart(2, "0")}m` : `${m}m`;
}

export function datePlus(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
