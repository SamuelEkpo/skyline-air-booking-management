import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// SAMPLE DATA ONLY — invented sample flights for local development/testing.
// Dates are generated relative to "now" so search results are always in
// the future whenever the seed is run.
function at(daysFromNow: number, hour: number, minute: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, minute, 0, 0);
  return d;
}

async function main() {
  await prisma.booking.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.flight.deleteMany();
  await prisma.user.deleteMany();

  const flights = [
    { flightNumber: "SA100", origin: "LOS", destination: "ABV", dep: at(7, 8, 30), arr: at(7, 9, 40), price: 45000 },
    { flightNumber: "SA102", origin: "LOS", destination: "ABV", dep: at(7, 13, 15), arr: at(7, 14, 25), price: 52000 },
    { flightNumber: "SA101", origin: "ABV", destination: "LOS", dep: at(9, 10, 0), arr: at(9, 11, 10), price: 47000 },
    { flightNumber: "SA200", origin: "LOS", destination: "PHC", dep: at(7, 9, 0), arr: at(7, 10, 5), price: 48000 },
    { flightNumber: "SA300", origin: "ABV", destination: "KAN", dep: at(8, 7, 45), arr: at(8, 8, 50), price: 39000 },
    { flightNumber: "SA400", origin: "LOS", destination: "ABV", dep: at(7, 18, 20), arr: at(7, 19, 30), price: 61000 },
  ];

  for (const f of flights) {
    await prisma.flight.create({
      data: {
        flightNumber: f.flightNumber,
        airline: "Skyline Air",
        origin: f.origin,
        destination: f.destination,
        departureAt: f.dep,
        arrivalAt: f.arr,
        price: f.price,
        currency: "NGN",
        totalSeats: 120,
        availableSeats: 120,
        status: "SCHEDULED",
      },
    });
  }

  console.log(`Seeded ${flights.length} sample flights.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
