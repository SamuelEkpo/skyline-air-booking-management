import "./phase4-env";
import { describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import request from "supertest";
import http from "http";
import type { AddressInfo } from "net";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY, hashPassword, issueToken, userJson } from "../src/auth";
import { applyVerifiedPayment } from "../src/payments";
import { MockEmailProvider, setEmailProviderForTests } from "../src/notifications";
import type { UserRole } from "@prisma/client";

// Phase 7 — notification engine (Module L) + support/CRM (Module K).
//
// Honesty contract under test (spec §12): with no email provider
// configured, email delivery records read NOT_CONFIGURED and say the
// message was not sent; SENT appears only when a provider (mock or a
// local HTTP stub — never a live service) actually accepts a message;
// FAILED records the provider's error while the business request
// that caused the event still succeeds.

const admin = (r: request.Test) => r.set("x-admin-key", ADMIN_API_KEY);

let seq = 0;

async function bookFlight(opts: { token?: string; email?: string } = {}) {
  const flight = await prisma.flight.findFirst({
    where: { availableSeats: { gte: 4 } },
    orderBy: { createdAt: "asc" },
  });
  if (!flight) throw new Error("seed flight with seats not found");
  seq += 1;
  let req = request(app).post("/api/bookings");
  if (opts.token) req = req.set("Authorization", `Bearer ${opts.token}`);
  const res = await req.send({
    flightId: flight.id,
    passenger: { firstName: "Phase", lastName: "Seven", email: opts.email ?? `p7-guest-${seq}@example.com` },
    passengers: [{ firstName: "Phase", lastName: "Seven", type: "ADULT" }],
  });
  expect(res.status).toBe(201);
  // bookingJson carries no top-level id — resolve it from the row so
  // tests can query notifications/payments by bookingId.
  const row = await prisma.booking.findUnique({ where: { reference: res.body.reference } });
  return { ...res.body, id: row!.id };
}

let roleSeq = 0;
async function tokenForRole(role: string): Promise<string> {
  roleSeq += 1;
  const user = await prisma.user.create({
    data: {
      firstName: "Role",
      lastName: role,
      email: `p7-role-${roleSeq}@example.com`,
      role: role as UserRole,
      passwordHash: await hashPassword("password123"),
    },
  });
  return issueToken(userJson(user));
}

let passengerSeq = 0;
async function makePassenger(): Promise<{ id: string; email: string; token: string }> {
  passengerSeq += 1;
  const user = await prisma.user.create({
    data: {
      firstName: "Pat",
      lastName: "Passenger",
      email: `p7-passenger-${passengerSeq}@example.com`,
      role: "PASSENGER",
      passwordHash: await hashPassword("password123"),
    },
  });
  return { id: user.id, email: user.email, token: issueToken(userJson(user)) };
}

beforeEach(async () => {
  await prisma.notification.deleteMany();
  await prisma.supportMessage.deleteMany();
  await prisma.supportTicket.deleteMany();
  await prisma.passengerNote.deleteMany();
  await prisma.refund.deleteMany();
  await prisma.expense.deleteMany();
  await prisma.boardingPass.deleteMany();
  await prisma.ticket.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.crewAssignment.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
  // Remove the two flights this file created so network-wide counts
  // in other suites stay exactly as seeded.
  await prisma.flight.deleteMany({ where: { flightNumber: { in: ["SK-P7-STATUS", "SK-P7-CI"] } } });
  await prisma.flight.updateMany({ data: { availableSeats: 180, status: "SCHEDULED" } });
});

afterEach(() => {
  setEmailProviderForTests(null);
  delete process.env.EMAIL_PROVIDER;
  delete process.env.EMAIL_API_URL;
  delete process.env.EMAIL_API_KEY;
  delete process.env.EMAIL_FROM;
});

