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

// Phase 4 (reservation engine) — fare classes, travellers, seat maps.
// The fare policy values mirror backend/src/reservations.ts and are
// used here only to *display* estimated totals while the passenger
// fills the form; the server computes the authoritative fares and the
// confirmation shows the server's numbers.
export type FareClass = "ECONOMY" | "PREMIUM_ECONOMY" | "BUSINESS" | "FIRST";

export const FARE_CLASSES: { value: FareClass; label: string }[] = [
  { value: "ECONOMY", label: "Economy" },
  { value: "PREMIUM_ECONOMY", label: "Premium Economy" },
  { value: "BUSINESS", label: "Business" },
  { value: "FIRST", label: "First" },
];

export function fareClassLabel(fareClass: string): string {
  return FARE_CLASSES.find((c) => c.value === fareClass)?.label ?? fareClass;
}

export type FareClassInfo = {
  fareClass: FareClass;
  price: string; // class fare for one ADULT
  capacity: number;
  available: number;
};

export type PassengerType = "ADULT" | "CHILD" | "INFANT";

export const PASSENGER_TYPES: { value: PassengerType; label: string }[] = [
  { value: "ADULT", label: "Adult (12+)" },
  { value: "CHILD", label: "Child (2–11)" },
  { value: "INFANT", label: "Infant (under 2, on lap)" },
];

// Display-only mirrors of the server fare policy.
export const PASSENGER_TYPE_MULTIPLIERS: Record<PassengerType, number> = {
  ADULT: 1,
  CHILD: 0.75,
  INFANT: 0.1,
};

export type BookingPassenger = {
  id: string;
  firstName: string;
  lastName: string;
  type: PassengerType;
  fareClass: FareClass;
  fareAmount: string;
  seat: string | null;
};

export type SeatMapEntry = { seat: string; fareClass: FareClass; status: "AVAILABLE" | "TAKEN" };

export type SeatMap = {
  flightId: string;
  flightNumber: string;
  totalSeats: number;
  seatsPerRow: number;
  fareClasses: FareClassInfo[];
  seats: SeatMapEntry[];
};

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
  // Phase 4: per-class fares + remaining class inventory (null where
  // the server did not compute it).
  fareClasses?: FareClassInfo[] | null;
};

// Phase 5 (ticketing & boarding) — e-tickets and boarding passes.
// Ticket validity follows the spec rule server-side (confirmed AND
// payment PAID); while payments are the stub, validForTravel is false
// and validityNote says why — the UI shows both verbatim.
export type Ticket = {
  ticketNumber: string;
  status: string; // ISSUED | VOID
  issuedAt: string;
  voidedAt: string | null;
  bookingReference: string;
  bookingStatus: string;
  passenger: { id: string; firstName: string; lastName: string; type: PassengerType } | null;
  fareClass: string;
  seat: string | null;
  fare: { amount: string; currency: string };
  flight: {
    flightNumber: string;
    airline: string;
    origin: string;
    destination: string;
    departureAt: string;
    arrivalAt: string;
  };
  payment: { status: string | null; provider: string | null; collected: boolean };
  validForTravel: boolean;
  validityNote: string;
  // E-ticket spec (2026-12-10)
  version?: number;
  fareClassLabel?: string;
  boardingGroup?: string;
  baggage?: { summary: string };
  airline?: { name: string; slogan: string };
};

export type BoardingPass = {
  id: string;
  ticketNumber: string | null;
  bookingReference: string;
  passenger: { id: string; firstName: string; lastName: string; type: PassengerType } | null;
  fareClass: string;
  seat: string | null;
  gate: string;
  boardingGroup?: string;
  boardingAt: string;
  checkedInAt: string;
  boardedAt: string | null;
  status: string; // CHECKED_IN | BOARDED
  flight: {
    flightNumber: string;
    airline: string;
    origin: string;
    destination: string;
    departureAt: string;
    arrivalAt: string;
  };
  qrPayload: string;
  // Present only on the single-pass endpoint response.
  qrImage?: string;
};

