# E-tickets, boarding passes & delivery (2026-12-10)

Implements Samuel's e-ticket specification. Design judgement:
**e-ticket at booking** (contract/receipt: passenger, booking, flight,
baggage, fare breakdown, conditions, verification QR) and a **distinct
boarding pass at check-in** (seat, gate, boarding time/group, gate QR).
An e-ticket alone never boards anyone.

## Documents & verification
- Five-section PDF (header / passenger / flight / travel / payment &
  verification + QR stub), blue/white, slogan "Fly Higher. Go Further."
  Multi-passenger bookings get one page per traveller in one PDF.
- Every field comes from real booking data. Gate/terminal/aircraft show
  **TBA** until actually assigned — never invented. Passport numbers are
  masked. Flights are direct (no stopover data exists; `direct: true`).
- Ticket QR = signed token (ticket number, PNR, version, verification
  ID). Staff verify at `POST /api/admin/tickets/verify`
  (boarding:validate, audit-logged). **Cancelled tickets fail (VOID);
  reissued tickets fail** — a booking modification increments the ticket
  version and rotates the verification ID, so earlier copies (and
  earlier emailed download links) stop working.
- Boarding QR validation is unchanged: `POST /api/admin/boarding/validate`,
  boards exactly once, payment-gated.

## Secure lookup
Booking reads (booking, tickets, PDFs, boarding pass) require PNR +
lead-passenger surname, the signed-in owner, staff/admin, or the signed
download token sent by email/WhatsApp. Reference alone returns 404.
`POST /api/bookings/lookup {reference, lastName}` is the lookup endpoint.

## Delivery: email + WhatsApp (always attempted, honestly recorded)
On issuance, reissue and check-in the documents are sent automatically:
- **Email** — PDF attached, via the existing transport
  (`EMAIL_PROVIDER=resend`, `EMAIL_API_KEY`, `EMAIL_FROM`).
- **WhatsApp** — to the phone number on the booking only (normalised to
  international format; Nigerian `0…` → `234…`), carrying PNR, flight
  summary and the secure PDF link (document header if the approved
  template has one). These are transactional booking messages to a
  number the passenger supplied for the booking — that is the opt-in
  basis; do not reuse the channel for marketing without separate consent.
- Every attempt is recorded **per ticket** (channel, status, timestamp,
  provider message id) and visible on `GET /api/bookings/:ref/tickets`
  (`deliveries`) and in the admin notification log. Resend:
  `POST /api/bookings/:ref/tickets/resend` (surname/owner) or
  `POST /api/admin/bookings/:ref/tickets/resend` (staff).
- A channel with no provider configured records **NOT_CONFIGURED** —
  nothing is sent and the record says so. Delivery failure never blocks
  booking or check-in.
- Message links need `PUBLIC_API_URL` (e.g.
  `https://skyline-air-backend.onrender.com`); without it, email still
  carries the PDF attachment and WhatsApp omits the link.

## Switching WhatsApp on (Samuel / buyer)
WhatsApp sending requires a WhatsApp Business API provider — there is
no safe unofficial route for a product being sold.

**Meta Cloud API (recommended):**
1. Create a Meta app at developers.facebook.com and add the WhatsApp
   product; create/attach a WhatsApp Business Account (WABA).
2. Register a sender phone number (a dedicated number; it cannot be
   simultaneously used in the normal WhatsApp app).
3. Create a message template, e.g. `skyline_ticket` (category:
   **Utility**), body:
   `Hello {{1}}, your Skyline Airways e-ticket for booking {{2}} is ready. {{3}} Download your ticket: {{4}}`
   Optionally add a **Document header** and set
   `WHATSAPP_TEMPLATE_HAS_DOCUMENT=1` so the PDF itself is attached.
4. Wait for template approval (usually minutes–hours), generate a
   permanent access token (System User), then set on Render:
   `WHATSAPP_PROVIDER=meta`, `WHATSAPP_ACCESS_TOKEN=…`,
   `WHATSAPP_PHONE_NUMBER_ID=…`, `WHATSAPP_TEMPLATE_NAME=skyline_ticket`.
5. Cost model: Meta charges **per delivered template message** by
   category/country (Utility is the cheapest tier; Nigeria utility
   conversations have historically been a few US cents each — check
   Meta's current WhatsApp pricing page for Nigeria before budgeting,
   rates change). The first 1,000 service conversations/month are free
   under Meta's model; template-initiated utility messages are billed.

**Twilio alternative:** Twilio account + WhatsApp sender + approved
Content template; set `WHATSAPP_PROVIDER=twilio`,
`WHATSAPP_TWILIO_ACCOUNT_SID`, `WHATSAPP_TWILIO_AUTH_TOKEN`,
`WHATSAPP_TWILIO_FROM=whatsapp:+234…`, `WHATSAPP_TEMPLATE_NAME=HX…`
(Content SID). Twilio charges per message plus Meta's fee.

## Branding & fare policy (env)
- `AIRLINE_NAME` (default "Skyline Airways" per spec; the web brand is
  currently "Skyline Air" — align deliberately), `AIRLINE_SLOGAN`,
  `AIRLINE_WEBSITE`, `AIRLINE_SUPPORT_EMAIL`, `AIRLINE_SUPPORT_PHONE`.
  Support contacts print only when set — the reference design's
  +234 700 759 7597 / support@skylineairways.com are treated as
  placeholders until Samuel confirms them.
- `FARE_TAX_PERCENT`, `FARE_SERVICE_CHARGE` (flat per booking) default
  to 0, preserving existing totals; new bookings snapshot the split
  printed on the ticket. Pre-policy bookings honestly show taxes as
  included in the fare.
- Baggage policy lives in `backend/src/tickets.ts` (`baggageFor`):
  Economy 1×23kg + 7kg carry-on (Samuel's reference), Premium 2×23kg,
  Business 2×32kg + 10kg, First 3×32kg + 10kg, Infant 1×10kg.
