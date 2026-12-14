// One flight result card with side-by-side cabin-class comparison
// (Phase 3). Presentation only: selection is the caller's handler.
// Prices/availability come from the flight's server fareClasses;
// where the server did not compute them, only the base fare shows.
import {
  Airport,
  FARE_CLASSES,
  FareClass,
  Flight,
  airportCity,
  formatDate,
  formatDuration,
  formatMoney,
  formatTime,
} from "../lib/api";
import { CABIN_BAGGAGE } from "../lib/booking-flow";
import styles from "./FareCard.module.css";

export default function FareCard({
  flight,
  airports,
  selected,
  onSelect,
  passengers = 1,
  selectedClass,
  onSelectClass,
}: {
  flight: Flight;
  airports: Airport[];
  selected: boolean;
  onSelect: () => void;
  passengers?: number;
  selectedClass?: FareClass;
  onSelectClass?: (fareClass: FareClass) => void;
}) {
  const low = flight.availableSeats <= 12;
  return (
    <article className={`flight-card${selected ? " selected" : ""} ${styles.card}`}>
      <div className={styles.main}>
        <div>
          <div className="flight-main">
            <div className="time-block">
              <div className="time">{formatTime(flight.departureAt)}</div>
              <div className="code">{flight.origin}</div>
              <div className="city">{airportCity(airports, flight.origin)}</div>
            </div>
            <div className="flight-path">
              {formatDuration(flight.durationMinutes)}
              <div className="line" />
              Non-stop
            </div>
            <div className="time-block">
              <div className="time">{formatTime(flight.arrivalAt)}</div>
              <div className="code">{flight.destination}</div>
              <div className="city">{airportCity(airports, flight.destination)}</div>
            </div>
          </div>
          <div className="flight-meta flight-meta-spaced">
            <span>
              {flight.airline} · {flight.flightNumber}
            </span>
            {flight.aircraft && <span>{flight.aircraft}</span>}
            <span>{formatDate(flight.departureAt)}</span>
            <span className={`badge ${low ? "badge-amber" : "badge-green"}`}>
              {flight.availableSeats} seats left
            </span>
          </div>
        </div>
        <div className="flight-side">
          <div className="price">
            {formatMoney(flight.price, flight.currency)}
            <small>per passenger · Economy</small>
            {passengers > 1 && (
              <small>
                {formatMoney(Number(flight.price) * passengers, flight.currency)} total for {passengers} in
                Economy
              </small>
            )}
          </div>
          {!onSelectClass && (
            <button type="button" className="btn btn-gold btn-sm" onClick={onSelect}>
              {selected ? "Selected ✓" : "Select flight"}
            </button>
          )}
        </div>
      </div>

      {onSelectClass && flight.fareClasses && (
        <div className={styles.classes} role="group" aria-label={`Cabin classes on ${flight.flightNumber}`}>
          {FARE_CLASSES.map((c) => {
            const info = flight.fareClasses?.find((x) => x.fareClass === c.value);
            if (!info) return null;
            const soldOut = info.available < passengers;
            const isPicked = selected && selectedClass === c.value;
            return (
              <button
                key={c.value}
                type="button"
                className={`${styles.classBtn}${isPicked ? ` ${styles.picked}` : ""}`}
                disabled={soldOut}
                aria-pressed={isPicked}
                onClick={() => onSelectClass(c.value)}
              >
                <span className={styles.className}>{c.label}</span>
                <span className={styles.classPrice}>{formatMoney(info.price, flight.currency)}</span>
                <span className={styles.classSub}>per adult</span>
                {passengers > 1 && (
                  <span className={styles.classTotal}>
                    {formatMoney(Number(info.price) * passengers, flight.currency)} for {passengers}
                  </span>
                )}
                <span className={styles.classSub}>{CABIN_BAGGAGE[c.value]}</span>
                <span className={soldOut ? styles.soldOut : styles.left}>
                  {soldOut ? "Sold out" : `${info.available} left`}
                </span>
                <span className={styles.classCta}>{isPicked ? "Selected ✓" : "Select"}</span>
              </button>
            );
          })}
        </div>
      )}
      {onSelectClass && !flight.fareClasses && (
        <div className={styles.classes}>
          <button
            type="button"
            className={`${styles.classBtn}${selected ? ` ${styles.picked}` : ""}`}
            aria-pressed={selected}
            onClick={onSelect}
          >
            <span className={styles.className}>Economy</span>
            <span className={styles.classPrice}>{formatMoney(flight.price, flight.currency)}</span>
            <span className={styles.classSub}>per passenger</span>
            <span className={styles.classCta}>{selected ? "Selected ✓" : "Select"}</span>
          </button>
        </div>
      )}
    </article>
  );
}