export type CheckInWindow = {
  opensAt: string;
  closesAt: string;
  open: boolean;
  state: "NOT_OPEN" | "OPEN" | "CLOSED";
};

export type Booking = {
  reference: string;
  status: string;
  seats: number;
  fareClass: FareClass;
  passengers: BookingPassenger[];
  totalAmount: string;
  currency: string;
  // Phase 5: production check-in window, e-tickets, boarding passes.
  checkInWindow?: CheckInWindow;
  tickets?: Ticket[];
  boardingPasses?: BoardingPass[];
  passenger: { firstName: string; lastName: string; email: string };
  flight: Flight;
  payment: {
    status: string;
    provider: string;
    providerReference?: string | null;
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
  // Phase 4: present only on the response of POST /bookings/:ref/modify.
  modification?: {
    previousFlightId: string;
    previousTotal: string;
    fareDifference: string;
    seatsReleased: boolean;
    paymentNote: string;
  };
};

export type AuthUser = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
  // Phase 5: profile phone (returned by /api/auth/me).
  phone?: string | null;
};

// Social sign-in (Google / Facebook / Microsoft). The backend lists
// only the providers whose credentials are actually configured, so the
// account page renders a button exactly when the option really works
// — an unconfigured provider never appears. See
// docs/social-login-setup.md.
export type OAuthProvider = { id: "google" | "facebook" | "microsoft"; label: string };

export async function fetchOAuthProviders(): Promise<OAuthProvider[]> {
  try {
    const res = await fetch(`${API}/api/auth/providers`);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.providers) ? data.providers : [];
  } catch {
    return [];
  }
}

export function oauthStartUrl(providerId: string): string {
  return `${API}/api/auth/oauth/${encodeURIComponent(providerId)}/start`;
}

// Direct download URL for a ticket's PDF e-ticket. Reads are secured
// (PNR + surname / owner / signed token), so the surname rides along.
export function ticketPdfUrl(ticketNumber: string, lastName?: string): string {
  const q = lastName ? `?lastName=${encodeURIComponent(lastName)}` : "";
  return `${API}/api/tickets/${encodeURIComponent(ticketNumber)}/pdf${q}`;
}

export function bookingTicketsPdfUrl(reference: string, lastName?: string): string {
  const q = lastName ? `?lastName=${encodeURIComponent(lastName)}` : "";
  return `${API}/api/bookings/${encodeURIComponent(reference)}/tickets/pdf${q}`;
}

export type TicketDelivery = {
  id: string;
  channel: string;
  event: string;
  status: string;
  provider: string | null;
  createdAt: string;
};

export async function resendTickets(reference: string, lastName: string): Promise<TicketDelivery[]> {
  const data = await api<{ deliveries: TicketDelivery[] }>(
    `/api/bookings/${encodeURIComponent(reference)}/tickets/resend`,
    { method: "POST", body: JSON.stringify({ lastName }) },
  );
  return data.deliveries;
}

// Phase 5: fetch one traveller's boarding pass including the QR image
// (a data URL rendering of the signed payload the QR encodes).
export async function fetchBoardingPass(
  reference: string,
  passengerId: string,
  lastName?: string,
): Promise<BoardingPass> {
  const q = lastName ? `?lastName=${encodeURIComponent(lastName)}` : "";
  const data = await api<{ boardingPass: BoardingPass }>(
    `/api/bookings/${encodeURIComponent(reference)}/passengers/${encodeURIComponent(passengerId)}/boarding-pass${q}`,
  );
  return data.boardingPass;
}

// --- Phase 3 client session state -----------------------------------------
// The account JWT (passenger or staff — same token, role inside) lives
// in localStorage (survives restarts); staff sign in at the /admin gate
// with email + password and the token is stored here via setToken. The
// admin integration key lives in sessionStorage only (gone when the tab
// closes) and is never baked into the build — it remains a secondary
// option at the /admin gate for integrations/break-glass use.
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

