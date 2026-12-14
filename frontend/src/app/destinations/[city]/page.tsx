"use client";

// Phase 4 — one destination. The airport record comes from
// GET /api/airports; today's flights/fares come from the live
// operations board. If nothing flies there today, the page says so
// and links into search instead of inventing a schedule.
import { use, useEffect, useState } from "react";
import Link from "next/link";
import { FlightBoard, fetchBoard } from "../../../components/live";
import {
  Airport,
  FALLBACK_AIRPORTS,
  Flight,
  airportCity,
  datePlus,
  fetchAirports,
  formatDuration,
  formatMoney,
  formatTime,
} from "../../../lib/api";
import { destinationImage } from "../../../lib/images";
import { searchHref } from "../../../lib/booking-flow";
import styles from "../../pages.module.css";

export default function DestinationPage({ params }: { params: Promise<{ city: string }> }) {
  const { city } = use(params);
  const code = city.toUpperCase();
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  const [board, setBoard] = useState<FlightBoard | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetchAirports().then(setAirports);
    fetchBoard()
      .then(setBoard)
      .catch(() => setBoard(null))
      .finally(() => setLoaded(true));
  }, []);

  const airport = airports.find((a) => a.code === code);
  const inbound = (board?.departures ?? []).filter((f) => f.destination === code);
  const outbound = (board?.arrivals ?? []).filter((f) => f.origin === code);
  // Cheapest fare per route into this city, from today's board.
  const routeMap = new Map<string, Flight>();
  for (const f of inbound) {
    const cur = routeMap.get(f.origin);
    if (!cur || Number(f.price) < Number(cur.price)) routeMap.set(f.origin, f);
  }
  const routesIn = [...routeMap.values()].sort((a, b) => Number(a.price) - Number(b.price));
  const defaultOrigin = code === "LOS" ? "ABV" : "LOS";

  if (!airport) {
    return (
      <main className="container" id="main">
        <h1 className="page-title">Destination not found</h1>
        <div className="empty-state">
          We don&apos;t serve “{code}” yet. <Link href="/destinations">See everywhere we fly</Link>.
        </div>
      </main>
    );
  }

  const img = destinationImage(airport.code, airport.city);
  return (
    <main className="container" id="main">
      <section className={styles.hero}>
        {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
        <img className={styles.heroImg} src={img.src} alt={img.alt} width={1600} height={900} decoding="async" />
        <div className={styles.heroCopy}>
          <span className={styles.eyebrow}>
            {airport.code} · {airport.country}
          </span>
          <h1 className="display">
            Fly to <span>{airport.city}</span>
          </h1>
          <p>
            {airport.name} ({airport.code}). Search live fares, pick your seat and check in online —
            booking takes a couple of minutes, no account needed.
          </p>
          <div className={styles.ctaRow}>
            <Link
              className="btn btn-gold btn-auto"
              href={searchHref({
                origin: defaultOrigin,
                destination: code,
                date: datePlus(7),
                returnDate: datePlus(9),
                tripType: "ONE_WAY",
                passengers: 1,
              })}
            >
              Search flights to {airport.city} →
            </Link>
            <Link className="btn btn-ghost btn-auto" href="/destinations">
              All destinations
            </Link>
          </div>
        </div>
      </section>

      <section className={styles.section}>
        <span className="label">Live from today&apos;s schedule</span>
        <h2 className="display">Routes into {airport.city}</h2>
        {!loaded && (
          <div className="skeleton-stack" aria-label="Loading today's flights">
            <div className="skeleton" />
          </div>
        )}
        {loaded && routesIn.length === 0 && (
          <div className="empty-state">
            No flights into {airport.city} on today&apos;s schedule
            {board ? "" : " (live schedule unavailable just now)"}. Schedules change by date —{" "}
            <Link
              href={searchHref({
                origin: defaultOrigin,
                destination: code,
                date: datePlus(7),
                returnDate: datePlus(9),
                tripType: "ONE_WAY",
                passengers: 1,
              })}
            >
              search your dates
            </Link>{" "}
            for live fares.
          </div>
        )}
        <div className={styles.routeList}>
          {routesIn.map((f) => (
            <div key={f.id} className={styles.routeRow}>
              <span>
                <strong>
                  {airportCity(airports, f.origin)} ({f.origin}) → {airport.city} ({code})
                </strong>
                <span className={styles.routeMeta}>
                  {" "}
                  · {f.flightNumber} · departs {formatTime(f.departureAt)} ·{" "}
                  {formatDuration(f.durationMinutes)}
                  {f.aircraft ? ` · ${f.aircraft}` : ""}
                </span>
              </span>
              <span>
                <span className={styles.fare}>{formatMoney(f.price, f.currency)}</span>{" "}
                <Link
                  className="btn btn-primary btn-sm"
                  href={searchHref({
                    origin: f.origin,
                    destination: code,
                    date: datePlus(0),
                    returnDate: datePlus(2),
                    tripType: "ONE_WAY",
                    passengers: 1,
                  })}
                >
                  Book
                </Link>
              </span>
            </div>
          ))}
        </div>
        {loaded && outbound.length > 0 && (
          <p className="muted-note">
            {outbound.length} departure{outbound.length === 1 ? "" : "s"} from {airport.city} on
            today&apos;s schedule.
          </p>
        )}
      </section>

      <section className={styles.section}>
        <span className="label">Good to know</span>
        <h2 className="display">Before you fly</h2>
        <div className={styles.factGrid}>
          <article className={styles.fact}>
            <h3>Check in online</h3>
            <p>
              Online check-in opens 48 hours before departure and closes 60 minutes before. Your boarding
              pass carries a QR code for the gate.
            </p>
          </article>
          <article className={styles.fact}>
            <h3>Baggage included</h3>
            <p>
              Economy includes 1 checked bag (23 kg) + 1 carry-on (7 kg); higher cabins include more. Your
              exact allowance is printed on your e-ticket.
            </p>
          </article>
          <article className={styles.fact}>
            <h3>Manage anytime</h3>
            <p>
              Retrieve your booking with its reference to change flight or class, check in, or cancel —
              no account required.
            </p>
          </article>
        </div>
        <p className="muted-note">Destination artwork is branded illustration, not operational photography.</p>
      </section>
    </main>
  );
}
