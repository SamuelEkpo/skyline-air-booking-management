import "./phase4-env";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/prisma";
import { ADMIN_API_KEY } from "../src/auth";
import {
  MockEmailProvider,
  MockWhatsAppProvider,
  setEmailProviderForTests,
  setWhatsAppProviderForTests,
  normalizePhone,
} from "../src/notifications";

// E-ticket specification (Samuel, 2026-12-10): full ticket content,
// secure PNR lookup, staff verification (valid / cancelled /
// reissued), email + WhatsApp delivery with per-ticket records and
// resend, multi-passenger PDF, distinct boarding-pass document.

const admin = (r: request.Test) => r.set("x-admin-key", ADMIN_API_KEY);

function at(daysFromNow: number, hour: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, 0, 0, 0);
  return d;
}

beforeEach(async () => {
  await prisma.notification.deleteMany();
  await prisma.boardingPass.deleteMany();
  await prisma.ticket.deleteMany();
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.refund.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.crewAssignment.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();
  await prisma.flight.updateMany({ data: { availableSeats: 120 } });
});
afterEach(() => {
  setEmailProviderForTests(null);
  setWhatsAppProviderForTests(null);
  delete process.env.FARE_TAX_PERCENT;
  delete process.env.FARE_SERVICE_CHARGE;
  delete process.env.PUBLIC_API_URL;
});

let flightSeq = 700 + Math.floor(Math.random() * 200);
async function createFlight(days = 3): Promise<any> {
  flightSeq += 1;
  const res = await admin(request(app).post("/api/admin/flights")).send({
    flightNumber: `SA${flightSeq}`,
    airline: "Skyline Air",
    origin: "LOS",
    destination: "ABV",
    departureAt: at(days, 8).toISOString(),
    arrivalAt: at(days, 9).toISOString(),
    price: 50000,
    currency: "NGN",
    totalSeats: 60,
  });
  expect(res.status).toBe(201);
  return res.body;
}

let bookSeq = 0;
async function book(flightId: string, passengers: any[] = [
  { firstName: "Ada", lastName: "Lovelace", type: "ADULT", gender: "Female", nationality: "Nigerian", passportNumber: "A12345678", frequentFlyerNumber: "SKY-FF-1" },
  { firstName: "Chidi", lastName: "Lovelace", type: "CHILD" },
]): Promise<any> {
  bookSeq += 1;
  const res = await request(app).post("/api/bookings").send({
    flightId,
    fareClass: "ECONOMY",
    passenger: { firstName: "Ada", lastName: "Lovelace", email: `et-${bookSeq}@example.com`, phone: "0803 123 4567" },
    passengers,
    emergencyContact: { name: "Grace Lovelace", phone: "+234 805 000 1111" },
  });
  expect(res.status).toBe(201);
  return res.body;
}

async function markPaid(reference: string) {
  const booking = await prisma.booking.findUnique({ where: { reference } });
  await prisma.payment.updateMany({
    where: { bookingId: booking!.id },
    data: { status: "PAID", paidAt: new Date(), providerReference: "TEST-REF-1" },
  });
}

describe("e-ticket content (spec §1-9)", () => {
  it("carries airline, passenger, booking, flight, baggage, breakdown, verification", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id);
    const t = booking.tickets[0];
    expect(t.airline.name).toBeTruthy();
    expect(t.airline.slogan).toBe("Fly Higher. Go Further.");
    expect(t.passenger.fullName).toBe("Ada Lovelace");
    expect(t.passenger.typeLabel).toBe("Adult");
    expect(t.passenger.passportNumberMasked).toMatch(/\*+678$/);
    expect(t.passenger.frequentFlyerNumber).toBe("SKY-FF-1");
    expect(t.booking.reference).toBe(booking.reference);
    expect(t.booking.channel).toBe("WEB_GUEST");
    expect(t.booking.emergencyContact.name).toBe("Grace Lovelace");
    expect(t.flight.originAirport.code).toBe("LOS");
    expect(t.flight.durationMinutes).toBe(60);
    expect(t.flight.direct).toBe(true);
    expect(t.flight.gate).toBeNull(); // TBA until check-in, never invented
    expect(t.baggage.summary).toMatch(/1 checked bag \(23kg each\) \+ 1 carry-on \(7kg\)/);
    expect(t.fareBreakdown.total).toBe(booking.totalAmount);
    expect(t.fareBreakdown.baseFare).toBe(booking.totalAmount); // zero-rate policy
    expect(t.verification.verificationId).toBeTruthy();
    expect(t.verification.qrPayload.split(".")).toHaveLength(3); // signed JWT, not plain text
    expect(t.travelInfo.checkInOpensAt).toBeTruthy();
    expect(t.refundConditions).toMatch(/refund/i);
  });

  it("snapshots env-configured taxes/service charge into the breakdown and total", async () => {
    process.env.FARE_TAX_PERCENT = "10";
    process.env.FARE_SERVICE_CHARGE = "1000";
    const flight = await createFlight();
    const booking = await book(flight.id, [{ firstName: "Ada", lastName: "Lovelace", type: "ADULT" }]);
    expect(booking.fareBreakdown).toMatchObject({
      baseFare: "50000.00", taxesAndCharges: "5000.00", serviceCharge: "1000.00", total: "56000.00",
    });
    expect(booking.totalAmount).toBe("56000.00");
  });
});

