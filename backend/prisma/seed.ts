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

// Phase 3 — the airport directory as data (Module H). Same 11 airports
// the API previously served from a hard-coded constant.
const AIRPORTS = [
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

// Approximate great-circle distances (km) for the seeded routes —
// sample network data, like the flights themselves.
const ROUTE_DISTANCE_KM: Record<string, number> = {
  "LOS-ABV": 450, "ABV-LOS": 450, "LOS-PHC": 435, "PHC-LOS": 435,
  "LOS-KAN": 830, "KAN-LOS": 830, "ABV-KAN": 345, "LOS-ENU": 390,
  "ENU-LOS": 390, "LOS-ACC": 400, "ACC-LOS": 400, "LOS-LHR": 5005,
  "LHR-LOS": 5005, "ABV-LHR": 4810, "LOS-DXB": 6050, "LOS-JFK": 8440,
  "LOS-ATL": 9070, "LOS-JNB": 4490,
};

async function main() {
  await prisma.seatReservation.deleteMany();
  await prisma.bookingPassenger.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.crewAssignment.deleteMany();
  await prisma.flight.deleteMany();
  await prisma.aircraftMaintenanceRecord.deleteMany();
  await prisma.aircraft.deleteMany();
  await prisma.route.deleteMany();
  await prisma.airport.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.user.deleteMany();

  // Airports + routes (Phase 3, Module H).
  for (const a of AIRPORTS) {
    await prisma.airport.create({ data: a });
  }
  const routeIdByPair = new Map<string, string>();
  for (const leg of LEGS) {
    const key = `${leg.origin}-${leg.destination}`;
    const origin = AIRPORTS.find((a) => a.code === leg.origin)!;
    const destination = AIRPORTS.find((a) => a.code === leg.destination)!;
    const route = await prisma.route.create({
      data: {
        originCode: leg.origin,
        destinationCode: leg.destination,
        distanceKm: ROUTE_DISTANCE_KM[key] ?? null,
        estimatedDurationMinutes: leg.times[0].durationMin,
        isInternational: origin.country !== destination.country,
      },
    });
    routeIdByPair.set(key, route.id);
  }

  // Fleet (Phase 3, Module G): airframes are created on demand per
  // aircraft type and assigned greedily to flights whose times do not
  // overlap the airframe's previous assignment, mirroring the conflict
  // rule the API enforces. Sample registrations are invented.
  const fleetByModel = new Map<string, { id: string; busyUntil: number }[]>();
  let regSeq = 0;
  async function assignAircraft(modelName: string, seats: number, dep: Date, arr: Date): Promise<string | null> {
    const pool = fleetByModel.get(modelName) ?? [];
    const free = pool.find((a) => a.busyUntil <= dep.getTime());
    if (free) {
      free.busyUntil = arr.getTime();
      return free.id;
    }
    if (pool.length >= 6) return null;
    regSeq += 1;
    const [manufacturer, ...rest] = modelName.split(" ");
    const category = ["A330-300", "787-9"].includes(rest.join(" "))
      ? "WIDE_BODY"
      : modelName.startsWith("Embraer")
        ? "REGIONAL"
        : "NARROW_BODY";
    const aircraft = await prisma.aircraft.create({
      data: {
        registration: `5N-SK${String(regSeq).padStart(2, "0")}`,
        manufacturer,
        model: rest.join(" "),
        category,
        totalSeats: seats,
        cabinConfig: null,
        status: "IN_SERVICE",
      },
    });
    pool.push({ id: aircraft.id, busyUntil: arr.getTime() });
    fleetByModel.set(modelName, pool);
    return aircraft.id;
  }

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
        const aircraftId = await assignAircraft(leg.aircraft, leg.seats, dep, arr);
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
            totalSeats: leg.seats,
            availableSeats: leg.seats,
            status: "SCHEDULED",
            aircraftId,
            routeId: routeIdByPair.get(`${leg.origin}-${leg.destination}`) ?? null,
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

  // Phase 4: samples carry a fare class (multipliers mirror
  // backend/src/reservations.ts FARE_CLASS_MULTIPLIERS) and named
  // travellers (BookingPassenger rows). Companion names are invented
  // sample travellers, like everything else in this seed.
  const CLASS_MULTIPLIER: Record<string, number> = { ECONOMY: 1, PREMIUM_ECONOMY: 1.4, BUSINESS: 2.2, FIRST: 3.5 };
  const COMPANIONS = [
    { firstName: "Mariam", lastName: "Sule" },
    { firstName: "Peter", lastName: "Obi" },
    { firstName: "Grace", lastName: "Danladi" },
    { firstName: "Yusuf", lastName: "Aliyu" },
  ];
  let companionSeq = 0;

  const samples: { flight: ReturnType<typeof pick>; user: number; seats: number; status: "CONFIRMED" | "CANCELLED" | "PENDING"; ref: string; fareClass?: "ECONOMY" | "PREMIUM_ECONOMY" | "BUSINESS" | "FIRST" }[] = [
    { flight: pick("LOS", "ABV", 7, 6), user: 0, seats: 2, status: "CONFIRMED", ref: "SKY-DEMO01" },
    { flight: pick("LOS", "ABV", 7, 10), user: 1, seats: 1, status: "CONFIRMED", ref: "SKY-DEMO02" },
    { flight: pick("LOS", "ABV", 3, 13), user: 2, seats: 3, status: "CONFIRMED", ref: "SKY-DEMO03" },
    { flight: pick("ABV", "LOS", 9, 11), user: 0, seats: 2, status: "CONFIRMED", ref: "SKY-DEMO04" },
    { flight: pick("LOS", "PHC", 5, 9), user: 3, seats: 1, status: "CONFIRMED", ref: "SKY-DEMO05" },
    { flight: pick("LOS", "ACC", 4, 9), user: 5, seats: 2, status: "CONFIRMED", ref: "SKY-DEMO06" },
    { flight: pick("LOS", "LHR", 5, 23), user: 6, seats: 2, status: "CONFIRMED", ref: "SKY-DEMO07", fareClass: "BUSINESS" },
    { flight: pick("LOS", "KAN", 6, 8), user: 7, seats: 1, status: "CONFIRMED", ref: "SKY-DEMO08" },
    { flight: pick("LOS", "ABV", 2, 18), user: 4, seats: 1, status: "CANCELLED", ref: "SKY-DEMO09" },
    { flight: pick("ABV", "KAN", 8, 7), user: 2, seats: 2, status: "PENDING", ref: "SKY-DEMO10" },
  ];

  for (const s of samples) {
    const fareClass = s.fareClass ?? "ECONOMY";
    const adultFare = Math.round(Number(s.flight.price) * (CLASS_MULTIPLIER[fareClass] ?? 1) * 100) / 100;
    const booking = await prisma.booking.create({
      data: {
        reference: s.ref,
        userId: users[s.user].id,
        flightId: s.flight.id,
        seats: s.seats,
        totalAmount: adultFare * s.seats,
        currency: s.flight.currency,
        status: s.status,
        fareClass,
      },
    });
    // Travellers: the lead is the booking's user; extra seats get
    // sample companions. DEMO01's travellers hold picked seats (with
    // SeatReservations) to demonstrate booking-time seat selection —
    // seats 9D/9E sit in the ECONOMY zone of a 160-seat cabin
    // (layout in backend/src/reservations.ts).
    const lead = users[s.user];
    const travellerRows: { firstName: string; lastName: string; seat: string | null }[] = [
      { firstName: lead.firstName, lastName: lead.lastName, seat: null },
    ];
    for (let i = 1; i < s.seats; i++) {
      const c = COMPANIONS[companionSeq++ % COMPANIONS.length];
      travellerRows.push({ firstName: c.firstName, lastName: c.lastName, seat: null });
    }
    if (s.ref === "SKY-DEMO01") {
      travellerRows[0].seat = "9D";
      if (travellerRows[1]) travellerRows[1].seat = "9E";
    }
    for (const t of travellerRows) {
      const bp = await prisma.bookingPassenger.create({
        data: {
          bookingId: booking.id,
          firstName: t.firstName,
          lastName: t.lastName,
          type: "ADULT",
          fareClass,
          fareAmount: adultFare,
          seat: s.status === "CANCELLED" ? null : t.seat,
        },
      });
      if (t.seat && s.status !== "CANCELLED") {
        await prisma.seatReservation.create({
          data: { flightId: s.flight.id, seat: t.seat, bookingId: booking.id, bookingPassengerId: bp.id },
        });
      }
    }
    // Payment STUB record — no provider, no money collected (see app.ts).
    await prisma.payment.create({
      data: {
        bookingId: booking.id,
        amount: adultFare * s.seats,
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

  // One sample maintenance record (Module G) so the fleet view has a
  // real next-due item: a scheduled inspection 30 days out on the first
  // airframe. Clearly sample data, like everything else in this seed.
  const firstAircraft = await prisma.aircraft.findFirst({ orderBy: { registration: "asc" } });
  if (firstAircraft) {
    await prisma.aircraftMaintenanceRecord.create({
      data: {
        aircraftId: firstAircraft.id,
        title: "Scheduled C-check inspection (sample record)",
        kind: "INSPECTION",
        dueAt: at(30, 9, 0),
        notes: "Sample maintenance record created by the seed.",
      },
    });
  }

  const aircraftCount = await prisma.aircraft.count();
  console.log(`Seeded ${created} sample flights, ${AIRPORTS.length} airports, ${routeIdByPair.size} routes, ${aircraftCount} aircraft, ${users.length} sample passengers and ${samples.length} sample bookings.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