// Leave the shared test database exactly as clean as this file found
// it: other suites' beforeEach blocks predate the Phase 7 tables and
// delete payments/bookings/users without touching refunds first, so
// a leftover refund here would cascade FK failures into their setup.
afterAll(async () => {
  await prisma.notification.deleteMany();
  await prisma.supportMessage.deleteMany();
  await prisma.supportTicket.deleteMany();
  await prisma.passengerNote.deleteMany();
  await prisma.refund.deleteMany();
  await prisma.expense.deleteMany();
  await prisma.boardingPass.deleteMany();
  await prisma.ticket.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.crewAssignment.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
  await prisma.flight.deleteMany({ where: { flightNumber: { in: ["SK-P7-STATUS", "SK-P7-CI"] } } });
  await prisma.flight.updateMany({ data: { availableSeats: 180, status: "SCHEDULED" } });
});

describe("notification engine — booking lifecycle (Phase 7 item 1)", () => {
  it("booking creation emits BOOKING_CONFIRMED + TICKET_ISSUED; with no provider configured the email records honestly read NOT_CONFIGURED", async () => {
    const b = await bookFlight();
    const rows = await prisma.notification.findMany({ where: { bookingId: b.id }, orderBy: { event: "asc" } });
    // BOOKING_CONFIRMED (in-app + email) + TICKET_ISSUED
    // (in-app + email + WhatsApp, e-ticket delivery 2026-12-10).
    expect(rows).toHaveLength(5);
    const whatsapps = rows.filter((r) => r.channel === "WHATSAPP");
    expect(whatsapps).toHaveLength(1);
    expect(whatsapps[0].status).toBe("NOT_CONFIGURED");
    const inApp = rows.filter((r) => r.channel === "IN_APP");
    expect(inApp).toHaveLength(2);
    expect(inApp.every((r) => r.status === "SENT" && r.sentAt)).toBe(true);
    const emails = rows.filter((r) => r.channel === "EMAIL");
    expect(emails.map((r) => r.event).sort()).toEqual(["BOOKING_CONFIRMED", "TICKET_ISSUED"]);
    for (const e of emails) {
      expect(e.status).toBe("NOT_CONFIGURED");
      expect(e.provider).toBe("NONE");
      expect(e.sentAt).toBeNull();
      expect(e.failureReason).toContain("no email provider is configured");
    }
    // The ticket-issued message is the Phase 5 ticket delivery wired
    // through the engine: it carries the real ticket number and the
    // honest not-yet-valid wording (payment not collected).
    const tickets = await prisma.ticket.findMany({ where: { bookingId: b.id } });
    expect(tickets.length).toBeGreaterThan(0);
    const ticketEmail = emails.find((r) => r.event === "TICKET_ISSUED")!;
    expect(ticketEmail.body).toContain(tickets[0].ticketNumber);
    expect(ticketEmail.body).toContain("not yet valid for travel");
  });

  it("with a configured provider the same emails are SENT and captured by the transport", async () => {
    const mock = new MockEmailProvider();
    setEmailProviderForTests(mock);
    const b = await bookFlight({ email: "capture@example.com" });
    expect(mock.sent).toHaveLength(2);
    expect(mock.sent.every((m) => m.to === "capture@example.com")).toBe(true);
    expect(mock.sent.some((m) => m.subject.includes(b.reference))).toBe(true);
    const emails = await prisma.notification.findMany({ where: { bookingId: b.id, channel: "EMAIL" } });
    expect(emails).toHaveLength(2);
    for (const e of emails) {
      expect(e.status).toBe("SENT");
      expect(e.provider).toBe("MOCK");
      expect(e.providerReference).toMatch(/^mock-/);
      expect(e.sentAt).toBeTruthy();
    }
  });

  it("a failing provider records FAILED with the reason — and the booking still succeeds", async () => {
    const mock = new MockEmailProvider();
    mock.failWith = new Error("SMTP connection refused");
    setEmailProviderForTests(mock);
    const b = await bookFlight(); // bookFlight asserts 201
    const emails = await prisma.notification.findMany({ where: { bookingId: b.id, channel: "EMAIL" } });
    expect(emails.length).toBeGreaterThan(0);
    for (const e of emails) {
      expect(e.status).toBe("FAILED");
      expect(e.failureReason).toContain("SMTP connection refused");
    }
  });

  it("the generic HTTP adapter sends through a provider endpoint and records its message id", async () => {
    const received: any[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "msg_stub_1" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const { port } = server.address() as AddressInfo;
      process.env.EMAIL_PROVIDER = "http";
      process.env.EMAIL_API_URL = `http://127.0.0.1:${port}/send`;
      process.env.EMAIL_API_KEY = "test-key";
      process.env.EMAIL_FROM = "no-reply@skylineair.example";
      const b = await bookFlight({ email: "http-passenger@example.com" });
      expect(received.length).toBe(2);
      expect(received[0].to).toBe("http-passenger@example.com");
      expect(received[0].from).toBe("no-reply@skylineair.example");
      const emails = await prisma.notification.findMany({ where: { bookingId: b.id, channel: "EMAIL" } });
      for (const e of emails) {
        expect(e.status).toBe("SENT");
        expect(e.provider).toBe("HTTP");
        expect(e.providerReference).toBe("msg_stub_1");
      }
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("a verified payment emits PAYMENT_RECEIVED; a cancellation emits BOOKING_CANCELLED", async () => {
    const b = await bookFlight();
    const payment = await prisma.payment.findFirst({ where: { bookingId: b.id } });
    expect(payment).toBeTruthy();
    const applied = await applyVerifiedPayment(
      payment!,
      { outcome: "PAID", amount: Number(payment!.amount), currency: payment!.currency },
      "verify",
    );
    expect(applied.applied).toBe(true);
    const paid = await prisma.notification.findMany({ where: { bookingId: b.id, event: "PAYMENT_RECEIVED" } });
    expect(paid.length).toBe(2); // in-app + email attempt
    const cancel = await request(app).post(`/api/bookings/${b.reference}/cancel`).send({});
    expect(cancel.status).toBe(200);
    const cancelled = await prisma.notification.findMany({ where: { bookingId: b.id, event: "BOOKING_CANCELLED" } });
    expect(cancelled.length).toBe(2);
  });

  it("a flight status change notifies bookers with live bookings — and not cancelled ones", async () => {
    const aircraftFree = await prisma.flight.findFirst({ orderBy: { departureAt: "asc" } });
    const flight = await prisma.flight.create({
      data: {
        flightNumber: "SK-P7-STATUS",
        airline: "Skyline Air",
        origin: aircraftFree!.origin,
        destination: aircraftFree!.destination,
        departureAt: new Date(Date.now() + 5 * 24 * 3600_000),
        arrivalAt: new Date(Date.now() + 5 * 24 * 3600_000 + 7200_000),
        totalSeats: 180,
        availableSeats: 180,
        price: 50000,
        currency: "NGN",
      },
    });
    const mk = async (email: string) => {
      const res = await request(app).post("/api/bookings").send({
        flightId: flight.id,
        passenger: { firstName: "Status", lastName: "Watcher", email },
        passengers: [{ firstName: "Status", lastName: "Watcher", type: "ADULT" }],
      });
      expect(res.status).toBe(201);
      const row = await prisma.booking.findUnique({ where: { reference: res.body.reference } });
      return { ...res.body, id: row!.id };
    };
    const live = await mk("live@example.com");
    const dead = await mk("dead@example.com");
    await request(app).post(`/api/bookings/${dead.reference}/cancel`).send({});
    const res = await admin(request(app).post(`/api/admin/flights/${flight.id}/status`)).send({ status: "DELAYED" });
    expect(res.status).toBe(200);
    const notes = await prisma.notification.findMany({ where: { event: "FLIGHT_STATUS_CHANGED" } });
    expect(notes.length).toBe(3); // one booking × in-app/email/WhatsApp
    expect(notes.every((n) => n.bookingId === live.id)).toBe(true);
    expect(notes[0].body).toContain("delayed");
  });

  it("the check-in-opened dispatch notifies in-window bookings exactly once", async () => {
    const base = await prisma.flight.findFirst({ orderBy: { departureAt: "asc" } });
    const flight = await prisma.flight.create({
      data: {
        flightNumber: "SK-P7-CI",
        airline: "Skyline Air",
        origin: base!.origin,
        destination: base!.destination,
        departureAt: new Date(Date.now() + 24 * 3600_000), // window OPEN (48h..60m)
        arrivalAt: new Date(Date.now() + 26 * 3600_000),
        totalSeats: 180,
        availableSeats: 180,
        price: 50000,
        currency: "NGN",
      },
    });
    const res = await request(app).post("/api/bookings").send({
      flightId: flight.id,
      passenger: { firstName: "Early", lastName: "Bird", email: "early@example.com" },
      passengers: [{ firstName: "Early", lastName: "Bird", type: "ADULT" }],
    });
    expect(res.status).toBe(201);
    const bookingRow = await prisma.booking.findUnique({ where: { reference: res.body.reference } });
    const csr = await tokenForRole("CUSTOMER_SERVICE_REPRESENTATIVE");
    const first = await request(app)
      .post("/api/admin/notifications/dispatch-check-in-opened")
      .set("Authorization", `Bearer ${csr}`)
      .send({});
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(1);
    const rows = await prisma.notification.findMany({ where: { bookingId: bookingRow!.id, event: "CHECK_IN_OPENED" } });
    expect(rows.length).toBe(3) // in-app + email + WhatsApp;
    const second = await request(app)
      .post("/api/admin/notifications/dispatch-check-in-opened")
      .set("Authorization", `Bearer ${csr}`)
      .send({});
    expect(second.body.created).toBe(0);
    // A role without support:manage cannot run the dispatch.
    const pilot = await tokenForRole("PILOT");
    const denied = await request(app)
      .post("/api/admin/notifications/dispatch-check-in-opened")
      .set("Authorization", `Bearer ${pilot}`)
      .send({});
    expect(denied.status).toBe(403);
  });
});

describe("passenger notification inbox (Phase 7 item 1)", () => {
  it("lists the account's in-app notifications, tracks unread, marks read, and never leaks across accounts", async () => {
    const p = await makePassenger();
    await bookFlight({ token: p.token, email: p.email });
    const inbox = await request(app).get("/api/auth/notifications").set("Authorization", `Bearer ${p.token}`);
    expect(inbox.status).toBe(200);
    expect(inbox.body.notifications.length).toBe(2);
    expect(inbox.body.unreadCount).toBe(2);
    expect(inbox.body.notifications.every((n: any) => n.channel === "IN_APP")).toBe(true);
    const first = inbox.body.notifications[0];
    const read = await request(app)
      .patch(`/api/auth/notifications/${first.id}/read`)
      .set("Authorization", `Bearer ${p.token}`)
      .send({});
    expect(read.status).toBe(200);
    expect(read.body.notification.readAt).toBeTruthy();
    const after = await request(app).get("/api/auth/notifications").set("Authorization", `Bearer ${p.token}`);
    expect(after.body.unreadCount).toBe(1);
    const other = await makePassenger();
    const leak = await request(app)
      .patch(`/api/auth/notifications/${first.id}/read`)
      .set("Authorization", `Bearer ${other.token}`)
      .send({});
    expect(leak.status).toBe(404);
    const anon = await request(app).get("/api/auth/notifications");
    expect(anon.status).toBe(401);
  });
});

describe("support tickets (Phase 7 item 2, Module K)", () => {
  it("runs the full lifecycle: open → CSR reply (IN_PROGRESS + passenger notified) → resolve → passenger reply reopens", async () => {
    const p = await makePassenger();
    const b = await bookFlight({ token: p.token, email: p.email });
    const create = await request(app)
      .post("/api/support/tickets")
      .set("Authorization", `Bearer ${p.token}`)
      .send({ type: "REFUND_REQUEST", subject: "Refund for my trip", message: "Please help with a refund.", bookingReference: b.reference });
    expect(create.status).toBe(201);
    const ticket = create.body.ticket;
    expect(ticket.reference).toMatch(/^SUP-/);
    expect(ticket.status).toBe("OPEN");
    expect(ticket.bookingReference).toBe(b.reference);
    expect(ticket.messages).toHaveLength(1);
    // Opening the ticket notified the passenger in-app.
    const created = await prisma.notification.findFirst({ where: { supportTicketId: ticket.id, event: "SUPPORT_TICKET_CREATED", channel: "IN_APP" } });
    expect(created).toBeTruthy();

    const csr = await tokenForRole("CUSTOMER_SERVICE_REPRESENTATIVE");
    const queue = await request(app).get("/api/admin/support/tickets").set("Authorization", `Bearer ${csr}`);
    expect(queue.status).toBe(200);
    expect(queue.body.tickets.map((t: any) => t.id)).toContain(ticket.id);

    const reply = await request(app)
      .post(`/api/support/tickets/${ticket.id}/messages`)
      .set("Authorization", `Bearer ${csr}`)
      .send({ body: "We are looking into it now." });
    expect(reply.status).toBe(201);
    expect(reply.body.ticket.status).toBe("IN_PROGRESS");
    expect(reply.body.ticket.messages).toHaveLength(2);
    const notified = await prisma.notification.findFirst({ where: { supportTicketId: ticket.id, event: "SUPPORT_TICKET_UPDATED", channel: "IN_APP" } });
    expect(notified).toBeTruthy();

    const resolve = await request(app)
      .patch(`/api/admin/support/tickets/${ticket.id}`)
      .set("Authorization", `Bearer ${csr}`)
      .send({ status: "RESOLVED" });
    expect(resolve.status).toBe(200);
    expect(resolve.body.ticket.status).toBe("RESOLVED");

    const reopen = await request(app)
      .post(`/api/support/tickets/${ticket.id}/messages`)
      .set("Authorization", `Bearer ${p.token}`)
      .send({ body: "Still not in my account, sorry." });
    expect(reopen.status).toBe(201);
    expect(reopen.body.ticket.status).toBe("OPEN");
  });

  it("enforces ownership and permissions: other passengers 404, staff without support:manage 403, foreign booking 403, bad type 400", async () => {
    const p = await makePassenger();
    const stranger = await makePassenger();
    const create = await request(app)
      .post("/api/support/tickets")
      .set("Authorization", `Bearer ${p.token}`)
      .send({ type: "ENQUIRY", subject: "Question", message: "Hello?" });
    expect(create.status).toBe(201);
    const id = create.body.ticket.id;
    const peek = await request(app).get(`/api/support/tickets/${id}`).set("Authorization", `Bearer ${stranger.token}`);
    expect(peek.status).toBe(404);
    const finance = await tokenForRole("FINANCE_MANAGER");
    const queue = await request(app).get("/api/admin/support/tickets").set("Authorization", `Bearer ${finance}`);
    expect(queue.status).toBe(403);
    const b = await bookFlight(); // someone else's (guest) booking
    const foreign = await request(app)
      .post("/api/support/tickets")
      .set("Authorization", `Bearer ${p.token}`)
      .send({ type: "ENQUIRY", subject: "Not mine", message: "Link it", bookingReference: b.reference });
    expect(foreign.status).toBe(403);
    const badType = await request(app)
      .post("/api/support/tickets")
      .set("Authorization", `Bearer ${p.token}`)
      .send({ type: "PRAISE", subject: "x", message: "y" });
    expect(badType.status).toBe(400);
    const anon = await request(app).post("/api/support/tickets").send({ subject: "x", message: "y" });
    expect(anon.status).toBe(401);
  });
});

describe("CRM passenger views (Phase 7 item 3, Module K)", () => {
  it("the profile aggregates real bookings, collected money, tickets and open support tickets", async () => {
    const p = await makePassenger();
    const b = await bookFlight({ token: p.token, email: p.email });
    const payment = await prisma.payment.findFirst({ where: { bookingId: b.id } });
    await applyVerifiedPayment(payment!, { outcome: "PAID", amount: Number(payment!.amount), currency: payment!.currency }, "verify");
    await request(app)
      .post("/api/support/tickets")
      .set("Authorization", `Bearer ${p.token}`)
      .send({ type: "ENQUIRY", subject: "Seat question", message: "Can I move seats?" });
    const csr = await tokenForRole("CUSTOMER_SERVICE_REPRESENTATIVE");
    const profile = await request(app).get(`/api/admin/passengers/${p.id}/profile`).set("Authorization", `Bearer ${csr}`);
    expect(profile.status).toBe(200);
    expect(profile.body.stats.bookingsCount).toBe(1);
    expect(profile.body.stats.bookingsByStatus.CONFIRMED).toBe(1);
    expect(profile.body.stats.totalPaid).toEqual([{ currency: "NGN", amount: Number(payment!.amount).toFixed(2) }]);
    expect(profile.body.stats.ticketsCount).toBe(1);
    expect(profile.body.stats.openSupportTickets).toBe(1);
    expect(profile.body.recentBookings).toHaveLength(1);
    expect(profile.body.passenger.crmTags).toEqual([]);
  });

  it("notes and tags are writable only with passengers:write, readable with passengers:read", async () => {
    const p = await makePassenger();
    const csr = await tokenForRole("CUSTOMER_SERVICE_REPRESENTATIVE");
    const note = await request(app)
      .post(`/api/admin/passengers/${p.id}/notes`)
      .set("Authorization", `Bearer ${csr}`)
      .send({ body: "Prefers aisle seats; called twice about refunds." });
    expect(note.status).toBe(201);
    const notes = await request(app).get(`/api/admin/passengers/${p.id}/notes`).set("Authorization", `Bearer ${csr}`);
    expect(notes.body.notes).toHaveLength(1);
    expect(notes.body.notes[0].body).toContain("aisle");
    const tags = await request(app)
      .patch(`/api/admin/passengers/${p.id}/crm`)
      .set("Authorization", `Bearer ${csr}`)
      .send({ tags: ["vip", "frequent flyer"] });
    expect(tags.status).toBe(200);
    expect(tags.body.crmTags).toEqual(["VIP", "FREQUENT_FLYER"]);
    const profile = await request(app).get(`/api/admin/passengers/${p.id}/profile`).set("Authorization", `Bearer ${csr}`);
    expect(profile.body.passenger.crmTags).toEqual(["VIP", "FREQUENT_FLYER"]);
    expect(profile.body.notes).toHaveLength(1);
    // CHECK_IN_OFFICER holds passengers:read but not passengers:write.
    const officer = await tokenForRole("CHECK_IN_OFFICER");
    const deniedNote = await request(app)
      .post(`/api/admin/passengers/${p.id}/notes`)
      .set("Authorization", `Bearer ${officer}`)
      .send({ body: "should not land" });
    expect(deniedNote.status).toBe(403);
    // PILOT holds neither: the profile itself is denied.
    const pilot = await tokenForRole("PILOT");
    const deniedProfile = await request(app).get(`/api/admin/passengers/${p.id}/profile`).set("Authorization", `Bearer ${pilot}`);
    expect(deniedProfile.status).toBe(403);
    const missing = await request(app).get(`/api/admin/passengers/nope/profile`).set("Authorization", `Bearer ${csr}`);
    expect(missing.status).toBe(404);
  });
});

describe("notification delivery log (Phase 7 item 1, Module L)", () => {
  it("exposes truthful delivery rows with filters, gated by support:manage", async () => {
    await bookFlight();
    const csr = await tokenForRole("CUSTOMER_SERVICE_REPRESENTATIVE");
    const log = await request(app)
      .get("/api/admin/notifications?channel=EMAIL&event=BOOKING_CONFIRMED")
      .set("Authorization", `Bearer ${csr}`);
    expect(log.status).toBe(200);
    expect(log.body.notifications).toHaveLength(1);
    expect(log.body.notifications[0].status).toBe("NOT_CONFIGURED");
    const badFilter = await request(app)
      .get("/api/admin/notifications?event=NOPE")
      .set("Authorization", `Bearer ${csr}`);
    expect(badFilter.status).toBe(400);
    const finance = await tokenForRole("FINANCE_MANAGER");
    const denied = await request(app).get("/api/admin/notifications").set("Authorization", `Bearer ${finance}`);
    expect(denied.status).toBe(403);
  });
});

describe("refund processed notification (Phase 7 item 1)", () => {
  it("a refund settled through the provider emits REFUND_PROCESSED to the booker", async () => {
    // Minimal local stub of the payment gateway (same pattern as the
    // Phase 6 suite): initialize → verify(success) → refund success.
    const charges = new Map<string, { amountMinor: number; currency: string }>();
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        const send = (code: number, obj: unknown) => {
          res.writeHead(code, { "Content-Type": "application/json" });
          res.end(JSON.stringify(obj));
        };
        if (req.method === "POST" && req.url === "/transaction/initialize") {
          charges.set(body.reference, { amountMinor: body.amount, currency: body.currency });
          return send(200, { status: true, data: { authorization_url: "http://stub.local/pay", reference: body.reference } });
        }
        const verifyMatch = req.url?.match(/^\/transaction\/verify\/(.+)$/);
        if (req.method === "GET" && verifyMatch) {
          const charge = charges.get(decodeURIComponent(verifyMatch[1]));
          if (!charge) return send(404, { status: false, message: "not found" });
          return send(200, { status: true, data: { status: "success", reference: decodeURIComponent(verifyMatch[1]), amount: charge.amountMinor, currency: charge.currency } });
        }
        if (req.method === "POST" && req.url === "/refund") {
          const charge = charges.get(body.transaction);
          if (!charge) return send(404, { status: false, message: "not found" });
          return send(200, { status: true, data: { id: 880001, transaction: body.transaction, amount: body.amount ?? charge.amountMinor, currency: charge.currency, status: "success" } });
        }
        return send(404, { status: false, message: "not found" });
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const prevKey = process.env.PAYSTACK_SECRET_KEY;
    const prevBase = process.env.PAYSTACK_API_BASE_URL;
    try {
      const { port } = server.address() as AddressInfo;
      process.env.PAYSTACK_SECRET_KEY = "sk_test_phase7_stub";
      process.env.PAYSTACK_API_BASE_URL = `http://127.0.0.1:${port}`;
      const b = await bookFlight();
      const pay = await request(app).post(`/api/bookings/${b.reference}/pay`).send({});
      expect(pay.status).toBe(200);
      const verify = await request(app).post(`/api/bookings/${b.reference}/pay/verify`).send({});
      expect(verify.status).toBe(200);
      expect(verify.body.payment.status).toBe("PAID");
      const createRefund = await admin(request(app).post("/api/admin/refunds")).send({ bookingReference: b.reference, reason: "Schedule change" });
      expect(createRefund.status).toBe(201);
      const approve = await admin(request(app).post(`/api/admin/refunds/${createRefund.body.refund.id}/approve`)).send({});
      expect(approve.status).toBe(200);
      expect(approve.body.refund.status).toBe("PROCESSED");
      const notes = await prisma.notification.findMany({ where: { bookingId: b.id, event: "REFUND_PROCESSED" } });
      expect(notes.length).toBe(2);
      expect(notes.some((n) => n.body.includes("refund"))).toBe(true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      if (prevKey === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = prevKey;
      if (prevBase === undefined) delete process.env.PAYSTACK_API_BASE_URL; else process.env.PAYSTACK_API_BASE_URL = prevBase;
    }
  });
});
