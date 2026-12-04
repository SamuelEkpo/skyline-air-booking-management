// Phase 2 — OpenAPI 3 document for the Skyline Air API (spec §9).
//
// This module is the single source of truth for the API contract: the
// document is built here in code and served by the backend at
// GET /openapi.json (human landing page at GET /api/docs). It replaces
// reliance on the hand-written docs/api-spec.md, which now points here.
// When a route is added or changed in src/app.ts, update the route table
// below in the same commit — tests/openapi.test.ts pins the full route
// inventory so a route cannot silently go undocumented.
//
// No secrets appear in this document: the admin key and JWT are described
// as security schemes only, never with values.

const errorResponse = (description: string) => ({
  description,
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/Error" },
    },
  },
});

const json = (schema: unknown, description = "OK") => ({
  description,
  content: { "application/json": { schema } },
});

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const bearer: Record<string, unknown>[] = [{ bearerAuth: [] }];
const adminAccess: Record<string, unknown>[] = [{ adminKey: [] }, { bearerAuth: [] }];

interface RouteDoc {
  method: "get" | "post" | "patch";
  path: string;
  tag: string;
  summary: string;
  security?: Record<string, unknown>[];
  parameters?: unknown[];
  requestBody?: unknown;
  responses: Record<string, unknown>;
}

const limitParam = {
  name: "limit",
  in: "query",
  required: false,
  schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
  description: "Maximum rows to return (capped at 200).",
};

const qParam = {
  name: "q",
  in: "query",
  required: false,
  schema: { type: "string" },
  description: "Case-insensitive substring search over name, email and (for employees) employee ID.",
};

const body = (schema: unknown) => ({
  required: true,
  content: { "application/json": { schema } },
});

