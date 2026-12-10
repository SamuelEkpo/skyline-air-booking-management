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
  method: "get" | "post" | "patch" | "delete";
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
    method: "get", path: "/api/auth/providers", tag: "Auth",
    summary: "Social sign-in providers currently configured (Google, Facebook, Microsoft — each only when its client credentials are set; empty list when none are).",
    responses: {
      "200": json({
        type: "object",
        properties: {
          providers: {
            type: "array",
            items: { type: "object", properties: { id: { type: "string" }, label: { type: "string" } } },
          },
        },
      }),
    },
  },
  {
    method: "get", path: "/api/auth/oauth/{provider}/start", tag: "Auth",
    summary: "Begin social sign-in: redirects the browser to the provider (Google, Facebook or Microsoft) with state + PKCE where supported. 404 when the provider is unknown or not configured.",
    responses: { "302": { description: "Redirect to the provider's authorization page" }, "404": errorResponse("Provider not configured") },
  },
  {
    method: "get", path: "/api/auth/oauth/{provider}/callback", tag: "Auth",
    summary: "Social sign-in callback: verifies state, exchanges the code, finds-or-creates the passenger account by verified email and redirects to the frontend with the session token in the URL fragment (or one generic error code on any failure).",
    responses: { "302": { description: "Redirect to the frontend account page" }, "404": errorResponse("Provider not configured") },
  },
  {
    method: "get", path: "/api/auth/me", tag: "Auth", summary: "Current account from the bearer token (Phase 5: includes the profile phone number)",
    security: bearer,
    responses: { "200": json({ type: "object", properties: { user: ref("User") } }), "401": errorResponse("Sign-in required") },
  },
  {
    method: "patch", path: "/api/auth/me", tag: "Auth",
    summary: "Profile self-update (Phase 5): the signed-in passenger updates their own firstName, lastName and phone. Email (the account identity) and role are not changeable here.",
    security: bearer,
    requestBody: body({
      type: "object",
      properties: {
        firstName: { type: "string" }, lastName: { type: "string" },
        phone: { type: "string", nullable: true },
      },
    }),
    responses: {
      "200": json({ type: "object", properties: { user: ref("User") } }),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Sign-in required"),
    },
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
    method: "get", path: "/api/flights/board", tag: "Flights",
    summary: "Public flight information board: all flights departing or arriving on a day (default today, UTC) with live operational status, plus the server snapshot time",
    parameters: [
      { name: "date", in: "query", required: false, schema: { type: "string", format: "date" } },
    ],
    responses: {
      "200": json({
        type: "object",
        properties: {
          date: { type: "string", format: "date" },
          generatedAt: { type: "string", format: "date-time" },
          departures: { type: "array", items: ref("Flight") },
          arrivals: { type: "array", items: ref("Flight") },
        },
      }),
      "400": errorResponse("Invalid board date"),
    },
  },
  {
    method: "get", path: "/api/flights/{id}", tag: "Flights", summary: "One flight by id",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json(ref("Flight")), "404": errorResponse("Flight not found") },
  },
  {
    method: "get", path: "/api/flights/{id}/seats", tag: "Flights",
    summary: "Seat map for a flight (Phase 4): every seat with its cabin class and AVAILABLE/TAKEN status, the fare classes, and the fare policy verbatim (class multipliers, child/infant pricing, cabin layout shares)",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({
        type: "object",
        properties: {
          flightId: { type: "string" }, flightNumber: { type: "string" },
          totalSeats: { type: "integer" }, seatsPerRow: { type: "integer" },
          fareClasses: { type: "array", items: ref("FareClassInfo") },
          policy: { type: "object" },
          seats: { type: "array", items: ref("SeatMapEntry") },
        },
      }),
      "404": errorResponse("Flight not found"),
    },
  },
  {
    method: "post", path: "/api/bookings", tag: "Bookings",
    summary: "Create a booking (guest or signed-in; a PENDING payment record is created under the active provider — with no gateway configured the STUB provider collects no money; see POST /api/bookings/{reference}/pay). Rate-limited. Phase 4: pass passengers[] (named travellers with ADULT/CHILD/INFANT types and optional seat picks) and fareClass; the legacy { seats } shape still works (ECONOMY, lead passenger only). Duplicate booker+traveller+flight bookings are rejected with DUPLICATE_BOOKING unless allowDuplicate is true.",
    security: [{ bearerAuth: [] }, {}],
    requestBody: body({
      type: "object",
      required: ["flightId"],
      properties: {
        flightId: { type: "string" },
        fareClass: { type: "string", enum: ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"], default: "ECONOMY" },
        seats: { type: "integer", minimum: 1, description: "Legacy shape only: number of seats when passengers[] is not given." },
        passengers: {
          type: "array",
          description: "Named travellers. At least one ADULT; at most one INFANT per adult; infants hold no seat. seat is an optional seat label inside the booked cabin class.",
          items: {
            type: "object",
            required: ["firstName", "lastName", "type"],
            properties: {
              firstName: { type: "string" }, lastName: { type: "string" },
              type: { type: "string", enum: ["ADULT", "CHILD", "INFANT"] },
              seat: { type: "string", nullable: true },
            },
          },
        },
        allowDuplicate: { type: "boolean", description: "Confirm an intentional duplicate booking (see DUPLICATE_BOOKING)." },
        passenger: {
          type: "object",
          description: "The booker/contact. Required for guests; optional when signed in.",
          properties: {
            firstName: { type: "string" }, lastName: { type: "string" },
            email: { type: "string", format: "email" }, phone: { type: "string" },
          },
        },
      },
    }),
    responses: {
      "201": json(ref("Booking"), "Created"),
      "400": errorResponse("Validation error (including invalid seat, seat outside the booked cabin, infant without an adult, or too many infants)"),
      "404": errorResponse("Flight not found"),
      "409": errorResponse("Flight not bookable, insufficient seats, cabin class sold out (CLASS_UNAVAILABLE), seat just taken (SEAT_TAKEN), or duplicate booking (DUPLICATE_BOOKING — the error body names the existing reference in duplicateOf)"),
      "429": errorResponse("Rate limited"),
    },
  },
  {
    method: "post", path: "/api/bookings/{reference}/modify", tag: "Bookings",
    summary: "Modify a CONFIRMED booking (Phase 4): move it to another flight and/or fare class. Seats and seat holds on the old flight are released, travellers are re-priced at the new fares and the fare difference is reported (Phase 6: an unpaid payment follows the new total; a PAID payment is never rewritten — differences on paid bookings settle through the refund flow), and the change is audit-logged. Checked-in bookings cannot be modified. Optional seatAssignments re-picks seats on the new flight (one entry per seated passenger, in booking order; null = assign at check-in).",
    security: [{ bearerAuth: [] }, {}],
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({
      type: "object",
      required: ["flightId"],
      properties: {
        flightId: { type: "string" },
        fareClass: { type: "string", enum: ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"] },
        seatAssignments: { type: "array", items: { type: "string", nullable: true } },
        allowDuplicate: { type: "boolean" },
      },
    }),
    responses: {
      "200": json({
        allOf: [ref("Booking")],
        type: "object",
        properties: {
          modification: {
            type: "object",
            properties: {
              previousFlightId: { type: "string" }, previousTotal: { type: "string" },
              fareDifference: { type: "string" }, seatsReleased: { type: "boolean" },
              paymentNote: { type: "string" },
            },
          },
        },
      }),
      "400": errorResponse("Validation error or no change requested"),
      "404": errorResponse("Booking or flight not found"),
      "409": errorResponse("Booking not modifiable (checked in / cancelled), target flight not bookable/departed, insufficient seats, class sold out, seat taken, or duplicate booking"),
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
    summary: "Online check-in for every traveller on the booking who has not yet checked in (Phase 5): each receives a BoardingPass with a signed QR payload; travellers keep seats selected at booking and unseated travellers are assigned a seat inside their booked cabin class. Production window: opens 48h before departure, closes 60 minutes before (CHECK_IN_NOT_OPEN / CHECK_IN_CLOSED). The booking flips to CHECKED_IN when every seated traveller holds a pass. Payment gate: the booking's payment must be PAID (verified provider payment) — unpaid bookings are refused with 402 PAYMENT_REQUIRED.",
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json(ref("Booking")),
      "402": errorResponse("Payment required: the booking has not been paid for yet (PAYMENT_REQUIRED)"),
      "404": errorResponse("Booking not found"),
      "409": errorResponse("Already checked in, not checkable, check-in window not open or closed, flight departed, or no seats"),
    },
  },
  {
    method: "post", path: "/api/bookings/{reference}/passengers/{passengerId}/check-in", tag: "Bookings",
    summary: "Per-passenger check-in (Phase 5): one traveller checks in and receives their own boarding pass (with the signed QR payload). Same production window as booking check-in, and the same payment gate: the booking's payment must be PAID, otherwise 402 PAYMENT_REQUIRED.",
    parameters: [
      { name: "reference", in: "path", required: true, schema: { type: "string" } },
      { name: "passengerId", in: "path", required: true, schema: { type: "string" } },
    ],
    responses: {
      "201": json({ type: "object", properties: { boardingPass: ref("BoardingPass"), booking: ref("Booking") } }, "Created"),
      "402": errorResponse("Payment required: the booking has not been paid for yet (PAYMENT_REQUIRED)"),
      "404": errorResponse("Booking or traveller not found"),
      "409": errorResponse("Already checked in for this traveller, not checkable, or check-in window not open or closed"),
    },
  },
  {
    method: "get", path: "/api/bookings/{reference}/passengers/{passengerId}/boarding-pass", tag: "Bookings",
    summary: "One traveller's boarding pass, including qrImage — a data-URL rendering of the signed QR payload (a real, scannable QR code). Served only while the booking's payment is PAID; an unpaid (or since-refunded) booking is refused with 402 PAYMENT_REQUIRED.",
    parameters: [
      { name: "reference", in: "path", required: true, schema: { type: "string" } },
      { name: "passengerId", in: "path", required: true, schema: { type: "string" } },
    ],
    responses: {
      "200": json({ type: "object", properties: { boardingPass: { allOf: [ref("BoardingPass")], type: "object", properties: { qrImage: { type: "string", description: "data:image/png;base64 rendering of qrPayload" } } } } }),
      "402": errorResponse("Payment required: the booking's payment is not PAID (PAYMENT_REQUIRED)"),
      "404": errorResponse("Booking or traveller not found, or the traveller has not checked in"),
    },
  },
  {
    method: "get", path: "/api/bookings/{reference}/tickets", tag: "Tickets",
    summary: "All e-tickets for a booking (Phase 5, Module E): one per traveller, issued when the booking was confirmed. Ticket validity reflects the payment state — validForTravel is true only once a verified provider payment is PAID.",
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { tickets: { type: "array", items: ref("Ticket") } } }),
      "404": errorResponse("Booking not found"),
    },
  },
  {
    method: "post", path: "/api/bookings/lookup", tag: "Bookings",
    summary: "Secure PNR lookup (e-ticket spec 2026-12-10): booking reference + lead passenger surname (or signed-in owner/staff). Reference alone returns 404. Rate-limited.",
    requestBody: body({ type: "object", required: ["reference"], properties: { reference: { type: "string" }, lastName: { type: "string" } } }),
    responses: { "200": json({ type: "object" }), "404": errorResponse("Not found or access denied") },
  },
  {
    method: "get", path: "/api/bookings/{reference}/tickets/pdf", tag: "Tickets",
    summary: "Combined multi-passenger e-ticket PDF (one page per traveller). Secured by surname, owner/staff auth, or the signed download token sent by email/WhatsApp (invalidated on reissue).",
    responses: { "200": json({ type: "object" }), "404": errorResponse("Not found or access denied") },
  },
  {
    method: "post", path: "/api/bookings/{reference}/tickets/resend", tag: "Tickets",
    summary: "Resend e-tickets by email (PDF attached) and WhatsApp to the booking phone. Delivery attempts recorded per ticket; NOT_CONFIGURED when a channel has no provider configured.",
    responses: { "200": json({ type: "object" }), "404": errorResponse("Not found or access denied") },
  },
  {
    method: "get", path: "/api/bookings/{reference}/passengers/{passengerId}/boarding-pass/pdf", tag: "Boarding",
    summary: "Boarding-pass PDF (distinct document, issued at check-in). Secured like other booking reads.",
    responses: { "200": json({ type: "object" }), "404": errorResponse("Not found or access denied") },
  },
  {
    method: "post", path: "/api/bookings/{reference}/pay", tag: "Payments",
    summary: "Start or resume payment for a booking (Phase 6). With a gateway configured (Flutterwave is Skyline's active provider since 2026-12-04, selected by FLUTTERWAVE_SECRET_KEY; Paystack dormant, selected by PAYMENT_PROVIDER or their keys alone), initializes the hosted checkout and returns authorizationUrl; the payment becomes PAID only via the verified webhook or /pay/verify — never on return from checkout. With no gateway configured (the default STUB provider) it honestly reports that nothing is being collected and the payment stays PENDING. A FAILED payment is retried as a new payment row.",
    security: [{ bearerAuth: [] }, {}],
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json(ref("PaymentState")),
      "404": errorResponse("Booking not found"),
      "409": errorResponse("Booking cancelled or payment not payable"),
      "502": errorResponse("Payment provider error"),
      "503": errorResponse("Payment provider not configured"),
    },
  },
  {
    method: "post", path: "/api/bookings/{reference}/pay/verify", tag: "Payments",
    summary: "Verify a booking's payment with the provider server-side and apply the verified result (Phase 6): amount and currency must match the payment record or nothing is applied (409 PAYMENT_AMOUNT_MISMATCH, audit-logged). Idempotent — verifying an already-PAID payment is a no-op.",
    security: [{ bearerAuth: [] }, {}],
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json(ref("PaymentState")),
      "404": errorResponse("Booking not found"),
      "409": errorResponse("No payment record, or provider amount/currency mismatch"),
      "502": errorResponse("Payment provider error"),
      "503": errorResponse("Payment provider not configured"),
    },
  },
  {
    method: "get", path: "/api/bookings/{reference}/payment", tag: "Payments",
    summary: "Current payment state for a booking (Phase 6): status, provider, amount, collected flag and paidAt. No side effects.",
    parameters: [{ name: "reference", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json(ref("PaymentState")), "404": errorResponse("Booking not found") },
  },
  {
    method: "post", path: "/api/payments/webhook/paystack", tag: "Payments",
    summary: "Paystack webhook receiver (Phase 6; dormant since 2026-12-04 — Flutterwave is the active provider, the route stays live for payments created under Paystack). The x-paystack-signature header (HMAC-SHA512 of the raw body with the server's Paystack secret) is verified before anything is read; charge.success applies the verified payment (idempotent — replays are no-ops), refund.processed / refund.failed settle in-flight refunds. Authentic events always get 200, including deliberately-unapplied ones.",
    requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
    responses: {
      "200": json({ type: "object", properties: { received: { type: "boolean" }, applied: { type: "boolean" } } }),
      "400": errorResponse("Body was not valid JSON"),
      "401": errorResponse("Webhook signature did not verify"),
    },
  },
  {
    method: "post", path: "/api/payments/webhook/flutterwave", tag: "Payments",
    summary: "Flutterwave webhook receiver (Skyline's active provider, Samuel 2026-12-04). Authentication is verified before anything is read, under whichever scheme the delivery uses: the v3 verif-hash header compared in constant time against the server's FLUTTERWAVE_WEBHOOK_SECRET, or the v4 flutterwave-signature header (base64 HMAC-SHA256 of the raw body, same secret; a present signature never falls back to verif-hash). Both envelope shapes are normalised (event name in 'event' or 'type', reference in data.tx_ref or data.reference, status compared case-insensitively, id-only deliveries resolved via the provider's verify-by-id record); charge.completed with a successful status applies the verified payment through the same idempotent funnel as every provider (replays are no-ops, amount/currency mismatch applies nothing), and a 'failed' charge closes a pending payment as FAILED. Authentic events always get 200, including deliberately-unapplied ones.",
    requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
    responses: {
      "200": json({ type: "object", properties: { received: { type: "boolean" }, applied: { type: "boolean" } } }),
      "400": errorResponse("Body was not valid JSON"),
      "401": errorResponse("Webhook authentication did not verify"),
    },
  },
  {
    method: "get", path: "/api/tickets/{ticketNumber}", tag: "Tickets",
    summary: "One e-ticket by its TKT-XXXXXXXX number, with full derived content (passenger, flight, route, times, class, seat, fare, payment state).",
    parameters: [{ name: "ticketNumber", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { ticket: ref("Ticket") } }),
      "404": errorResponse("Ticket not found"),
    },
  },
  {
    method: "get", path: "/api/tickets/{ticketNumber}/pdf", tag: "Tickets",
    summary: "Downloadable PDF e-ticket for one ticket (generated on demand; the boarding-pass QR is embedded once the traveller has checked in).",
    parameters: [{ name: "ticketNumber", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": { description: "PDF document", content: { "application/pdf": { schema: { type: "string", format: "binary" } } } },
      "404": errorResponse("Ticket not found"),
    },
  },
  {
    method: "post", path: "/api/admin/boarding/validate", tag: "Boarding",
    summary: "Staff boarding validation (permission boarding:validate; audit-logged): accepts the scanned QR payload (signature-verified) or ticketNumber + reference, marks the pass boarded exactly once, and rejects a second validation with 409 ALREADY_BOARDED. Void tickets are rejected with 409 TICKET_VOID, and a booking whose payment is not PAID with 409 PAYMENT_REQUIRED.",
    security: adminAccess,
    requestBody: body({
      type: "object",
      properties: {
        payload: { type: "string", description: "The scanned QR content (signed token)" },
        ticketNumber: { type: "string" },
        reference: { type: "string", description: "Booking reference, required with ticketNumber" },
      },
    }),
    responses: {
      "200": json({ type: "object", properties: { validated: { type: "boolean" }, boardingPass: ref("BoardingPass") } }),
      "400": errorResponse("Missing input, unverifiable QR, or ticket/reference mismatch"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Ticket or boarding pass not found, or traveller not checked in"),
      "409": errorResponse("Already boarded, ticket void, or payment not completed (PAYMENT_REQUIRED)"),
    },
  },
  {
    method: "post", path: "/api/admin/tickets/verify", tag: "Tickets",
    summary: "Staff e-ticket verification (boarding:validate; audit-logged): signed ticket QR or ticketNumber+reference. Cancelled (VOID) and reissued (superseded copy) tickets fail with 409.",
    security: adminAccess,
    requestBody: body({ type: "object", properties: { payload: { type: "string" }, ticketNumber: { type: "string" }, reference: { type: "string" } } }),
    responses: { "200": json({ type: "object" }), "404": errorResponse("Not found or access denied") },
  },
  {
    method: "post", path: "/api/admin/bookings/{reference}/tickets/resend", tag: "Tickets",
    summary: "Staff resend of e-tickets by email + WhatsApp (tickets:read; audit-logged).",
    security: adminAccess,
    responses: { "200": json({ type: "object" }), "404": errorResponse("Not found or access denied") },
  },
  {
    method: "get", path: "/api/admin/flights/{id}/boarding", tag: "Boarding",
    summary: "Staff monitoring list for one flight (permission boarding:validate; audit-logged): every boarding pass issued for the flight with boarded state, plus checked-in/boarded counts.",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { flight: { type: "object" }, counts: { type: "object", properties: { checkedIn: { type: "integer" }, boarded: { type: "integer" } } }, boardingPasses: { type: "array", items: ref("BoardingPass") } } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Flight not found"),
    },
  },
  {
    method: "get", path: "/api/admin/tickets", tag: "Tickets",
    summary: "Admin ticket search (permission tickets:read; audit-logged): by ticket number, booking reference, passenger name or booker email.",
    security: adminAccess, parameters: [qParam, limitParam],
    responses: {
      "200": json({ type: "object", properties: { tickets: { type: "array", items: ref("Ticket") } } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/payments", tag: "Finance",
    summary: "Payment ledger (Phase 6, Module J; permission payments:read; audit-logged): every payment with its booking, passenger and flight, newest first; filterable by status and provider.",
    security: adminAccess, parameters: [limitParam,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["PENDING", "PAID", "FAILED", "REFUNDED", "CANCELLED"] } },
      { name: "provider", in: "query", required: false, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { payments: { type: "array", items: ref("LedgerPayment") } } }),
      "400": errorResponse("Invalid status filter"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/finance/summary", tag: "Finance",
    summary: "Finance summary (Phase 6, Module J; permission finance:read; audit-logged): per currency — collected revenue (payments that reached PAID, by paidAt in the period), processed refunds, expenses, net, and outstanding unpaid payments on live bookings (a current snapshot). Plus which payment provider is active. All figures computed from the payment/refund/expense rows at request time.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },
    ],
    responses: {
      "200": json(ref("FinanceSummary")),
      "400": errorResponse("Invalid from/to dates"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/finance/revenue", tag: "Finance",
    summary: "Collected revenue grouped by route, flight, day or month (Phase 6, Module J; permission finance:read): only payments that reached PAID count, keyed on paidAt within the optional period.",
    security: adminAccess,
    parameters: [
      { name: "groupBy", in: "query", required: false, schema: { type: "string", enum: ["route", "flight", "day", "month"], default: "route" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },
    ],
    responses: {
      "200": json({ type: "object", properties: { groupBy: { type: "string" }, rows: { type: "array", items: ref("RevenueRow") } } }),
      "400": errorResponse("Invalid groupBy or dates"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/finance/expenses", tag: "Finance",
    summary: "Operating expenses, newest first (Phase 6, Module J; permission finance:read).",
    security: adminAccess, parameters: [limitParam],
    responses: {
      "200": json({ type: "object", properties: { expenses: { type: "array", items: ref("Expense") } } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "post", path: "/api/admin/finance/expenses", tag: "Finance",
    summary: "Record an operating expense (Phase 6, Module J; permission finance:read — the Module J atom set has no separate finance:write; audit-logged). Amounts are exact decimals.",
    security: adminAccess,
    requestBody: body({
      type: "object",
      required: ["category", "amount"],
      properties: {
        date: { type: "string", format: "date-time", description: "Defaults to now" },
        category: { type: "string", description: "Free-text category, stored uppercase (e.g. FUEL, MAINTENANCE, SALARIES)" },
        amount: { type: "number", description: "Must be positive" },
        currency: { type: "string", default: "NGN" },
        note: { type: "string", nullable: true },
      },
    }),
    responses: {
      "201": json({ type: "object", properties: { expense: ref("Expense") } }, "Created"),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/refunds", tag: "Finance",
    summary: "Refund queue, newest first, filterable by status (Phase 6; permission finance:read; audit-logged). Cancelling a PAID booking auto-creates a REQUESTED refund for the un-refunded remainder.",
    security: adminAccess, parameters: [limitParam,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["REQUESTED", "APPROVED", "REJECTED", "PROCESSED", "FAILED"] } }],
    responses: {
      "200": json({ type: "object", properties: { refunds: { type: "array", items: ref("Refund") } } }),
      "400": errorResponse("Invalid status filter"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "post", path: "/api/admin/refunds", tag: "Finance",
    summary: "Request a refund against a booking's current payment (Phase 6; permission refunds:request; audit-logged). Only a PAID payment holds money that can go back — anything else is refused with 409 REFUND_NOT_AVAILABLE. Amount defaults to the refundable remainder (payment minus refunds already requested/approved/processed).",
    security: adminAccess,
    requestBody: body({
      type: "object",
      required: ["bookingReference", "reason"],
      properties: {
        bookingReference: { type: "string" },
        reason: { type: "string" },
        amount: { type: "number", description: "Optional; defaults to the full refundable remainder" },
      },
    }),
    responses: {
      "201": json({ type: "object", properties: { refund: ref("Refund") } }, "Created"),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Booking not found"),
      "409": errorResponse("No collected payment to refund"),
    },
  },
  {
    method: "post", path: "/api/admin/refunds/{id}/approve", tag: "Finance",
    summary: "Approve a REQUESTED refund and execute it through the payment provider (Phase 6; permission refunds:approve; audit-logged). Outcomes: PROCESSED (settled; the payment flips to REFUNDED when fully covered), gateway-pending (row stays APPROVED until the refund webhook settles it), or FAILED (gateway refused).",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { refund: ref("Refund") } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Refund not found"),
      "409": errorResponse("Refund is not in REQUESTED state"),
      "502": errorResponse("Payment provider error"),
      "503": errorResponse("Payment provider not configured"),
    },
  },
  {
    method: "post", path: "/api/admin/refunds/{id}/reject", tag: "Finance",
    summary: "Reject a REQUESTED refund (Phase 6; permission refunds:approve; audit-logged). No provider call is made.",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { refund: ref("Refund") } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Refund not found"),
      "409": errorResponse("Refund is not in REQUESTED state"),
    },
  },
  {
    method: "get", path: "/api/admin/stats", tag: "Admin", summary: "Dashboard aggregates (real data; booked value is not collected revenue — collected revenue lives in the Phase 6 finance summary)",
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
    method: "get", path: "/api/admin/airports", tag: "Operations", summary: "List airports from the Airport table (permission airports:write; admin key also accepted)",
    security: adminAccess,
    responses: { "200": json({ type: "object", properties: { airports: { type: "array", items: ref("Airport") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "post", path: "/api/admin/airports", tag: "Operations",
    summary: "Create an airport (permission airports:write). Code must be a valid 3-letter IATA code and unique; codes are immutable afterwards.",
    security: adminAccess,
    requestBody: body(ref("AirportCreate")),
    responses: { "201": json({ type: "object", properties: { airport: ref("Airport") } }, "Created"), "400": errorResponse("Validation error"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "409": errorResponse("Airport code already exists") },
  },
  {
    method: "patch", path: "/api/admin/airports/{id}", tag: "Operations", summary: "Update an airport's city/name/country (permission airports:write; the code cannot change)",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({ type: "object", properties: { city: { type: "string" }, name: { type: "string" }, country: { type: "string" } } }),
    responses: { "200": json({ type: "object", properties: { airport: ref("Airport") } }), "400": errorResponse("Validation error"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Airport not found") },
  },
  {
    method: "delete", path: "/api/admin/airports/{id}", tag: "Operations", summary: "Delete an airport (permission airports:write); refused while routes or flights reference it",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json({ type: "object", properties: { deleted: { type: "boolean" }, code: { type: "string" } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Airport not found"), "409": errorResponse("Airport in use") },
  },
  {
    method: "get", path: "/api/admin/routes", tag: "Operations", summary: "List routes from the route catalogue (permission routes:write; admin key also accepted)",
    security: adminAccess,
    responses: { "200": json({ type: "object", properties: { routes: { type: "array", items: ref("Route") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "post", path: "/api/admin/routes", tag: "Operations",
    summary: "Create a route (permission routes:write). Both airports must exist, origin ≠ destination, the pair must be unique, and the domestic/international flag is derived from the airports' countries.",
    security: adminAccess,
    requestBody: body(ref("RouteCreate")),
    responses: { "201": json({ type: "object", properties: { route: ref("Route") } }, "Created"), "400": errorResponse("Validation error or invalid route"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "409": errorResponse("Route already exists") },
  },
  {
    method: "patch", path: "/api/admin/routes/{id}", tag: "Operations", summary: "Update a route (permission routes:write); pair changes are re-validated and the international flag recomputed",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body(ref("RouteCreate")),
    responses: { "200": json({ type: "object", properties: { route: ref("Route") } }), "400": errorResponse("Validation error or invalid route"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Route not found"), "409": errorResponse("Route already exists") },
  },
  {
    method: "delete", path: "/api/admin/routes/{id}", tag: "Operations", summary: "Delete a route catalogue entry (permission routes:write); flights keep their airport codes and are unlinked, never deleted",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json({ type: "object", properties: { deleted: { type: "boolean" }, id: { type: "string" } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Route not found") },
  },
  {
    method: "get", path: "/api/admin/aircraft", tag: "Fleet", summary: "List the aircraft registry with each aircraft's next open maintenance item (permission fleet:read)",
    security: adminAccess,
    responses: { "200": json({ type: "object", properties: { aircraft: { type: "array", items: ref("Aircraft") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied") },
  },
  {
    method: "post", path: "/api/admin/aircraft", tag: "Fleet", summary: "Register an aircraft (permission fleet:write); registration must be unique",
    security: adminAccess,
    requestBody: body(ref("AircraftCreate")),
    responses: { "201": json({ type: "object", properties: { aircraft: ref("Aircraft") } }, "Created"), "400": errorResponse("Validation error"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "409": errorResponse("Registration already exists") },
  },
  {
    method: "get", path: "/api/admin/aircraft/{id}", tag: "Fleet", summary: "One aircraft with its maintenance history (permission fleet:read)",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json({ type: "object", properties: { aircraft: ref("Aircraft"), maintenance: { type: "array", items: ref("MaintenanceRecord") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Aircraft not found") },
  },
  {
    method: "patch", path: "/api/admin/aircraft/{id}", tag: "Fleet",
    summary: "Update an aircraft (permission fleet:write); registration is immutable and capacity cannot shrink below the largest assigned flight",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body(ref("AircraftCreate")),
    responses: { "200": json({ type: "object", properties: { aircraft: ref("Aircraft") } }), "400": errorResponse("Validation error"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Aircraft not found"), "409": errorResponse("Capacity conflict") },
  },
  {
    method: "get", path: "/api/admin/aircraft/{id}/maintenance", tag: "Fleet", summary: "Maintenance records for one aircraft, earliest due first (permission maintenance:read). Record status is derived: SCHEDULED / OVERDUE / COMPLETED.",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json({ type: "object", properties: { aircraft: ref("Aircraft"), maintenance: { type: "array", items: ref("MaintenanceRecord") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Aircraft not found") },
  },
  {
    method: "post", path: "/api/admin/aircraft/{id}/maintenance", tag: "Fleet", summary: "Add a maintenance record (permission maintenance:write)",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body(ref("MaintenanceCreate")),
    responses: { "201": json({ type: "object", properties: { maintenance: ref("MaintenanceRecord") } }, "Created"), "400": errorResponse("Validation error"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Aircraft not found") },
  },
  {
    method: "patch", path: "/api/admin/maintenance/{id}", tag: "Fleet", summary: "Update a maintenance record, including marking it completed (permission maintenance:write)",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({ type: "object", properties: { title: { type: "string" }, kind: { type: "string", enum: ["SCHEDULED", "INSPECTION", "REPAIR"] }, dueAt: { type: "string", format: "date-time" }, notes: { type: "string", nullable: true }, completed: { type: "boolean" } } }),
    responses: { "200": json({ type: "object", properties: { maintenance: ref("MaintenanceRecord") } }), "400": errorResponse("Validation error"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Maintenance record not found") },
  },
  {
    method: "post", path: "/api/admin/flights", tag: "Operations",
    summary: "Create a flight (permission flights:write). Validates airports, times, positive price/seats, one flight number per day, and — when an aircraft is assigned — capacity, assignability and no overlapping assignment.",
    security: adminAccess,
    requestBody: body(ref("FlightCreate")),
    responses: { "201": json(ref("Flight"), "Created"), "400": errorResponse("Validation error or invalid route"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Aircraft not found"), "409": errorResponse("Duplicate flight, aircraft conflict, unavailable aircraft, or capacity conflict") },
  },
  {
    method: "patch", path: "/api/admin/flights/{id}", tag: "Operations",
    summary: "Edit a flight (permission flights:write); the same validations as create apply, sold seats are preserved, and status changes must go through the status endpoint",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body(ref("FlightCreate")),
    responses: { "200": json(ref("Flight")), "400": errorResponse("Validation error or invalid route"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Flight or aircraft not found"), "409": errorResponse("Duplicate flight, aircraft conflict, or seats-sold conflict") },
  },
  {
    method: "post", path: "/api/admin/flights/{id}/status", tag: "Operations",
    summary: "Transition a flight's status (permission flights:status). Statuses are the spec's eight schedule statuses — operational records entered by staff, not live tracking. Invalid transitions are rejected.",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({ type: "object", required: ["status"], properties: { status: { type: "string", enum: ["SCHEDULED", "BOARDING", "DEPARTED", "IN_TRANSIT", "LANDED", "COMPLETED", "DELAYED", "CANCELLED"] } } }),
    responses: { "200": json(ref("Flight")), "400": errorResponse("Validation error"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Flight not found"), "409": errorResponse("Invalid status transition") },
  },
  {
    method: "get", path: "/api/admin/flights/{id}/crew", tag: "Operations", summary: "Crew assigned to a flight (permission crew:assign)",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": json({ type: "object", properties: { crew: { type: "array", items: ref("CrewAssignment") } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Flight not found") },
  },
  {
    method: "post", path: "/api/admin/flights/{id}/crew", tag: "Operations",
    summary: "Assign a crew member to a flight (permission crew:assign). Enforces ACTIVE status, qualification (category + account role), one captain per flight, no overlapping assignments, and the internal duty-time guardrail (operational policy, not regulatory compliance).",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({ type: "object", required: ["employeeId", "roleOnFlight"], properties: { employeeId: { type: "string" }, roleOnFlight: { type: "string", enum: ["CAPTAIN", "FIRST_OFFICER", "LEAD_CABIN_CREW", "CABIN_CREW"] } } }),
    responses: { "201": json({ type: "object", properties: { assignment: ref("CrewAssignment") } }, "Created"), "400": errorResponse("Validation error"), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Flight or employee not found"), "409": errorResponse("Not active, not qualified, already assigned, role filled, crew conflict, or duty limit exceeded") },
  },
  {
    method: "delete", path: "/api/admin/flights/{id}/crew/{assignmentId}", tag: "Operations", summary: "Remove a crew assignment (permission crew:assign)",
    security: adminAccess,
    parameters: [
      { name: "id", in: "path", required: true, schema: { type: "string" } },
      { name: "assignmentId", in: "path", required: true, schema: { type: "string" } },
    ],
    responses: { "200": json({ type: "object", properties: { deleted: { type: "boolean" }, id: { type: "string" } } }), "401": errorResponse("Admin key or authorized staff sign-in required"), "403": errorResponse("Permission denied"), "404": errorResponse("Assignment not found") },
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
  // Phase 7 — notifications (Module L), support + CRM (Module K).
  {
    method: "get", path: "/api/auth/notifications", tag: "Notifications",
    summary: "The signed-in passenger's in-app notification inbox (Phase 7, Module L): lifecycle notifications the engine stored for their account (booking, payment, ticket, flight-status, refund and support events), newest first, with the unread count. Email delivery state is in the staff delivery log, not here.",
    security: [{ bearerAuth: [] }],
    parameters: [{ name: "limit", in: "query", required: false, schema: { type: "integer" } }],
    responses: {
      "200": json({ type: "object", properties: { notifications: { type: "array", items: ref("Notification") }, unreadCount: { type: "integer" } } }),
      "401": errorResponse("Sign-in required"),
    },
  },
  {
    method: "patch", path: "/api/auth/notifications/{id}/read", tag: "Notifications",
    summary: "Mark one of the signed-in passenger's in-app notifications as read (Phase 7). Another passenger's notification answers 404 — the inbox never leaks across accounts.",
    security: [{ bearerAuth: [] }],
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { notification: ref("Notification") } }),
      "401": errorResponse("Sign-in required"),
      "404": errorResponse("Notification not found in your inbox"),
    },
  },
  {
    method: "post", path: "/api/support/tickets", tag: "Support",
    summary: "Open a support ticket (Phase 7, Module K): one table for every request kind — ENQUIRY, COMPLAINT, FEEDBACK, LOST_BAGGAGE, REFUND_REQUEST, BOOKING_ASSISTANCE, OTHER. An optional bookingReference must name one of the passenger's own bookings. The passenger receives a SUPPORT_TICKET_CREATED notification.",
    security: [{ bearerAuth: [] }],
    requestBody: body({
      type: "object", required: ["subject", "message"],
      properties: {
        type: { type: "string", enum: ["ENQUIRY", "COMPLAINT", "FEEDBACK", "LOST_BAGGAGE", "REFUND_REQUEST", "BOOKING_ASSISTANCE", "OTHER"] },
        subject: { type: "string" },
        message: { type: "string" },
        bookingReference: { type: "string" },
      },
    }),
    responses: {
      "201": json({ type: "object", properties: { ticket: ref("SupportTicket") } }, "Created"),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Sign-in required"),
      "403": errorResponse("Booking belongs to a different passenger"),
      "404": errorResponse("Booking not found"),
    },
  },
  {
    method: "get", path: "/api/support/tickets", tag: "Support",
    summary: "The signed-in passenger's own support tickets, newest activity first (Phase 7, Module K).",
    security: [{ bearerAuth: [] }],
    parameters: [{ name: "limit", in: "query", required: false, schema: { type: "integer" } }],
    responses: {
      "200": json({ type: "object", properties: { tickets: { type: "array", items: ref("SupportTicket") } } }),
      "401": errorResponse("Sign-in required"),
    },
  },
  {
    method: "get", path: "/api/support/tickets/{id}", tag: "Support",
    summary: "One support ticket with its full message thread (Phase 7, Module K). Visible to the ticket's passenger and to staff holding support:manage; everyone else gets 404.",
    security: [{ bearerAuth: [] }],
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { ticket: ref("SupportTicket") } }),
      "401": errorResponse("Sign-in required"),
      "404": errorResponse("Support ticket not found"),
    },
  },
  {
    method: "post", path: "/api/support/tickets/{id}/messages", tag: "Support",
    summary: "Reply in a support conversation (Phase 7, Module K). A staff reply (support:manage) moves an OPEN ticket to IN_PROGRESS and notifies the passenger; a passenger reply on a RESOLVED/CLOSED ticket reopens it.",
    security: [{ bearerAuth: [] }],
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({ type: "object", required: ["body"], properties: { body: { type: "string" } } }),
    responses: {
      "201": json({ type: "object", properties: { message: { type: "object", properties: { id: { type: "string" } } }, ticket: ref("SupportTicket") } }, "Created"),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Sign-in required"),
      "404": errorResponse("Support ticket not found"),
    },
  },
  {
    method: "get", path: "/api/admin/support/tickets", tag: "Support",
    summary: "The staff support queue (Phase 7, Module K; permission support:manage; audit-logged). Filter by status and/or type; newest activity first.",
    security: adminAccess,
    parameters: [
      { name: "status", in: "query", required: false, schema: { type: "string" } },
      { name: "type", in: "query", required: false, schema: { type: "string" } },
      { name: "limit", in: "query", required: false, schema: { type: "integer" } },
    ],
    responses: {
      "200": json({ type: "object", properties: { tickets: { type: "array", items: ref("SupportTicket") } } }),
      "400": errorResponse("Invalid status/type filter"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/support/tickets/{id}", tag: "Support",
    summary: "One support ticket with its full message thread for staff (Phase 7, Module K; permission support:manage).",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { ticket: ref("SupportTicket") } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Support ticket not found"),
    },
  },
  {
    method: "patch", path: "/api/admin/support/tickets/{id}", tag: "Support",
    summary: "Change a support ticket's workflow status — OPEN / IN_PROGRESS / RESOLVED / CLOSED (Phase 7, Module K; permission support:manage; audit-logged). A real change notifies the passenger; a no-op PATCH notifies nobody.",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({ type: "object", required: ["status"], properties: { status: { type: "string", enum: ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] } } }),
    responses: {
      "200": json({ type: "object", properties: { ticket: ref("SupportTicket") } }),
      "400": errorResponse("Invalid status"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Support ticket not found"),
    },
  },
  {
    method: "get", path: "/api/admin/notifications", tag: "Notifications",
    summary: "The notification delivery log (Phase 7, Module L; permission support:manage; audit-logged): every channel attempt with its truthful status — SENT, FAILED, or NOT_CONFIGURED when no email provider is configured (emails are not sent in that state and the records say so). Filter by channel, event and/or status.",
    security: adminAccess,
    parameters: [
      { name: "channel", in: "query", required: false, schema: { type: "string" } },
      { name: "event", in: "query", required: false, schema: { type: "string" } },
      { name: "status", in: "query", required: false, schema: { type: "string" } },
      { name: "limit", in: "query", required: false, schema: { type: "integer" } },
    ],
    responses: {
      "200": json({ type: "object", properties: { notifications: { type: "array", items: ref("Notification") } } }),
      "400": errorResponse("Invalid filter"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "post", path: "/api/admin/notifications/dispatch-check-in-opened", tag: "Notifications",
    summary: "Run the check-in-opened dispatch (Phase 7, Module L; permission support:manage; audit-logged): notify every CONFIRMED booking whose check-in window (opens 48h before departure, closes 60 minutes before) is currently open and that has not been notified yet. Idempotent — the response reports exactly how many notifications were created.",
    security: adminAccess,
    responses: {
      "200": json({ type: "object", properties: { created: { type: "integer" }, bookingsChecked: { type: "integer" } } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/passengers/{id}/profile", tag: "CRM",
    summary: "The CSR customer profile (Phase 7, Modules D/K; permission passengers:read; audit-logged): the passenger's record plus history aggregated from real rows — booking counts by status, money actually collected (PAID payments, per currency), ticket count, open support tickets, recent bookings, recent support tickets, internal notes and CRM tags. No figure is hardcoded.",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json(ref("PassengerProfile")),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Passenger not found"),
    },
  },
  {
    method: "get", path: "/api/admin/passengers/{id}/notes", tag: "CRM",
    summary: "Internal CRM notes on a passenger, newest first (Phase 7, Module K; permission passengers:read). Staff-only working notes — never exposed to the passenger.",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": json({ type: "object", properties: { notes: { type: "array", items: ref("PassengerNote") } } }),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Passenger not found"),
    },
  },
  {
    method: "post", path: "/api/admin/passengers/{id}/notes", tag: "CRM",
    summary: "Add an internal CRM note to a passenger (Phase 7, Module K; permission passengers:write; audit-logged).",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({ type: "object", required: ["body"], properties: { body: { type: "string" } } }),
    responses: {
      "201": json({ type: "object", properties: { note: ref("PassengerNote") } }, "Created"),
      "400": errorResponse("Validation error"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Passenger not found"),
    },
  },
  {
    method: "patch", path: "/api/admin/passengers/{id}/crm", tag: "CRM",
    summary: "Set a passenger's CRM tags (Phase 7, Module K; permission passengers:write; audit-logged). Tags are staff metadata (e.g. VIP, FREQUENT_FLYER): at most 10, each 1–30 characters, normalised to upper-case words.",
    security: adminAccess,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: body({ type: "object", required: ["tags"], properties: { tags: { type: "array", items: { type: "string" } } } }),
    responses: {
      "200": json({ type: "object", properties: { passengerId: { type: "string" }, crmTags: { type: "array", items: { type: "string" } } } }),
      "400": errorResponse("Invalid tags"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
      "404": errorResponse("Passenger not found"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/revenue", tag: "Reports",
    summary: "Collected revenue over time (Phase 8, Module M; permission reports:read; audit-logged): payments that reached PAID (or were later REFUNDED) keyed on paidAt, minus PROCESSED refunds keyed on processedAt, bucketed by day or month per currency. Totals reconcile exactly with the payment/refund rows.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "granularity", in: "query", required: false, schema: { type: "string", enum: ["day", "month"] } },
    ],
    responses: {
      "200": json(ref("RevenueReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/revenue/export", tag: "Reports",
    summary: "Download the revenue report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "granularity", in: "query", required: false, schema: { type: "string", enum: ["day", "month"] } },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/bookings", tag: "Reports",
    summary: "Booking volume and mix (Phase 8, Module M; permission reports:read; audit-logged): counts by status, fare class and traveller type, seats sold, a daily series, and booked value — the value of bookings made, honestly labelled as NOT collected revenue.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["PENDING", "CONFIRMED", "CANCELLED", "CHECKED_IN"] } },,
      { name: "origin", in: "query", required: false, schema: { type: "string" }, description: "IATA origin code filter (flight's origin)." },,
      { name: "destination", in: "query", required: false, schema: { type: "string" }, description: "IATA destination code filter (flight's destination)." },
    ],
    responses: {
      "200": json(ref("BookingsReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/bookings/export", tag: "Reports",
    summary: "Download the bookings report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["PENDING", "CONFIRMED", "CANCELLED", "CHECKED_IN"] } },,
      { name: "origin", in: "query", required: false, schema: { type: "string" }, description: "IATA origin code filter (flight's origin)." },,
      { name: "destination", in: "query", required: false, schema: { type: "string" }, description: "IATA destination code filter (flight's destination)." },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/passengers", tag: "Reports",
    summary: "Passenger register and growth (Phase 8, Module M; permission reports:read; audit-logged): passenger records split into claimed accounts vs guest records, new registrations with a daily series, traveller-type mix for the period, and the top passengers by bookings made in the period.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },
    ],
    responses: {
      "200": json(ref("PassengersReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/passengers/export", tag: "Reports",
    summary: "Download the passengers report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/flights", tag: "Reports",
    summary: "Flight activity and load (Phase 8, Module M; permission reports:read; audit-logged): flights departing in the period by status and airline, capacity, seats sold (totalSeats - availableSeats) and occupancy, with a daily series.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["SCHEDULED", "BOARDING", "DEPARTED", "IN_TRANSIT", "LANDED", "COMPLETED", "DELAYED", "CANCELLED"] } },,
      { name: "origin", in: "query", required: false, schema: { type: "string" }, description: "IATA origin code filter." },,
      { name: "destination", in: "query", required: false, schema: { type: "string" }, description: "IATA destination code filter." },
    ],
    responses: {
      "200": json(ref("FlightsReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/flights/export", tag: "Reports",
    summary: "Download the flights report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["SCHEDULED", "BOARDING", "DEPARTED", "IN_TRANSIT", "LANDED", "COMPLETED", "DELAYED", "CANCELLED"] } },,
      { name: "origin", in: "query", required: false, schema: { type: "string" }, description: "IATA origin code filter." },,
      { name: "destination", in: "query", required: false, schema: { type: "string" }, description: "IATA destination code filter." },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/routes", tag: "Reports",
    summary: "Per-route performance (Phase 8, Module M; permission reports:read; audit-logged): for each origin-destination pair with flights departing in the period — flights, non-cancelled bookings, seats sold, capacity, occupancy, catalogue distance/duration and collected revenue per currency (payments on those flights' bookings).",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "international", in: "query", required: false, schema: { type: "string", enum: ["true", "false"] } },
    ],
    responses: {
      "200": json(ref("RoutesReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/routes/export", tag: "Reports",
    summary: "Download the routes report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "international", in: "query", required: false, schema: { type: "string", enum: ["true", "false"] } },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/aircraft-utilization", tag: "Reports",
    summary: "Fleet utilization (Phase 8, Module M; permission reports:read; audit-logged): per aircraft — assigned flights departing in the period, flight minutes, seats sold, capacity, occupancy, open/overdue maintenance counts — plus the fleet status mix and the count of flights with no aircraft assigned. Operational record-keeping only; not a certified maintenance system.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },
    ],
    responses: {
      "200": json(ref("AircraftUtilizationReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/aircraft-utilization/export", tag: "Reports",
    summary: "Download the aircraft-utilization report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/employees", tag: "Reports",
    summary: "Workforce mix and crew workload (Phase 8, Module M; permission reports:read; audit-logged): headcount by department, category and status, plus crew assignments on flights departing in the period, by role on flight and top-assigned employees.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"] } },,
      { name: "department", in: "query", required: false, schema: { type: "string" }, description: "Department filter (exact match)." },
    ],
    responses: {
      "200": json(ref("EmployeesReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/employees/export", tag: "Reports",
    summary: "Download the employees report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"] } },,
      { name: "department", in: "query", required: false, schema: { type: "string" }, description: "Department filter (exact match)." },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/refunds", tag: "Reports",
    summary: "Refund volume and outcomes (Phase 8, Module M; permission reports:read; audit-logged): counts and amounts by status, refunds created per day, amounts PROCESSED in the period per currency, and the refund rate (processed / collected in the period) per currency.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["REQUESTED", "APPROVED", "REJECTED", "PROCESSED", "FAILED"] } },
    ],
    responses: {
      "200": json(ref("RefundsReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/refunds/export", tag: "Reports",
    summary: "Download the refunds report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "status", in: "query", required: false, schema: { type: "string", enum: ["REQUESTED", "APPROVED", "REJECTED", "PROCESSED", "FAILED"] } },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/transactions", tag: "Reports",
    summary: "Unified money ledger (Phase 8, Module M; permission reports:read; audit-logged): payments, refunds and expenses in one chronological list with signed amounts. Totals count only real money movement — PAID/REFUNDED payments as inflow, PROCESSED refunds and expenses as outflow — per currency.",
    security: adminAccess,
    parameters: [
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "type", in: "query", required: false, schema: { type: "string", enum: ["PAYMENT", "REFUND", "EXPENSE"] } },,
      { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500, default: 100 }, description: "Maximum rows to return (totals always cover the full filtered set)." },
    ],
    responses: {
      "200": json(ref("TransactionsReport")),
      "400": errorResponse("Invalid filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
    },
  },
  {
    method: "get", path: "/api/admin/reports/transactions/export", tag: "Reports",
    summary: "Download the transactions report as PDF or Excel (Phase 8, Module M; permission reports:export; audit-logged). Rendered from the same computed report as the JSON endpoint, with the same filters, so the numbers always match.",
    security: adminAccess,
    parameters: [
      { name: "format", in: "query", required: false, schema: { type: "string", enum: ["pdf", "xlsx"], default: "pdf" } },
      { name: "from", in: "query", required: false, schema: { type: "string", format: "date" } },
      { name: "to", in: "query", required: false, schema: { type: "string", format: "date" } },,
      { name: "type", in: "query", required: false, schema: { type: "string", enum: ["PAYMENT", "REFUND", "EXPENSE"] } },,
      { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500, default: 100 }, description: "Maximum rows to return (totals always cover the full filtered set)." },
    ],
    responses: {
      "200": { description: "The report file", content: { "application/pdf": { schema: { type: "string", format: "binary" } }, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } },
      "400": errorResponse("Invalid format or filter values"),
      "401": errorResponse("Admin key or authorized staff sign-in required"),
      "403": errorResponse("Permission denied"),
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
      id: { type: "string" },
      code: { type: "string", description: "IATA code, ^[A-Z]{3}$" }, city: { type: "string" },
      name: { type: "string" }, country: { type: "string" },
    },
  },
  AirportCreate: {
    type: "object",
    required: ["code", "city", "name", "country"],
    properties: {
      code: { type: "string", description: "3-letter IATA code (stored uppercase, immutable)" },
      city: { type: "string" }, name: { type: "string" }, country: { type: "string" },
    },
  },
  Route: {
    type: "object",
    properties: {
      id: { type: "string" }, origin: { type: "string" }, destination: { type: "string" },
      distanceKm: { type: "number", nullable: true },
      estimatedDurationMinutes: { type: "integer" },
      departureTerminal: { type: "string", nullable: true }, arrivalTerminal: { type: "string", nullable: true },
      isInternational: { type: "boolean" },
      type: { type: "string", enum: ["DOMESTIC", "INTERNATIONAL"] },
    },
  },
  RouteCreate: {
    type: "object",
    required: ["origin", "destination", "estimatedDurationMinutes"],
    properties: {
      origin: { type: "string" }, destination: { type: "string" },
      distanceKm: { type: "number", nullable: true },
      estimatedDurationMinutes: { type: "integer", minimum: 1 },
      departureTerminal: { type: "string", nullable: true }, arrivalTerminal: { type: "string", nullable: true },
    },
  },
  Aircraft: {
    type: "object",
    properties: {
      id: { type: "string" }, registration: { type: "string" },
      model: { type: "string" }, manufacturer: { type: "string" }, category: { type: "string" },
      totalSeats: { type: "integer" }, cabinConfig: { type: "string", nullable: true },
      status: { type: "string", enum: ["AVAILABLE", "ASSIGNED", "IN_SERVICE", "UNDER_MAINTENANCE", "GROUNDED", "RETIRED"] },
      nextMaintenance: { nullable: true, allOf: [{ $ref: "#/components/schemas/MaintenanceRecord" }] },
      maintenanceOverdue: { type: "boolean" },
    },
  },
  AircraftCreate: {
    type: "object",
    required: ["registration", "model", "manufacturer", "category", "totalSeats"],
    properties: {
      registration: { type: "string" }, model: { type: "string" }, manufacturer: { type: "string" },
      category: { type: "string" }, totalSeats: { type: "integer", minimum: 1 },
      cabinConfig: { type: "string", nullable: true },
      status: { type: "string", enum: ["AVAILABLE", "ASSIGNED", "IN_SERVICE", "UNDER_MAINTENANCE", "GROUNDED", "RETIRED"] },
    },
  },
  MaintenanceRecord: {
    type: "object",
    properties: {
      id: { type: "string" }, aircraftId: { type: "string" },
      title: { type: "string" }, kind: { type: "string", enum: ["SCHEDULED", "INSPECTION", "REPAIR"] },
      dueAt: { type: "string", format: "date-time" },
      completedAt: { type: "string", format: "date-time", nullable: true },
      notes: { type: "string", nullable: true },
      status: { type: "string", enum: ["SCHEDULED", "OVERDUE", "COMPLETED"], description: "Derived, never stored" },
    },
  },
  MaintenanceCreate: {
    type: "object",
    required: ["title", "kind", "dueAt"],
    properties: {
      title: { type: "string" }, kind: { type: "string", enum: ["SCHEDULED", "INSPECTION", "REPAIR"] },
      dueAt: { type: "string", format: "date-time" }, notes: { type: "string", nullable: true },
    },
  },
  FlightCreate: {
    type: "object",
    required: ["flightNumber", "airline", "origin", "destination", "departureAt", "arrivalAt", "price", "totalSeats"],
    properties: {
      flightNumber: { type: "string", description: "Two letters + digits, e.g. SA100; unique per calendar day" },
      airline: { type: "string" }, origin: { type: "string" }, destination: { type: "string" },
      departureAt: { type: "string", format: "date-time" }, arrivalAt: { type: "string", format: "date-time" },
      price: { type: "number", description: "Must be positive" }, currency: { type: "string", default: "NGN" },
      totalSeats: { type: "integer", minimum: 1 },
      aircraftId: { type: "string", nullable: true },
      status: { type: "string", description: "Create only; transitions go through the status endpoint" },
    },
  },
  CrewAssignment: {
    type: "object",
    properties: {
      id: { type: "string" }, flightId: { type: "string" },
      roleOnFlight: { type: "string", enum: ["CAPTAIN", "FIRST_OFFICER", "LEAD_CABIN_CREW", "CABIN_CREW"] },
      employee: {
        type: "object",
        properties: {
          id: { type: "string" }, employeeId: { type: "string" }, category: { type: "string" },
          status: { type: "string" }, name: { type: "string" }, role: { type: "string" },
        },
      },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  Flight: {
    type: "object",
    properties: {
      id: { type: "string" }, flightNumber: { type: "string" }, airline: { type: "string" },
      origin: { type: "string" }, destination: { type: "string" },
      departureAt: { type: "string", format: "date-time" }, arrivalAt: { type: "string", format: "date-time" },
      durationMinutes: { type: "integer" },
      price: { type: "string", description: "Decimal string, e.g. \"45000.00\" — the base (ECONOMY, adult) fare" },
      currency: { type: "string" }, aircraft: { type: "string" },
      aircraftId: { type: "string", nullable: true }, aircraftRegistration: { type: "string", nullable: true },
      routeId: { type: "string", nullable: true },
      totalSeats: { type: "integer" }, availableSeats: { type: "integer" }, status: { type: "string" },
      fareClasses: {
        nullable: true,
        type: "array",
        items: ref("FareClassInfo"),
        description: "Phase 4: per-class adult fares and remaining class inventory. Present on search, flight detail, booking and admin-list responses; null where not computed.",
      },
    },
  },
  FareClassInfo: {
    type: "object",
    properties: {
      fareClass: { type: "string", enum: ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"] },
      price: { type: "string", description: "Class fare for one ADULT, decimal string" },
      capacity: { type: "integer", description: "Seats allocated to this class by the cabin layout policy" },
      available: { type: "integer" },
    },
  },
  SeatMapEntry: {
    type: "object",
    properties: {
      seat: { type: "string", description: "Seat label, e.g. \"14A\"" },
      fareClass: { type: "string", enum: ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"] },
      status: { type: "string", enum: ["AVAILABLE", "TAKEN"] },
    },
  },
  BookingPassenger: {
    type: "object",
    properties: {
      id: { type: "string" }, firstName: { type: "string" }, lastName: { type: "string" },
      type: { type: "string", enum: ["ADULT", "CHILD", "INFANT"] },
      fareClass: { type: "string", enum: ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"] },
      fareAmount: { type: "string", description: "This traveller's fare snapshot, decimal string" },
      seat: { type: "string", nullable: true, description: "Seat label chosen at booking or assigned at check-in; null for infants and until assigned" },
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
      seats: { type: "integer", description: "Seated travellers (adults + children); infants hold no seat" },
      fareClass: { type: "string", enum: ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"] },
      passengers: { type: "array", items: ref("BookingPassenger"), description: "Phase 4: the named travellers with per-traveller fares and seats" },
      totalAmount: { type: "string" }, currency: { type: "string" },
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
      checkInWindow: {
        type: "object",
        description: "Phase 5 production check-in window for this booking's flight (opens 48h before departure, closes 60 minutes before; env-tunable).",
        properties: {
          opensAt: { type: "string", format: "date-time" }, closesAt: { type: "string", format: "date-time" },
          open: { type: "boolean" }, state: { type: "string", enum: ["NOT_OPEN", "OPEN", "CLOSED"] },
        },
      },
      tickets: { type: "array", items: ref("Ticket"), description: "Phase 5: one e-ticket per traveller" },
      boardingPasses: { type: "array", items: ref("BoardingPass"), description: "Phase 5: boarding passes for travellers who have checked in" },
      flight: ref("Flight"),
      payment: {
        nullable: true,
        type: "object",
        description: "Phase 6: the booking's current payment. collected is true only when a verified provider event moved the payment to PAID; with no gateway configured the STUB provider keeps it PENDING and collected false.",
        properties: {
          status: { type: "string", enum: ["PENDING", "PAID", "FAILED", "REFUNDED", "CANCELLED"] }, provider: { type: "string" },
          providerReference: { type: "string", nullable: true },
          amount: { type: "string" }, currency: { type: "string" }, collected: { type: "boolean" },
        },
      },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  Ticket: {
    type: "object",
    description: "Phase 5 e-ticket (Module E): one per traveller, issued on booking confirmation. Content is derived from the booking at read time; validForTravel follows the spec rule (confirmed AND payment PAID) — false while the booking's payment is unpaid (the default STUB provider collects nothing), true once a verified payment is PAID (Phase 6).",
    properties: {
      ticketNumber: { type: "string", description: "TKT-XXXXXXXX, unique" },
      status: { type: "string", enum: ["ISSUED", "VOID"] },
      issuedAt: { type: "string", format: "date-time" },
      voidedAt: { type: "string", format: "date-time", nullable: true },
      bookingReference: { type: "string" },
      bookingStatus: { type: "string" },
      passenger: {
        type: "object",
        properties: {
          id: { type: "string" }, firstName: { type: "string" }, lastName: { type: "string" },
          type: { type: "string", enum: ["ADULT", "CHILD", "INFANT"] },
        },
      },
      fareClass: { type: "string" },
      seat: { type: "string", nullable: true },
      fare: { type: "object", properties: { amount: { type: "string" }, currency: { type: "string" } } },
      flight: {
        type: "object",
        properties: {
          flightNumber: { type: "string" }, airline: { type: "string" },
          origin: { type: "string" }, destination: { type: "string" },
          departureAt: { type: "string", format: "date-time" }, arrivalAt: { type: "string", format: "date-time" },
        },
      },
      payment: {
        type: "object",
        description: "Payment state of the booking (Phase 6): collected is true only for a verified PAID payment.",
        properties: { status: { type: "string", nullable: true }, provider: { type: "string", nullable: true }, collected: { type: "boolean" } },
      },
      validForTravel: { type: "boolean" },
      validityNote: { type: "string" },
    },
  },
  BoardingPass: {
    type: "object",
    description: "Phase 5 boarding pass (Module F): one per checked-in traveller. qrPayload is the signed token the QR code encodes; staff verify it at POST /api/admin/boarding/validate, which sets boardedAt exactly once.",
    properties: {
      id: { type: "string" },
      ticketNumber: { type: "string" },
      bookingReference: { type: "string" },
      passenger: {
        type: "object",
        properties: {
          id: { type: "string" }, firstName: { type: "string" }, lastName: { type: "string" },
          type: { type: "string", enum: ["ADULT", "CHILD", "INFANT"] },
        },
      },
      fareClass: { type: "string" },
      seat: { type: "string", nullable: true, description: "Null for lap infants" },
      gate: { type: "string" },
      boardingAt: { type: "string", format: "date-time" },
      checkedInAt: { type: "string", format: "date-time" },
      boardedAt: { type: "string", format: "date-time", nullable: true },
      status: { type: "string", enum: ["CHECKED_IN", "BOARDED"] },
      flight: {
        type: "object",
        properties: {
          flightNumber: { type: "string" }, airline: { type: "string" },
          origin: { type: "string" }, destination: { type: "string" },
          departureAt: { type: "string", format: "date-time" }, arrivalAt: { type: "string", format: "date-time" },
        },
      },
      qrPayload: { type: "string", description: "Signed verification token encoded in the QR code" },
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
          aircraft: { type: "integer" }, aircraftAvailable: { type: "integer" }, aircraftUnderMaintenance: { type: "integer" },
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
  PaymentState: {
    type: "object",
    description: "Phase 6 payment state for one booking, returned by the /pay, /pay/verify and /payment endpoints.",
    properties: {
      reference: { type: "string" },
      bookingStatus: { type: "string" },
      payment: {
        nullable: true,
        type: "object",
        properties: {
          id: { type: "string" },
          status: { type: "string", enum: ["PENDING", "PAID", "FAILED", "REFUNDED", "CANCELLED"] },
          provider: { type: "string", nullable: true, description: "STUB (no gateway configured) or PAYSTACK" },
          providerReference: { type: "string", nullable: true },
          amount: { type: "string", description: "Decimal string" },
          currency: { type: "string" },
          collected: { type: "boolean", description: "True only when status is PAID" },
          paidAt: { type: "string", format: "date-time", nullable: true },
        },
      },
      authorizationUrl: { type: "string", nullable: true, description: "Provider hosted-checkout URL when a gateway initialized the payment; null under the stub" },
      applied: { type: "boolean", description: "On /pay/verify: whether this call changed the payment" },
      duplicate: { type: "boolean" },
      note: { type: "string" },
    },
  },
  LedgerPayment: {
    type: "object",
    description: "Phase 6 payment-ledger row (Module J): one payment with its booking, passenger and flight context.",
    properties: {
      id: { type: "string" },
      bookingReference: { type: "string" },
      passenger: { type: "object", properties: { name: { type: "string" }, email: { type: "string" } } },
      flight: { type: "object", properties: { flightNumber: { type: "string" }, route: { type: "string" }, departureAt: { type: "string", format: "date-time" } } },
      amount: { type: "string", description: "Decimal string" },
      currency: { type: "string" },
      status: { type: "string", enum: ["PENDING", "PAID", "FAILED", "REFUNDED", "CANCELLED"] },
      provider: { type: "string", nullable: true },
      providerReference: { type: "string", nullable: true },
      paidAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  Refund: {
    type: "object",
    description: "Phase 6 refund (Module J): requested against a PAID payment, approved/rejected by finance staff, executed through the payment provider. Status flow: REQUESTED → APPROVED (gateway settling) → PROCESSED / FAILED, or REQUESTED → REJECTED.",
    properties: {
      id: { type: "string" },
      paymentId: { type: "string" },
      bookingId: { type: "string" },
      bookingReference: { type: "string", nullable: true },
      amount: { type: "string", description: "Decimal string" },
      currency: { type: "string" },
      reason: { type: "string" },
      status: { type: "string", enum: ["REQUESTED", "APPROVED", "REJECTED", "PROCESSED", "FAILED"] },
      requestedBy: { type: "string" },
      approvedBy: { type: "string", nullable: true },
      providerReference: { type: "string", nullable: true },
      processedAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  Expense: {
    type: "object",
    description: "Phase 6 operating expense (Module J minimal scope): a dated, categorised money-out record entered by finance staff.",
    properties: {
      id: { type: "string" },
      date: { type: "string", format: "date-time" },
      category: { type: "string" },
      amount: { type: "string", description: "Decimal string" },
      currency: { type: "string" },
      note: { type: "string", nullable: true },
      createdBy: { type: "string" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  RevenueRow: {
    type: "object",
    properties: {
      key: { type: "string" }, label: { type: "string" }, currency: { type: "string" },
      payments: { type: "integer", description: "Count of payments that reached PAID in the group" },
      amount: { type: "string", description: "Collected amount, decimal string" },
    },
  },
  FinanceSummary: {
    type: "object",
    description: "Phase 6 finance summary (Module J). Per currency: collectedRevenue counts payments that reached PAID (by paidAt, so fully-refunded payments still show the money that was collected), refundsProcessed counts PROCESSED refunds (by processedAt), expenses by date, net = collected − refunds − expenses, outstanding is a current snapshot of PENDING payments on live bookings.",
    properties: {
      period: { type: "object", properties: { from: { type: "string", format: "date-time", nullable: true }, to: { type: "string", format: "date-time", nullable: true } } },
      currencies: { type: "object", additionalProperties: { type: "object" } },
      provider: { type: "object", properties: { active: { type: "string" }, flutterwaveConfigured: { type: "boolean" }, paystackConfigured: { type: "boolean" } } },
    },
  },
  Notification: {
    type: "object",
    description: "Phase 7 notification record (Module L): one row per channel attempt for a lifecycle event. Status is truthful — SENT only when the channel delivered (in-app: stored in the recipient's inbox; email: the configured provider accepted it), NOT_CONFIGURED when no email provider is configured (the email was NOT sent), FAILED when a configured provider errored (failureReason says why). SMS/WHATSAPP channels exist in the value set for the spec's channel abstraction; no provider implements them yet.",
    properties: {
      id: { type: "string" },
      userId: { type: "string", nullable: true },
      recipientEmail: { type: "string" },
      channel: { type: "string", enum: ["IN_APP", "EMAIL", "SMS", "WHATSAPP"] },
      event: { type: "string", enum: ["BOOKING_CONFIRMED", "PAYMENT_RECEIVED", "TICKET_ISSUED", "BOOKING_CANCELLED", "FLIGHT_STATUS_CHANGED", "CHECK_IN_OPENED", "TICKET_REISSUED", "BOARDING_PASS_ISSUED", "REFUND_PROCESSED", "SUPPORT_TICKET_CREATED", "SUPPORT_TICKET_UPDATED"] },
      subject: { type: "string" },
      body: { type: "string" },
      status: { type: "string", enum: ["QUEUED", "SENT", "FAILED", "NOT_CONFIGURED"] },
      provider: { type: "string", nullable: true, description: "Email provider that handled the attempt (NONE | HTTP | MOCK in tests); null on IN_APP rows" },
      providerReference: { type: "string", nullable: true },
      failureReason: { type: "string", nullable: true },
      bookingId: { type: "string", nullable: true },
      flightId: { type: "string", nullable: true },
      supportTicketId: { type: "string", nullable: true },
      readAt: { type: "string", format: "date-time", nullable: true },
      sentAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  SupportMessage: {
    type: "object",
    description: "Phase 7 support conversation message (Module K). authorRole snapshots the writer's role at write time.",
    properties: {
      id: { type: "string" },
      authorId: { type: "string" },
      authorRole: { type: "string", nullable: true },
      body: { type: "string" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  SupportTicket: {
    type: "object",
    description: "Phase 7 support ticket (Module K): one table for every request kind (type), optionally linked to one of the passenger's bookings. Workflow: OPEN → IN_PROGRESS (first staff reply) → RESOLVED → CLOSED; a passenger reply on a RESOLVED/CLOSED ticket reopens it.",
    properties: {
      id: { type: "string" },
      reference: { type: "string", description: "SUP-XXXXXX" },
      type: { type: "string", enum: ["ENQUIRY", "COMPLAINT", "FEEDBACK", "LOST_BAGGAGE", "REFUND_REQUEST", "BOOKING_ASSISTANCE", "OTHER"] },
      subject: { type: "string" },
      status: { type: "string", enum: ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] },
      passenger: { type: "object", nullable: true, properties: { id: { type: "string" }, firstName: { type: "string" }, lastName: { type: "string" }, email: { type: "string" } } },
      bookingReference: { type: "string", nullable: true },
      bookingId: { type: "string", nullable: true },
      messages: { type: "array", items: ref("SupportMessage") },
      messageCount: { type: "integer" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  PassengerNote: {
    type: "object",
    description: "Phase 7 internal CRM note on a passenger (Module K). Staff-only; never exposed to the passenger.",
    properties: {
      id: { type: "string" },
      author: { type: "string" },
      body: { type: "string" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  PassengerProfile: {
    type: "object",
    description: "Phase 7 CSR customer profile (Modules D/K): the passenger record plus aggregates computed from real rows — bookings by status, money actually collected (PAID payments per currency), ticket count, open support tickets — with recent bookings, recent support tickets, internal notes and CRM tags.",
    properties: {
      passenger: { type: "object", properties: {
        id: { type: "string" }, firstName: { type: "string" }, lastName: { type: "string" },
        email: { type: "string" }, role: { type: "string" }, phone: { type: "string", nullable: true },
        hasAccount: { type: "boolean" }, crmTags: { type: "array", items: { type: "string" } },
        createdAt: { type: "string", format: "date-time" },
      } },
      stats: { type: "object", properties: {
        bookingsCount: { type: "integer" },
        bookingsByStatus: { type: "object", additionalProperties: { type: "integer" } },
        totalPaid: { type: "array", items: { type: "object", properties: { currency: { type: "string" }, amount: { type: "string", description: "Decimal string" } } } },
        ticketsCount: { type: "integer" },
        openSupportTickets: { type: "integer" },
      } },
      recentBookings: { type: "array", items: ref("Booking") },
      supportTickets: { type: "array", items: ref("SupportTicket") },
      notes: { type: "array", items: ref("PassengerNote") },
    },
  },
  ReportPeriod: { type: "object", properties: { from: { type: "string", format: "date-time", nullable: true }, to: { type: "string", format: "date-time", nullable: true } } },
  RevenueReport: {
    type: "object",
    description: "Phase 8 revenue report (Module M). collected counts payments that reached PAID (status PAID or REFUNDED) by paidAt; refunds counts PROCESSED refunds by processedAt; net = collected - refunds. All amounts are decimal strings, summed exactly per currency.",
    properties: {
      report: { type: "string", enum: ["revenue"] },
      period: ref("ReportPeriod"),
      granularity: { type: "string", enum: ["day", "month"] },
      paymentsCount: { type: "integer" },
      totals: { type: "object", additionalProperties: { type: "object", properties: { collected: { type: "string" }, refunds: { type: "string" }, net: { type: "string" } } } },
      series: { type: "array", items: { type: "object", properties: { period: { type: "string" }, payments: { type: "integer" }, currencies: { type: "object" } } } },
    },
  },
  BookingsReport: {
    type: "object",
    description: "Phase 8 bookings report (Module M). bookedValue is the summed totalAmount of non-cancelled bookings — money booked, NOT money collected (see RevenueReport for collected revenue).",
    properties: {
      report: { type: "string", enum: ["bookings"] },
      period: ref("ReportPeriod"),
      filters: { type: "object" },
      totals: { type: "object", properties: { bookings: { type: "integer" }, seatsSold: { type: "integer" }, travellers: { type: "integer" }, bookedValue: { type: "object", additionalProperties: { type: "string", description: "Decimal string" }, description: "Amounts keyed by currency code" }, cancellationRate: { type: "number", nullable: true } } },
      byStatus: { type: "object", additionalProperties: { type: "integer" } }, byFareClass: { type: "object", additionalProperties: { type: "integer" } }, byTravellerType: { type: "object", additionalProperties: { type: "integer" } },
      series: { type: "array", items: { type: "object", properties: { date: { type: "string" }, bookings: { type: "integer" }, seats: { type: "integer" } } } },
    },
  },
  PassengersReport: {
    type: "object",
    description: "Phase 8 passengers report (Module M). passengerRecords is the current register of PASSENGER-role users: accounts have a password set; guestRecords were created implicitly by the booking flow and not yet claimed.",
    properties: {
      report: { type: "string", enum: ["passengers"] },
      period: ref("ReportPeriod"),
      totals: { type: "object", properties: { passengerRecords: { type: "integer" }, accounts: { type: "integer" }, guestRecords: { type: "integer" }, newRegistrations: { type: "integer" } } },
      byTravellerType: { type: "object", additionalProperties: { type: "integer" } },
      series: { type: "array", items: { type: "object", properties: { date: { type: "string" }, registrations: { type: "integer" } } } },
      topPassengers: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, email: { type: "string", nullable: true }, bookings: { type: "integer" }, seats: { type: "integer" } } } },
    },
  },
  FlightsReport: {
    type: "object",
    description: "Phase 8 flights report (Module M). seatsSold is derived per flight as totalSeats - availableSeats; occupancyRate = seatsSold / capacity (null when capacity is 0).",
    properties: {
      report: { type: "string", enum: ["flights"] },
      period: ref("ReportPeriod"),
      filters: { type: "object" },
      totals: { type: "object", properties: { flights: { type: "integer" }, capacity: { type: "integer" }, seatsSold: { type: "integer" }, occupancyRate: { type: "number", nullable: true } } },
      byStatus: { type: "object", additionalProperties: { type: "integer" } },
      byAirline: { type: "array", items: { type: "object", properties: { airline: { type: "string" }, flights: { type: "integer" } } } },
      series: { type: "array", items: { type: "object", properties: { date: { type: "string" }, flights: { type: "integer" }, seatsSold: { type: "integer" }, capacity: { type: "integer" } } } },
    },
  },
  RoutesReport: {
    type: "object",
    description: "Phase 8 routes report (Module M): one row per origin-destination pair with flights departing in the period. collected is revenue from PAID/REFUNDED payments on bookings of those flights, per currency.",
    properties: {
      report: { type: "string", enum: ["routes"] },
      period: ref("ReportPeriod"),
      filters: { type: "object" },
      rows: { type: "array", items: { type: "object", properties: {
        origin: { type: "string" }, destination: { type: "string" }, route: { type: "string" },
        routeId: { type: "string", nullable: true }, distanceKm: { type: "number", nullable: true },
        estimatedDurationMinutes: { type: "integer", nullable: true }, isInternational: { type: "boolean", nullable: true },
        flights: { type: "integer" }, bookings: { type: "integer" }, seatsSold: { type: "integer" },
        capacity: { type: "integer" }, occupancyRate: { type: "number", nullable: true }, collected: { type: "object", additionalProperties: { type: "string", description: "Decimal string" }, description: "Amounts keyed by currency code" },
      } } },
    },
  },
  AircraftUtilizationReport: {
    type: "object",
    description: "Phase 8 aircraft utilization report (Module M). flightMinutes sums scheduled block time (arrival - departure) of flights departing in the period; maintenance counts are a current snapshot of open records. Operational record-keeping only — not a certified maintenance system (spec section 13).",
    properties: {
      report: { type: "string", enum: ["aircraft-utilization"] },
      period: ref("ReportPeriod"),
      fleet: { type: "object", properties: { totalAircraft: { type: "integer" }, byStatus: { type: "object", additionalProperties: { type: "integer" } }, assignedFlights: { type: "integer" }, unassignedFlights: { type: "integer" } } },
      rows: { type: "array", items: { type: "object", properties: {
        aircraftId: { type: "string" }, registration: { type: "string" }, model: { type: "string" },
        manufacturer: { type: "string" }, status: { type: "string" }, flights: { type: "integer" },
        flightMinutes: { type: "integer" }, seatsSold: { type: "integer" }, capacity: { type: "integer" },
        occupancyRate: { type: "number", nullable: true }, maintenanceOpen: { type: "integer" }, maintenanceOverdue: { type: "integer" },
      } } },
    },
  },
  EmployeesReport: {
    type: "object",
    description: "Phase 8 employees report (Module M): headcount mix plus crew-assignment workload for flights departing in the period.",
    properties: {
      report: { type: "string", enum: ["employees"] },
      period: ref("ReportPeriod"),
      filters: { type: "object" },
      totals: { type: "object", properties: { employees: { type: "integer" }, crewAssignments: { type: "integer" } } },
      byDepartment: { type: "array", items: { type: "object", properties: { department: { type: "string" }, employees: { type: "integer" } } } },
      byCategory: { type: "object", additionalProperties: { type: "integer" } }, byStatus: { type: "object", additionalProperties: { type: "integer" } },
      crew: { type: "object", properties: {
        assignments: { type: "integer" }, byRoleOnFlight: { type: "object", additionalProperties: { type: "integer" } },
        topAssigned: { type: "array", items: { type: "object", properties: { employeeId: { type: "string" }, name: { type: "string" }, department: { type: "string", nullable: true }, assignments: { type: "integer" } } } },
      } },
    },
  },
  RefundsReport: {
    type: "object",
    description: "Phase 8 refunds report (Module M). byStatus/amountsByStatus cover all refunds in scope (optionally status-filtered); processedInPeriod keys PROCESSED refunds on processedAt; refundRate = processed / collected (PAID payments by paidAt) per currency for the period.",
    properties: {
      report: { type: "string", enum: ["refunds"] },
      period: ref("ReportPeriod"),
      filters: { type: "object" },
      totals: { type: "object", properties: {
        refunds: { type: "integer" }, createdInPeriod: { type: "integer" },
        processedInPeriod: { type: "object", additionalProperties: { type: "string", description: "Decimal string" }, description: "Amounts keyed by currency code" },
        refundRate: { type: "object", additionalProperties: { type: "number", nullable: true } },
      } },
      byStatus: { type: "object", additionalProperties: { type: "integer" } },
      amountsByStatus: { type: "object", additionalProperties: { type: "object", additionalProperties: { type: "string", description: "Decimal string" }, description: "Amounts keyed by currency code" } },
      series: { type: "array", items: { type: "object", properties: { date: { type: "string" }, refunds: { type: "integer" }, amounts: { type: "object", additionalProperties: { type: "string", description: "Decimal string" }, description: "Amounts keyed by currency code" } } } },
    },
  },
  TransactionsReport: {
    type: "object",
    description: "Phase 8 transactions report (Module M): payments (by createdAt), refunds (by createdAt) and expenses (by date) in one list. Totals count only settled money: inflow = PAID/REFUNDED payments, outflow = PROCESSED refunds + all expenses.",
    properties: {
      report: { type: "string", enum: ["transactions"] },
      period: ref("ReportPeriod"),
      filters: { type: "object" },
      count: { type: "integer" },
      totals: { type: "object", additionalProperties: { type: "object", properties: { inflow: { type: "string" }, outflow: { type: "string" }, net: { type: "string" } } } },
      rows: { type: "array", items: { type: "object", properties: {
        type: { type: "string", enum: ["PAYMENT", "REFUND", "EXPENSE"] }, id: { type: "string" },
        date: { type: "string", format: "date-time" }, currency: { type: "string" }, status: { type: "string" },
        direction: { type: "string", enum: ["IN", "OUT"] }, amount: { type: "string", description: "Decimal string" },
        signedAmount: { type: "string", description: "Decimal string; negative for outflows" }, description: { type: "string" },
      } } },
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
      version: "0.8.0",
      description:
        "Skyline Air booking and administration API. Phase 6: payments run through a provider layer — Flutterwave when FLUTTERWAVE_SECRET_KEY is configured, Paystack when PAYSTACK_SECRET_KEY is configured (PAYMENT_PROVIDER can force a choice), otherwise an honest stub that collects nothing; a payment is PAID only on a verified provider event. " +
        "Phase 7: an event-driven notification engine (in-app inbox always on; email through a provider adapter that honestly records NOT_CONFIGURED until a provider is chosen — see roadmap §6.3), support tickets and CRM views for customer service. " +
        "Phase 8: Module M reporting and analytics — nine report families (revenue, bookings, passengers, flights, routes, aircraft utilization, employees, refunds, transactions) computed from live rows behind reports:read, with PDF and Excel exports behind reports:export, rendered from the same computed report so exports always match the JSON. " +
        "Admin routes accept either the shared admin API key (x-admin-key header) or a staff bearer JWT whose role holds the route's permission (see src/rbac.ts).",
    },
    tags: [
      { name: "System" }, { name: "Auth" }, { name: "Flights" },
      { name: "Bookings" }, { name: "Admin" }, { name: "Operations" }, { name: "Fleet" },
      { name: "Tickets" }, { name: "Boarding" }, { name: "Payments" }, { name: "Finance" },
      { name: "Notifications" }, { name: "Support" }, { name: "CRM" }, { name: "Reports" },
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