describe("secure PNR lookup", () => {
  it("reference alone and wrong surname leak nothing; PNR+surname works", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id);
    expect((await request(app).get(`/api/bookings/${booking.reference}`)).status).toBe(404);
    expect((await request(app).get(`/api/bookings/${booking.reference}?lastName=Wrong`)).status).toBe(404);
    expect((await request(app).get(`/api/bookings/${booking.reference}/tickets`)).status).toBe(404);
    const ok = await request(app).post("/api/bookings/lookup")
      .send({ reference: booking.reference, lastName: "lovelace" });
    expect(ok.status).toBe(200);
    expect(ok.body.reference).toBe(booking.reference);
    const bad = await request(app).post("/api/bookings/lookup")
      .send({ reference: booking.reference, lastName: "Hacker" });
    expect(bad.status).toBe(404);
  });
});

describe("staff ticket verification", () => {
  it("valid ticket verifies; cancelled and reissued copies fail", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id);
    await markPaid(booking.reference);
    const qr = booking.tickets[0].verification.qrPayload;

    const ok = await admin(request(app).post("/api/admin/tickets/verify")).send({ payload: qr });
    expect(ok.status).toBe(200);
    expect(ok.body.verified).toBe(true);
    expect(ok.body.validForTravel).toBe(true);

    // Reissue via modification: old QR must fail.
    const flight2 = await createFlight(4);
    const mod = await request(app).post(`/api/bookings/${booking.reference}/modify`)
      .send({ flightId: flight2.id });
    expect(mod.status).toBe(200);
    expect(mod.body.tickets[0].version).toBe(2);
    const stale = await admin(request(app).post("/api/admin/tickets/verify")).send({ payload: qr });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("TICKET_REISSUED");
    const fresh = await admin(request(app).post("/api/admin/tickets/verify"))
      .send({ payload: mod.body.tickets[0].verification.qrPayload });
    expect(fresh.status).toBe(200);

    // Cancellation voids: current QR must fail too.
    await request(app).post(`/api/bookings/${booking.reference}/cancel`).send({});
    const voided = await admin(request(app).post("/api/admin/tickets/verify"))
      .send({ payload: mod.body.tickets[0].verification.qrPayload });
    expect(voided.status).toBe(409);
    expect(voided.body.error.code).toBe("TICKET_VOID");
  });

  it("forged payload fails; anonymous cannot verify", async () => {
    const anon = await request(app).post("/api/admin/tickets/verify").send({ payload: "x" });
    expect(anon.status).toBe(401);
    const forged = await admin(request(app).post("/api/admin/tickets/verify")).send({ payload: "not-a-jwt" });
    expect(forged.status).toBe(400);
  });
});