// True for every staff role (anything but PASSENGER), including the
// legacy "ADMIN" alias the backend resolves to ADMINISTRATOR
// (backend/src/rbac.ts canonicalRole). Used by the /admin gate to
// verify a signed-in account is staff before unlocking; the API still
// enforces each permission server-side on every request.
export function isStaffRole(role: string | null | undefined): boolean {
  return role === "ADMIN" || (STAFF_ROLES as readonly string[]).includes(role ?? "");
}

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

// Phase 6 (Module J): finance types from the /api/admin/finance,
// /api/admin/payments and /api/admin/refunds endpoints. Amounts are
// decimal strings, formatted with formatMoney at render time.
export type LedgerPayment = {
  id: string;
  bookingReference: string;
  passenger: { name: string; email: string };
  flight: { flightNumber: string; route: string; departureAt: string };
  amount: string;
  currency: string;
  status: "PENDING" | "PAID" | "FAILED" | "REFUNDED" | "CANCELLED";
  provider: string | null;
  providerReference: string | null;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Refund = {
  id: string;
  paymentId: string;
  bookingId: string;
  bookingReference: string | null;
  amount: string;
  currency: string;
  reason: string;
  status: "REQUESTED" | "APPROVED" | "REJECTED" | "PROCESSED" | "FAILED";
  requestedBy: string;
  approvedBy: string | null;
  providerReference: string | null;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Expense = {
  id: string;
  date: string;
  category: string;
  amount: string;
  currency: string;
  note: string | null;
  createdBy: string;
  createdAt: string;
};

export type FinanceCurrencySummary = {
  collectedRevenue: string;
  refundsProcessed: string;
  expenses: string;
  net: string;
  outstanding: { count: number; amount: string };
};

export type FinanceSummary = {
  period: { from: string | null; to: string | null };
  currencies: Record<string, FinanceCurrencySummary>;
  provider: { active: string; paystackConfigured: boolean };
};

export type RevenueRow = {
  key: string;
  label: string;
  currency: string;
  payments: number;
  amount: string;
};

// Phase 8 — reports & analytics (Module M). Every figure is computed by
// the backend from live rows at request time; money is a decimal string.
export type ReportPeriod = { from: string | null; to: string | null };

export type RevenueReportData = {
  report: "revenue";
  period: ReportPeriod;
  granularity: "day" | "month";
  paymentsCount: number;
  totals: Record<string, { collected: string; refunds: string; net: string }>;
  series: { period: string; payments: number; currencies: Record<string, { collected: string; refunds: string; net: string }> }[];
};

export type BookingsReportData = {
  report: "bookings";
  period: ReportPeriod;
  totals: {
    bookings: number;
    seatsSold: number;
    travellers: number;
    bookedValue: Record<string, string>;
    cancellationRate: number | null;
  };
  byStatus: Record<string, number>;
  byFareClass: Record<string, number>;
  byTravellerType: Record<string, number>;
  series: { date: string; bookings: number; seats: number }[];
};

export type FlightsReportData = {
  report: "flights";
  period: ReportPeriod;
  totals: { flights: number; capacity: number; seatsSold: number; occupancyRate: number | null };
  byStatus: Record<string, number>;
  byAirline: { airline: string; flights: number }[];
  series: { date: string; flights: number; seatsSold: number; capacity: number }[];
};

export type RouteReportRow = {
  route: string;
  flights: number;
  bookings: number;
  seatsSold: number;
  capacity: number;
  occupancyRate: number | null;
  distanceKm: number | null;
  estimatedDurationMinutes: number | null;
  isInternational: boolean | null;
  collected: Record<string, string>;
};

export type RoutesReportData = { report: "routes"; period: ReportPeriod; rows: RouteReportRow[] };

export type AircraftUtilizationRow = {
  registration: string;
  model: string;
  status: string;
  flights: number;
  flightMinutes: number;
  seatsSold: number;
  capacity: number;
  occupancyRate: number | null;
  maintenanceOpen: number;
  maintenanceOverdue: number;
};

export type AircraftReportData = {
  report: "aircraft-utilization";
  period: ReportPeriod;
  fleet: { totalAircraft: number; byStatus: Record<string, number>; assignedFlights: number; unassignedFlights: number };
  rows: AircraftUtilizationRow[];
};

export type RefundsReportData = {
  report: "refunds";
  period: ReportPeriod;
  totals: {
    refunds: number;
    createdInPeriod: number;
    processedInPeriod: Record<string, string>;
    refundRate: Record<string, number | null>;
  };
  byStatus: Record<string, number>;
  amountsByStatus: Record<string, Record<string, string>>;
};

export type TransactionsReportData = {
  report: "transactions";
  period: ReportPeriod;
  count: number;
  totals: Record<string, { inflow: string; outflow: string; net: string }>;
  rows: {
    type: string; id: string; date: string; currency: string; status: string;
    direction: string; amount: string; signedAmount: string; description: string;
  }[];
};

export const REPORT_NAMES = [
  "revenue", "bookings", "passengers", "flights", "routes",
  "aircraft-utilization", "employees", "refunds", "transactions",
] as const;
export type ReportName = (typeof REPORT_NAMES)[number];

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

// Phase 7 — notifications (Module L), support + CRM (Module K).
export type NotificationRecord = {
  id: string;
  userId: string | null;
  recipientEmail: string;
  channel: string; // IN_APP | EMAIL | SMS | WHATSAPP
  event: string;
  subject: string;
  body: string;
  status: string; // QUEUED | SENT | FAILED | NOT_CONFIGURED
  provider: string | null;
  providerReference: string | null;
  failureReason: string | null;
  bookingId: string | null;
  flightId: string | null;
  supportTicketId: string | null;
  readAt: string | null;
  sentAt: string | null;
  createdAt: string;
};

export const SUPPORT_TICKET_TYPES = [
  "ENQUIRY", "COMPLAINT", "FEEDBACK", "LOST_BAGGAGE", "REFUND_REQUEST", "BOOKING_ASSISTANCE", "OTHER",
] as const;

export const SUPPORT_TICKET_STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] as const;

export type SupportMessage = {
  id: string;
  authorId: string;
  authorRole: string | null;
  body: string;
  createdAt: string;
};

export type SupportTicket = {
  id: string;
  reference: string;
  type: string;
  subject: string;
  status: string;
  passenger: { id: string; firstName: string; lastName: string; email: string } | null;
  bookingReference: string | null;
  bookingId: string | null;
  messages?: SupportMessage[];
  messageCount?: number;
  createdAt: string;
  updatedAt: string;
};

export type PassengerNote = {
  id: string;
  author: string;
  body: string;
  createdAt: string;
};

export type PassengerProfile = {
  passenger: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    role: string;
    phone: string | null;
    hasAccount: boolean;
    crmTags: string[];
    createdAt: string;
  };
  stats: {
    bookingsCount: number;
    bookingsByStatus: Record<string, number>;
    totalPaid: { currency: string; amount: string }[];
    ticketsCount: number;
    openSupportTickets: number;
  };
  recentBookings: Booking[];
  supportTickets: SupportTicket[];
  notes: PassengerNote[];
};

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
    // Carry the API error code (and duplicateOf, for DUPLICATE_BOOKING)
    // on the thrown error so flows like the duplicate-booking override
    // can react to the specific failure instead of parsing messages.
    const err = new Error(data?.error?.message ?? `Request failed (${res.status})`) as Error & {
      code?: string;
      duplicateOf?: string;
    };
    err.code = data?.error?.code;
    err.duplicateOf = data?.error?.duplicateOf;
    throw err;
  }
  return data as T;
}

// Download a file endpoint (Phase 8 report exports) with the same auth
// headers as api(), saving the response body under `filename`.
export async function apiDownload(path: string, filename: string): Promise<void> {
  const authHeaders: Record<string, string> = {};
  const token = getToken();
  if (token) authHeaders["Authorization"] = `Bearer ${token}`;
  const adminKey = getAdminKey();
  if (adminKey) authHeaders["x-admin-key"] = adminKey;
  const res = await fetch(`${API}${path}`, { headers: authHeaders });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error?.message ?? `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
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
