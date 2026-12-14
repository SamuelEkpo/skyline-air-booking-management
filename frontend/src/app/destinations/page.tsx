"use client";

// Phase 4 — destinations index. Airports come from GET /api/airports;
// "from" fares are the cheapest seats into each city on today's live
// operations board. A city with no flight today says so — no fare is
// invented.
import { useEffect, useState } from "react";
import { DestinationCard } from "../../components/cards";
import { FlightBoard, fetchBoard } from "../../components/live";
import {
  Airport,
  FALLBACK_AIRPORTS,
  airportCity,
  fetchAirports,
} from "../../lib/api";
import { HERO_IMAGE } from "../../lib/images";
import styles from "../pages.module.css";

export default function DestinationsPage() {
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  const [board, setBoard] = useState<FlightBoard | null>(null);
  const [boardLoaded, setBoardLoaded] = useState(false);

  useEffect(() => {
    fetchAirports().then(setAirports);
    fetchBoard()
      .then(setBoard)
      .catch(() => setBoard(null))
      .finally(() => setBoardLoaded(true));
  }, []);

  function fareInto(code: string): { price: string; currency: string; fromCity: string } | null {
    const flights = (board?.departures ?? [])
      .filter((f) => f.destination === code)
      .sort((a, b) => Number(a.price) - Number(b.price));
    const best = flights[0];
    return best
      ? { price: best.price, currency: best.currency, fromCity: airportCity(airports, best.origin) }
      : null;
  }

  return (
    <main className="container" id="main">
      <section className={styles.hero}>
        {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
        <img className={styles.heroImg} src={HERO_IMAGE.src} alt={HERO_IMAGE.alt} width={1600} height={900} decoding="async" />
        <div className={styles.heroCopy}>
          <span className={styles.eyebrow}>Where we fly</span>
          <h1 className="display">
            Nigeria&apos;s wings, <span>the world&apos;s sky.</span>
          </h1>
          <p>
            {airports.length} destinations across Nigeria, West Africa and beyond. Fares below are the
            cheapest seats into each city on today&apos;s live schedule — search your dates for exact
            prices.
          </p>
        </div>
      </section>

      {boardLoaded && !board && (
        <div className="notice notice-amber">
          Live fares couldn&apos;t be loaded just now — destinations are listed below and search still
          shows exact prices for your dates.
        </div>
      )}

      <div className={styles.grid}>
        {airports.map((a) => (
          <DestinationCard
            key={a.code}
            airport={a}
            fare={fareInto(a.code)}
            href={`/destinations/${a.code.toLowerCase()}`}
          />
        ))}
      </div>
      <p className="muted-note">
        Destination artwork is branded illustration, not operational photography.
      </p>
    </main>
  );
}
