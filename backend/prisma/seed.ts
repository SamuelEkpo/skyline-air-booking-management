import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// SAMPLE DATA ONLY — invented sample flights, passengers and bookings for
// local development/testing and for the admin dashboard to display.
// Dates are generated relative to "now" so search results are always in
// the future whenever the seed is run.
function at(daysFromNow: number, hour: number, minute: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, minute, 0, 0);
  return d;
}

type Leg = {
  origin: string;
  destination: string;
  days: number[] | "daily"; // day offsets from today; "daily" = 1..14
  times: { dep: [number, number]; durationMin: number }[];
  aircraft: string;
  seats: number;
  basePrice: number;
  currency?: string;
  airline?: string;
};

const DAILY = "daily" as const;

// Skyline Air network: Nigerian domestic trunk + regional/international.
// Partner names are invented sample carriers for codeshare variety.
const LEGS: Leg[] = [
  // Domestic trunk — Lagos <-> Abuja, four times a day
  { origin: "LOS", destination: "ABV", days: DAILY, aircraft: "Boeing 737-800", seats: 160, basePrice: 45000, times: [
    { dep: [6, 45], durationMin: 70 }, { dep: [10, 30], durationMin: 70 },
    { dep: [13, 15], durationMin: 70 }, { dep: [18, 20], durationMin: 70 } ] },
  { origin: "ABV", destination: "LOS", days: DAILY, aircraft: "Boeing 737-800", seats: 160, basePrice: 47000, times: [
    { dep: [7, 15], durationMin: 70 }, { dep: [11, 0], durationMin: 70 },
    { dep: [15, 40], durationMin: 70 }, { dep: [19, 30], durationMin: 70 } ] },
  // Lagos <-> Port Harcourt
  { origin: "LOS", destination: "PHC", days: DAILY, aircraft: "Embraer E195-E2", seats: 120, basePrice: 48000, times: [
    { dep: [9, 0], durationMin: 65 }, { dep: [16, 10], durationMin: 65 } ] },
  { origin: "PHC", destination: "LOS", days: DAILY, aircraft: "Embraer E195-E2", seats: 120, basePrice: 48000, times: [
    { dep: [10, 45], durationMin: 65 }, { dep: [17, 55], durationMin: 65 } ] },
  // Lagos <-> Kano, Abuja -> Kano
  { origin: "LOS", destination: "KAN", days: DAILY, aircraft: "Boeing 737-700", seats: 140, basePrice: 55000, times: [
    { dep: [8, 10], durationMin: 110 } ] },
  { origin: "KAN", destination: "LOS", days: DAILY, aircraft: "Boeing 737-700", seats: 140, basePrice: 55000, times: [
    { dep: [11, 20], durationMin: 110 } ] },
  { origin: "ABV", destination: "KAN", days: DAILY, aircraft: "Embraer E195-E2", seats: 120, basePrice: 39000, times: [
    { dep: [7, 45], durationMin: 65 }, { dep: [14, 20], durationMin: 65 } ] },
  // Lagos <-> Enugu
  { origin: "LOS", destination: "ENU", days: [1, 3, 5, 7, 8, 10, 12, 14], aircraft: "Embraer E195-E2", seats: 120, basePrice: 52000, times: [
    { dep: [12, 30], durationMin: 60 } ] },
  { origin: "ENU", destination: "LOS", days: [1, 3, 5, 7, 8, 10, 12, 14], aircraft: "Embraer E195-E2", seats: 120, basePrice: 52000, times: [
    { dep: [14, 15], durationMin: 60 } ] },
  // Regional — Lagos <-> Accra (one codeshare-operated rotation)
  { origin: "LOS", destination: "ACC", days: DAILY, aircraft: "Airbus A321neo", seats: 194, basePrice: 120000, times: [
    { dep: [9, 40], durationMin: 60 }, { dep: [20, 5], durationMin: 60 } ] },
  { origin: "ACC", destination: "LOS", days: DAILY, aircraft: "Airbus A321neo", seats: 194, basePrice: 118000, airline: "Atlantic Connect (codeshare)", times: [
    { dep: [11, 30], durationMin: 60 } ] },
  // International — long haul, a few times a week
  { origin: "LOS", destination: "LHR", days: [2, 5, 9, 12], aircraft: "Airbus A330-300", seats: 290, basePrice: 850000, times: [
    { dep: [23, 10], durationMin: 395 } ] },
  { origin: "LHR", destination: "LOS", days: [3, 6, 10, 13], aircraft: "Airbus A330-300", seats: 290, basePrice: 840000, times: [
    { dep: [11, 45], durationMin: 385 } ] },
  { origin: "ABV", destination: "LHR", days: [3, 10], aircraft: "Boeing 787-9", seats: 290, basePrice: 890000, times: [
    { dep: [22, 30], durationMin: 375 } ] },
  { origin: "LOS", destination: "DXB", days: [3, 6, 10, 13], aircraft: "Boeing 787-9", seats: 290, basePrice: 780000, times: [
    { dep: [14, 35], durationMin: 445 } ] },
  { origin: "LOS", destination: "JFK", days: [4, 11], aircraft: "Airbus A330-300", seats: 290, basePrice: 1250000, times: [
    { dep: [10, 15], durationMin: 675 } ] },
  { origin: "LOS", destination: "ATL", days: [5, 12], aircraft: "Boeing 787-9", seats: 290, basePrice: 1180000, times: [
    { dep: [9, 25], durationMin: 720 } ] },
  { origin: "LOS", destination: "JNB", days: [2, 6, 9, 13], aircraft: "Airbus A330-300", seats: 290, basePrice: 620000, times: [
    { dep: [21, 50], durationMin: 345 } ] },
];