// The full route inventory of src/app.ts (plus the two documentation
// routes themselves). tests/openapi.test.ts asserts every path here is
// served in the generated document and that the list matches the routes
// the project documents as its public contract.
export const ROUTES: RouteDoc[] = [
  {
    method: "get", path: "/health", tag: "System", summary: "Service health check",
    responses: { "200": json({ type: "object", properties: { status: { type: "string" }, service: { type: "string" } } }) },
  },
  {
    method: "get", path: "/openapi.json", tag: "System", summary: "This OpenAPI document (JSON)",
    responses: { "200": json({ type: "object" }) },
  },
  {
    method: "get", path: "/api/docs", tag: "System", summary: "API documentation landing page (HTML)",
    responses: { "200": { description: "OK", content: { "text/html": { schema: { type: "string" } } } } },
  },
  {
    method: "get", path: "/api/airports", tag: "Flights", summary: "Airport directory for the served network",
    responses: { "200": json({ type: "object", properties: { airports: { type: "array", items: ref("Airport") } } }) },
  },
  {
    method: "post", path: "/api/auth/register", tag: "Auth", summary: "Register a passenger account (claims a guest record with the same email)",
    requestBody: body({
      type: "object",
      required: ["firstName", "lastName", "email", "password"],
      properties: {
        firstName: { type: "string" }, lastName: { type: "string" },
        email: { type: "string", format: "email" },
        password: { type: "string", minLength: 8 },
        phone: { type: "string" },
      },
    }),
    responses: {
      "201": json(ref("AuthResponse"), "Created"),
      "400": errorResponse("Validation error"),
      "409": errorResponse("Email already registered"),
    },
  },
  {
    method: "post", path: "/api/auth/login", tag: "Auth",
    summary: "Sign in (passengers and staff use this one endpoint; the JWT carries the account role). Rate-limited.",
    requestBody: body({
      type: "object",
      required: ["email", "password"],
      properties: { email: { type: "string", format: "email" }, password: { type: "string" } },
    }),
    responses: {
      "200": json(ref("AuthResponse")),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Invalid credentials"),
      "429": errorResponse("Rate limited"),
    },
  },
  {
    method: "get", path: "/api/auth/me", tag: "Auth", summary: "Current account from the bearer token",
    security: bearer,
    responses: { "200": json({ type: "object", properties: { user: ref("User") } }), "401": errorResponse("Sign-in required") },
  },
  {
    method: "get", path: "/api/auth/bookings", tag: "Auth", summary: "Bookings belonging to the signed-in account",
    security: bearer,
    responses: {
      "200": json({ type: "object", properties: { bookings: { type: "array", items: ref("Booking") } } }),
      "401": errorResponse("Sign-in required"),
    },
  },
  {
    method: "get", path: "/api/flights/search", tag: "Flights", summary: "Search flights (one-way or round-trip, with optional price/airline/duration filters)",
    parameters: [
      { name: "origin", in: "query", required: true, schema: { type: "string" } },
      { name: "destination", in: "query", required: true, schema: { type: "string" } },
      { name: "date", in: "query", required: true, schema: { type: "string", format: "date" } },
      { name: "tripType", in: "query", required: false, schema: { type: "string", enum: ["ONE_WAY", "ROUND_TRIP"], default: "ONE_WAY" } },
      { name: "returnDate", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "passengers", in: "query", required: false, schema: { type: "integer", minimum: 1, default: 1 } },
      { name: "maxPrice", in: "query", required: false, schema: { type: "number" } },
      { name: "airline", in: "query", required: false, schema: { type: "string" } },
      { name: "maxDurationMinutes", in: "query", required: false, schema: { type: "integer" } },
    ],
    responses: {
      "200": json({
        type: "object",
        properties: {
          outbound: { type: "array", items: ref("Flight") },
          return: { type: "array", items: ref("Flight") },
        },
      }),
      "400": errorResponse("Invalid search parameters"),
    },
  },
  {
    method: "get", path: "/api/flights/{id}", tag: "Flights", summary: "One flight by id",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json(ref("Flight")), "404": errorResponse("Flight not found") },
  },
  {
    method: "post", path: "/api/bookings", tag: "Bookings",
    summary: "Create a booking (guest or signed-in; payment is a stub record — no money is collected). Rate-limited.",
    security: [{ bearerAuth: [] }, {}],
    requestBody: body({
      type: "object",
      required: ["flightId", "seats"],
      properties: {
        flightId: { type: "string" },
        seats: { type: "integer", minimum: 1 },
        passenger: {
          type: "object",
          description: "Required for guests; optional when signed in.",
          properties: {
            firstName: { type: "string" }, lastName: { type: "string" },
            email: { type: "string", format: "email" }, phone: { type: "string" },
          },
        },
      },
    }),
    responses: {
      "201": json(ref("Booking"), "Created"),
      "400": errorResponse("Validation error"),
      "404": errorResponse("Flight not found"),
      "409": errorResponse("Flight not bookable or insufficient seats"),
      "429": errorResponse("Rate limited"),
    },
  },
  {
    method: "get", path: "/api/bookings/{reference}", tag: "Bookings", summary: "Retrieve a booking by its SKY-XXXXXX reference",
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json(ref("Booking")), "404": errorResponse("Booking not found") },
  },
  {
    method: "post", path: "/api/bookings/{reference}/cancel", tag: "Bookings",
    summary: "Cancel a booking (idempotent; restores seats and releases any check-in seat)",
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json(ref("Booking")), "404": errorResponse("Booking not found") },
  },
  {
    method: "post", path: "/api/bookings/{reference}/check-in", tag: "Bookings",
    summary: "Online check-in: assigns a unique seat and gate and returns boarding-pass data",
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json(ref("Booking")),
      "404": errorResponse("Booking not found"),
      "409": errorResponse("Already checked in, not checkable, flight departed, or no seats"),
    },
  },
  {
    method: "get", path: "/api/admin/stats", tag: "Admin", summary: "Dashboard aggregates (real data; booked value is not collected revenue — payments are a stub)",
    security: adminAccess,
    responses: { "200": json(ref("AdminStats")), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "get", path: "/api/admin/flights", tag: "Admin", summary: "All flights with booking counts and occupancy",
    security: adminAccess,
    responses: { "200": json({ type: "object", properties: { flights: { type: "array", items: ref("AdminFlight") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "get", path: "/api/admin/bookings", tag: "Admin", summary: "Most recent bookings",
    security: adminAccess, parameters: [limitParam],
    responses: { "200": json({ type: "object", properties: { bookings: { type: "array", items: ref("Booking") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "get", path: "/api/admin/passengers", tag: "Admin",
    summary: "List/search passengers (permission passengers:read; the read is audit-logged; password hashes are never returned)",
    security: adminAccess, parameters: [qParam, limitParam],
    responses: { "200": json({ type: "object", properties: { passengers: { type: "array", items: ref("Passenger") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "get", path: "/api/admin/passengers/{id}/bookings", tag: "Admin",
    summary: "One passenger's bookings, newest first (permission passengers:read; the read is audit-logged; password hashes are never returned)",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { passenger: ref("Passenger"), bookings: { type: "array", items: ref("Booking") } } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Passenger not found"),
    },
  },
  {
    method: "get", path: "/api/admin/audit-logs", tag: "Admin", summary: "Audit log, newest first (permission admin:audit)",
    security: adminAccess, parameters: [limitParam],
    responses: { "200": json({ type: "object", properties: { auditLogs: { type: "array", items: ref("AuditLog") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "post", path: "/api/admin/employees", tag: "Admin",
    summary: "Create a staff account: a User with a staff role (bcrypt-hashed password) plus its Employee profile. Permission employees:write. Only a Super Administrator (or the admin key) may assign the SUPER_ADMINISTRATOR role.",
    security: adminAccess,
    requestBody: body(ref("EmployeeCreate")),
    responses: {
      "201": json(ref("Employee"), "Created"),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied, or Super Administrator assignment attempted by a non-Super-Administrator"),
      "409": errorResponse("Email already in use"),
    },
  },
  {
    method: "get", path: "/api/admin/employees", tag: "Admin", summary: "List/search staff accounts with their Employee profiles (permission employees:read; audit-logged)",
    security: adminAccess, parameters: [qParam, limitParam],
    responses: { "200": json({ type: "object", properties: { employees: { type: "array", items: ref("Employee") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "get", path: "/api/admin/employees/{id}", tag: "Admin", summary: "One staff account by Employee record id (permission employees:read)",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json(ref("Employee")), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Employee not found") },
  },
  {
    method: "patch", path: "/api/admin/employees/{id}", tag: "Admin",
    summary: "Update a staff account: profile fields, status, role, contact details, or password reset. Permission employees:write. Super Administrator accounts may only be modified by a Super Administrator (or the admin key).",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body(ref("EmployeeUpdate")),
    responses: {
      "200": json(ref("Employee")),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied, or Super Administrator account/role involved"),
      "404": errorResponse("Employee not found"),
      "409": errorResponse("Email already in use"),
    },
  },
];

const schemas = {
  Error: {
    type: "object",
    properties: {
      error: {
        type: "object",
        properties: { code: { type: "string" }, message: { type: "string" } },
        required: ["code", "message"],
      },
    },
    required: ["error"],
  },
  User: {
    type: "object",
    properties: {
      id: { type: "string" }, firstName: { type: "string" }, lastName: { type: "string" },
      email: { type: "string", format: "email" }, role: { type: "string", description: "One of the 15 spec roles (src/rbac.ts); legacy ADMIN is an alias for ADMINISTRATOR." },
    },
  },
  AuthResponse: {
    type: "object",
    properties: { token: { type: "string" }, user: ref("User") },
  },
  Airport: {
    type: "object",
    properties: {
      code: { type: "string" }, city: { type: "string" },
      name: { type: "string" }, country: { type: "string" },
    },
  },
  Flight: {
    type: "object",
    properties: {
      id: { type: "string" }, flightNumber: { type: "string" }, airline: { type: "string" },
      origin: { type: "string" }, destination: { type: "string" },
      departureAt: { type: "string", format: "date-time" }, arrivalAt: { type: "string", format: "date-time" },
      durationMinutes: { type: "integer" },
      price: { type: "string", description: "Decimal string, e.g. \"45000.00\"" },
      currency: { type: "string" }, aircraft: { type: "string" },
      totalSeats: { type: "integer" }, availableSeats: { type: "integer" }, status: { type: "string" },
    },
  },
  AdminFlight: {
    allOf: [ref("Flight")],
    type: "object",
    properties: {
      bookingsCount: { type: "integer" }, seatsSold: { type: "integer" }, occupancyPercent: { type: "number" },
    },
  },
  Booking: {
    type: "object",
    properties: {
      reference: { type: "string", description: "SKY-XXXXXX" },
      status: { type: "string", enum: ["PENDING", "CONFIRMED", "CANCELLED", "CHECKED_IN"] },
      seats: { type: "integer" }, totalAmount: { type: "string" }, currency: { type: "string" },
      checkIn: {
        nullable: true,
        type: "object",
        properties: {
          seat: { type: "string" }, gate: { type: "string" },
          checkedInAt: { type: "string", format: "date-time" }, boardingAt: { type: "string", format: "date-time" },
        },
      },
      passenger: {
        type: "object",
        properties: { firstName: { type: "string" }, lastName: { type: "string" }, email: { type: "string" } },
      },
      flight: ref("Flight"),
      payment: {
        nullable: true,
        type: "object",
        description: "Payment is a STUB in this build: a record exists, collected is always false, no money moves.",
        properties: {
          status: { type: "string" }, provider: { type: "string" },
          amount: { type: "string" }, currency: { type: "string" }, collected: { type: "boolean" },
        },
      },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  AdminStats: {
    type: "object",
    properties: {
      totals: {
        type: "object",
        properties: {
          flights: { type: "integer" }, upcomingFlights: { type: "integer" }, bookings: { type: "integer" },
          passengers: { type: "integer" }, seatsSold: { type: "integer" },
          bookedRevenue: { type: "string" }, currency: { type: "string" },
        },
      },
      occupancy: {
        type: "object",
        properties: { capacity: { type: "integer" }, available: { type: "integer" }, soldPercent: { type: "number" } },
      },
      bookingsByStatus: { type: "object", additionalProperties: { type: "integer" } },
      topRoutes: {
        type: "array",
        items: {
          type: "object",
          properties: { route: { type: "string" }, bookings: { type: "integer" }, seats: { type: "integer" } },
        },
      },
    },
  },
  Passenger: {
    allOf: [ref("User")],
    type: "object",
    properties: {
      phone: { type: "string", nullable: true },
      bookingsCount: { type: "integer" },
      hasAccount: { type: "boolean" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  AuditLog: {
    type: "object",
    properties: {
      id: { type: "string" },
      actor: { type: "string", description: "User id, or \"admin-key\" for the shared-key path" },
      actorRole: { type: "string", nullable: true },
      action: { type: "string" }, entity: { type: "string" },
      entityId: { type: "string", nullable: true },
      metadata: { type: "object", nullable: true },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  Employee: {
    type: "object",
    properties: {
      id: { type: "string" },
      employeeId: { type: "string", description: "EMP-XXXXXX" },
      department: { type: "string" }, position: { type: "string" },
      category: { type: "string", description: "One of the nine spec Module I categories (src/employees.ts)" },
      status: { type: "string", enum: ["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"] },
      user: {
        allOf: [ref("User")],
        type: "object",
        properties: { phone: { type: "string", nullable: true } },
      },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  EmployeeCreate: {
    type: "object",
    required: ["firstName", "lastName", "email", "password", "role", "department", "position", "category"],
    properties: {
      firstName: { type: "string" }, lastName: { type: "string" },
      email: { type: "string", format: "email" },
      password: { type: "string", minLength: 8, description: "Stored only as a bcrypt hash." },
      phone: { type: "string" },
      role: { type: "string", description: "Any of the 15 spec roles except PASSENGER (passengers self-register)." },
      department: { type: "string" }, position: { type: "string" },
      category: { type: "string" },
      status: { type: "string", enum: ["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"], default: "ACTIVE" },
    },
  },
  EmployeeUpdate: {
    type: "object",
    description: "All fields optional; only provided fields change.",
    properties: {
      firstName: { type: "string" }, lastName: { type: "string" },
      email: { type: "string", format: "email" },
      password: { type: "string", minLength: 8, description: "Password reset: stored only as a bcrypt hash." },
      phone: { type: "string" },
      role: { type: "string" },
      department: { type: "string" }, position: { type: "string" },
      category: { type: "string" },
      status: { type: "string", enum: ["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"] },
    },
  },
};

export function buildOpenApiSpec() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of ROUTES) {
    paths[r.path] = paths[r.path] ?? {};
    paths[r.path][r.method] = {
      tags: [r.tag],
      summary: r.summary,
      ...(r.security ? { security: r.security } : {}),
      ...(r.parameters ? { parameters: r.parameters } : {}),
      ...(r.requestBody ? { requestBody: r.requestBody } : {}),
      responses: r.responses,
    };
  }
  return {
    openapi: "3.0.3",
    info: {
      title: "Skyline Air API",
      version: "0.3.0",
      description:
        "Skyline Air booking and administration API. Payments are a stub in this build (no money is collected). " +
        "Admin routes accept either the shared admin API key (x-admin-key header) or a staff bearer JWT whose role holds the route's permission (see src/rbac.ts).",
    },
    tags: [
      { name: "System" }, { name: "Auth" }, { name: "Flights" },
      { name: "Bookings" }, { name: "Admin" },
    ],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        adminKey: { type: "apiKey", in: "header", name: "x-admin-key" },
      },
      schemas,
    },
  };
}

export const openApiSpec = buildOpenApiSpec();

// Minimal self-contained landing page for the docs. No external assets:
// it links the machine-readable spec and lists the operations from the
// same route table, so it cannot drift from the JSON document.
export function docsHtml(): string {
  const rows = ROUTES.map(
    (r) => `<tr><td><code>${r.method.toUpperCase()}</code></td><td><code>${r.path}</code></td><td>${r.summary}</td></tr>`,
  ).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Skyline Air API — docs</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem;color:#0f2440}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #d7e0ec;padding:.45rem .6rem;text-align:left;vertical-align:top}code{font-family:ui-monospace,monospace}</style>
</head><body>
<h1>Skyline Air API</h1>
<p>Machine-readable contract: <a href="/openapi.json"><code>GET /openapi.json</code></a> (OpenAPI 3.0, generated from <code>backend/src/openapi.ts</code>). Paste that URL into any OpenAPI viewer (Swagger UI, Redoc, Postman) for interactive docs.</p>
<table><thead><tr><th>Method</th><th>Path</th><th>Summary</th></tr></thead><tbody>
${rows}
</tbody></table>
</body></html>`;
}
