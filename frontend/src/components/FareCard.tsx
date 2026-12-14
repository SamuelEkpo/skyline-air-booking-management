// One flight result card (extracted from the homepage in Phase 1).
// Presentation only: selection is the caller's existing handler.
import { Airport, Flight, airportCity, formatDate, formatDuration, formatMoney, formatTime } from "../lib/api";

export default function FareCard({
  flight,
  airports,
  selected,
  onSelect,
}: {
  flight: Flight;
  airports: Airport[];
  selected: boolean;
  onSelect: () => void;
}) {
  const low = flight.availableSeats <= 12;
  return (
    <article className={`flight-card${selected ? " selected" : ""}`}>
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
          {flight.fareClasses && (
            <small>
              Business {formatMoney(flight.fareClasses.find((c) => c.fareClass === "BUSINESS")?.price ?? flight.price, flight.currency)}
              {" · "}First {formatMoney(flight.fareClasses.find((c) => c.fareClass === "FIRST")?.price ?? flight.price, flight.currency)}
            </small>
          )}
        </div>
        <button type="button" className="btn btn-gold btn-sm" onClick={onSelect}>
          {selected ? "Selected ✓" : "Select flight"}
        </button>
      </div>
    </article>
  );
}