async function main() {
  await prisma.booking.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.flight.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();

  let flightNo = 100;
  let created = 0;
  const allFlights: { id: string; origin: string; destination: string; day: number; hour: number; price: number; currency: string }[] = [];

  for (const leg of LEGS) {
    const days = leg.days === "daily" ? Array.from({ length: 14 }, (_, i) => i + 1) : leg.days;
    for (const day of days) {
      for (let i = 0; i < leg.times.length; i++) {
        const t = leg.times[i];
        const dep = at(day, t.dep[0], t.dep[1]);
        const arr = new Date(dep.getTime() + t.durationMin * 60000);
        const price = leg.basePrice + (i % 3) * 4000 + (day % 4) * 1500;
        const f = await prisma.flight.create({
          data: {
            flightNumber: `SA${flightNo}`,
            airline: leg.airline ?? "Skyline Air",
            origin: leg.origin,
            destination: leg.destination,
            departureAt: dep,
            arrivalAt: arr,
            price,
            currency: leg.currency ?? "NGN",
            // No aircraft column in this build's schema: the API derives
            // the aircraft type from the route (see aircraftFor in app.ts),
            // using the same assignments as `aircraft` on each leg above.
            totalSeats: leg.seats,
            availableSeats: leg.seats,
            status: "SCHEDULED",
          },
        });
        flightNo += 2;
        created++;
        allFlights.push({ id: f.id, origin: leg.origin, destination: leg.destination, day, hour: t.dep[0], price, currency: f.currency });
      }
    }
  }

  // --- Sample people -------------------------------------------------------
  // First staff fixture (roadmap §4.3 step 2): the sample operations
  // user is a staff account (legacy ADMIN role = ADMINISTRATOR) with an
  // Employee profile. It has no password in the seed — an administrator
  // sets one via PATCH /api/admin/employees/:id before it can sign in.
  const opsUser = await prisma.user.create({
    data: { firstName: "Ops", lastName: "Manager", email: "ops@skylineair.example", role: "ADMIN" },
  });
  await prisma.employee.create({
    data: {
      userId: opsUser.id,
      employeeId: "EMP-000001",
      department: "Flight Operations",
      position: "Operations Manager",
      category: "FLIGHT_OPERATIONS",
      status: "ACTIVE",
    },
  });
  const passengers = [
    { firstName: "Adaeze", lastName: "Okonkwo", email: "adaeze@example.com" },
    { firstName: "Tunde", lastName: "Bakare", email: "tunde@example.com" },
    { firstName: "Funke", lastName: "Adeyemi", email: "funke@example.com" },
    { firstName: "Chinedu", lastName: "Eze", email: "chinedu@example.com" },
    { firstName: "Amina", lastName: "Bello", email: "amina@example.com" },
    { firstName: "Kwame", lastName: "Mensah", email: "kwame@example.com" },
    { firstName: "Sarah", lastName: "Osei", email: "sarah@example.com" },
    { firstName: "Ibrahim", lastName: "Sule", email: "ibrahim@example.com" },
  ];
  const users = [];
  for (const p of passengers) users.push(await prisma.user.create({ data: p }));

  // --- Sample bookings so the dashboard shows a living system --------------
  function pick(origin: string, destination: string, day: number, hour?: number) {
    const f = allFlights.find(
      (x) => x.origin === origin && x.destination === destination && x.day === day && (hour === undefined || x.hour === hour),
    );
    if (!f) throw new Error(`seed: no flight ${origin}->${destination} day ${day}`);
    return f;
  }

  const samples: { flight: ReturnType<typeof pick>; user: number; seats: number; status: string; ref: string }[] = [
    { flight: pick("LOS", "ABV", 7, 6), user: 0, seats: 2, status: "CONFIRMED", ref: "SKY-DEMO01" },
    { flight: pick("LOS", "ABV", 7, 10), user: 1, seats: 1, status: "CONFIRMED", ref: "SKY-DEMO02" },
    { flight: pick("LOS", "ABV", 3, 13), user: 2, seats: 3, status: "CONFIRMED", ref: "SKY-DEMO03" },
    { flight: pick("ABV", "LOS", 9, 11), user: 0, seats: 2, status: "CONFIRMED", ref: "SKY-DEMO04" },
    { flight: pick("LOS", "PHC", 5, 9), user: 3, seats: 1, status: "CONFIRMED", ref: "SKY-DEMO05" },
    { flight: pick("LOS", "ACC", 4, 9), user: 5, seats: 2, status: "CONFIRMED", ref: "SKY-DEMO06" },
    { flight: pick("LOS", "LHR", 5, 23), user: 6, seats: 2, status: "CONFIRMED", ref: "SKY-DEMO07" },
    { flight: pick("LOS", "KAN", 6, 8), user: 7, seats: 1, status: "CONFIRMED", ref: "SKY-DEMO08" },
    { flight: pick("LOS", "ABV", 2, 18), user: 4, seats: 1, status: "CANCELLED", ref: "SKY-DEMO09" },
    { flight: pick("ABV", "KAN", 8, 7), user: 2, seats: 2, status: "PENDING", ref: "SKY-DEMO10" },
  ];

  for (const s of samples) {
    const booking = await prisma.booking.create({
      data: {
        reference: s.ref,
        userId: users[s.user].id,
        flightId: s.flight.id,
        seats: s.seats,
        totalAmount: s.flight.price * s.seats,
        currency: s.flight.currency,
        status: s.status,
      },
    });
    // Payment STUB record — no provider, no money collected (see app.ts).
    await prisma.payment.create({
      data: {
        bookingId: booking.id,
        amount: s.flight.price * s.seats,
        currency: s.flight.currency,
        status: s.status === "CANCELLED" ? "CANCELLED" : "PENDING",
        provider: "STUB",
      },
    });
    if (s.status !== "CANCELLED") {
      await prisma.flight.update({
        where: { id: s.flight.id },
        data: { availableSeats: { decrement: s.seats } },
      });
    }
  }

  console.log(`Seeded ${created} sample flights, ${users.length} sample passengers and ${samples.length} sample bookings.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
