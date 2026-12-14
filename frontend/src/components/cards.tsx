// Destination and offer cards with branded illustration imagery.
// Fares shown are live values passed in by the caller (search/board
// data); a card without a live fare says so instead of inventing one.
import Link from "next/link";
import { Airport, Flight, airportCity, formatDuration, formatMoney } from "../lib/api";
import { destinationImage } from "../lib/images";
import styles from "./cards.module.css";

export function DestinationCard({
  airport,
  fare,
  onSelect,
  href,
}: {
  airport: Airport;
  fare: { price: string; currency: string; fromCity: string } | null;
  onSelect?: () => void;
  href?: string;
}) {
  const img = destinationImage(airport.code, airport.city);
  return (
    <article className={styles.card}>
      {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
      <img className={styles.thumb} src={img.src} alt={img.alt} loading="lazy" width={800} height={500} decoding="async" />
      <div className={styles.body}>
        <span className={styles.eyebrow}>
          {airport.code} · {airport.country}
        </span>
        <h3>{airport.city}</h3>
        <span className={styles.sub}>{airport.name}</span>
        <div className={styles.foot}>
          {fare ? (
            <span>
              <span className={styles.from}>one-way from {fare.fromCity}</span>
              <span className={styles.amount}>{formatMoney(fare.price, fare.currency)}</span>
            </span>
          ) : (
            <span className={styles.from}>Search for live fares</span>
          )}
          {href ? (
            <Link className={styles.arrow} href={href} aria-label={`Flights to ${airport.city}`}>
              →
            </Link>
          ) : (
            <button
              type="button"
              className={styles.arrow}
              aria-label={`Book a flight to ${airport.city}`}
              onClick={onSelect}
            >
              →
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

export function OfferCard({
  offer,
  airports,
  category,
  onBook,
}: {
  offer: { origin: string; destination: string; flight: Flight };
  airports: Airport[];
  category: string;
  onBook: () => void;
}) {
  const destCity = airportCity(airports, offer.destination);
  const img = destinationImage(offer.destination, destCity);
  const badgeCls =
    offer.destination === "ACC" ? "badge-green" : offer.destination === "LOS" ? "badge-sky" : "badge-amber";
  return (
    <article className={styles.card}>
      {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
      <img className={styles.thumb} src={img.src} alt={img.alt} loading="lazy" width={800} height={500} decoding="async" />
      <div className={styles.body}>
        <span className={`badge ${badgeCls} ${styles.badgeStart}`}>{category}</span>
        <h3>
          {airportCity(airports, offer.origin)} → {destCity}
        </h3>
        <span className={styles.sub}>
          {airports.find((a) => a.code === offer.destination)?.name ?? offer.destination} ·{" "}
          {formatDuration(offer.flight.durationMinutes)} · {offer.flight.flightNumber}
        </span>
        <div className={styles.foot}>
          <span>
            <span className={styles.from}>one-way from</span>
            <span className={styles.amount}>{formatMoney(offer.flight.price, offer.flight.currency)}</span>
          </span>
          <button
            type="button"
            className={styles.arrow}
            aria-label={`Book ${offer.origin} to ${offer.destination}`}
            onClick={onBook}
          >
            →
          </button>
        </div>
      </div>
    </article>
  );
}