describe("email + WhatsApp delivery", () => {
  it("records honest NOT_CONFIGURED per ticket when providers are unset", async () => {
    const flight = await createFlight();
    const booking = await book(flight.id);
    const rows = await prisma.notification.findMany({
      where: { bookingId: (await prisma.booking.findUnique({ where: { reference: booking.reference } }))!.id, ticketId: { not: null } },
    });
    // 2 tickets x (EMAIL + WHATSAPP)
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.status === "NOT_CONFIGURED")).toBe(true);
    expect(rows.filter((r) => r.channel === "WHATSAPP")[0].recipientPhone).toBe("2348031234567");
  });

  it("sends email with PDF attached and WhatsApp with PNR/link when configured; resend works", async () => {
    process.env.PUBLIC_API_URL = "https://api.example.test";
    const email = new MockEmailProvider();
    const wa = new MockWhatsAppProvider();
    setEmailProviderForTests(email);
    setWhatsAppProviderForTests(wa);
    const flight = await createFlight();
    const booking = await book(flight.id);

    expect(email.sent.filter((m) => m.subject.includes("e-ticket"))).toHaveLength(1);
    expect(email.sent.find((m) => m.subject.includes("e-ticket"))!.attachments?.[0].filename).toContain(booking.reference);
    expect(Buffer.from(email.sent.find((m) => m.subject.includes("e-ticket"))!.attachments![0].contentBase64, "base64").subarray(0, 4).toString()).toBe("%PDF");
    expect(email.sent.find((m) => m.subject.includes("e-ticket"))!.text).toContain("tickets/pdf?token=");
    expect(wa.sent).toHaveLength(1);
    expect(wa.sent[0].to).toBe("2348031234567");
    expect(wa.sent[0].reference).toBe(booking.reference);
    expect(wa.sent[0].ticketLink).toContain("tickets/pdf?token=");

    const resend = await request(app)
      .post(`/api/bookings/${booking.reference}/tickets/resend`)
      .send({ lastName: "Lovelace" });
    expect(resend.status).toBe(200);
    expect(email.sent.filter((m) => m.subject.includes("e-ticket"))).toHaveLength(2);
    expect(wa.sent).toHaveLength(2);
    expect(resend.body.deliveries.some((d: any) => d.channel === "WHATSAPP" && d.status === "SENT")).toBe(true);
  });

  it("secure download link serves the combined PDF and dies after reissue", async () => {
    process.env.PUBLIC_API_URL = "https://api.example.test";
    const email = new MockEmailProvider();
    setEmailProviderForTests(email);
    setWhatsAppProviderForTests(new MockWhatsAppProvider());
    const flight = await createFlight();
    const booking = await book(flight.id);
    const link = email.sent.find((m) => m.subject.includes("e-ticket"))!.text.match(/https:\/\/\S+/)![0];
    const path = new URL(link).pathname + new URL(link).search;
    const pdf = await request(app).get(path);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");

    const flight2 = await createFlight(5);
    await request(app).post(`/api/bookings/${booking.reference}/modify`).send({ flightId: flight2.id });
    expect((await request(app).get(path)).status).toBe(404);
  });

  it("normalizePhone handles Nigerian local and international forms", () => {
    expect(normalizePhone("0803 123 4567")).toBe("2348031234567");
    expect(normalizePhone("+234 803 123 4567")).toBe("2348031234567");
    expect(normalizePhone("0044 20 7946 0958")).toBe("442079460958");
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });
});

describe("boarding pass document", () => {
  it("check-in issues pass with group; PDF distinct; delivery recorded", async () => {
    const email = new MockEmailProvider();
    const wa = new MockWhatsAppProvider();
    setEmailProviderForTests(email);
    setWhatsAppProviderForTests(wa);
    const flight = await createFlight(1);
    const booking = await book(flight.id, [{ firstName: "Ada", lastName: "Lovelace", type: "ADULT" }]);
    await markPaid(booking.reference);
    const pid = booking.passengers[0].id;
    const ci = await request(app)
      .post(`/api/bookings/${booking.reference}/passengers/${pid}/check-in`).send({});
    expect(ci.status).toBe(201);
    expect(ci.body.boardingPass.boardingGroup).toBeTruthy();
    expect(ci.body.boardingPass.gate).toBeTruthy();

    const pdf = await request(app)
      .get(`/api/bookings/${booking.reference}/passengers/${pid}/boarding-pass/pdf?lastName=Lovelace`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");

    const rows = await prisma.notification.findMany({
      where: { event: "BOARDING_PASS_ISSUED", ticketId: { not: null } },
    });
    expect(rows.map((r) => r.channel).sort()).toEqual(["EMAIL", "WHATSAPP"]);
    expect(rows.every((r) => r.status === "SENT")).toBe(true);
  });
});
