"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Airport,
  Booking,
  Flight,
  api,
  airportCity,
  datePlus,
  fetchAirports,
  formatDate,
  formatDuration,
  formatMoney,
  formatTime,
  FALLBACK_AIRPORTS,
} from "../lib/api";

function FlightCard({
  flight,
  airports,
  selected,
  onSelect,
  index,
}: {
  flight: Flight;
  airports: Airport[];
  selected: boolean;
  onSelect: () => void;
  index: number;
}) {
  const low = flight.availableSeats <= 12;
  return (
    <article className={`flight-card${selected ? " selected" : ""}`} style={{ animationDelay: `${index * 70}ms` }}>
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
        <div className="flight-meta" style={{ marginTop: "0.7rem" }}>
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
          <small>per passenger</small>
        </div>
        <button type="button" className="btn btn-gold btn-sm" onClick={onSelect}>
          {selected ? "Selected ✓" : "Select flight"}
        </button>
      </div>
    </article>
  );
}

export default function HomePage() {
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  const [tripType, setTripType] = useState<"ONE_WAY" | "ROUND_TRIP">("ONE_WAY");
  const [origin, setOrigin] = useState("LOS");
  const [destination, setDestination] = useState("ABV");
  const [date, setDate] = useState(datePlus(7));
  const [returnDate, setReturnDate] = useState(datePlus(9));
  const [passengers, setPassengers] = useState(1);

  const [searching, setSearching] = useState(false);
  const [outbound, setOutbound] = useState<Flight[] | null>(null);
  const [returnFlights, setReturnFlights] = useState<Flight[]>([]);
  const [selectedOut, setSelectedOut] = useState<Flight | null>(null);
  const [selectedRet, setSelectedRet] = useState<Flight | null>(null);

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const bookingRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetchAirports().then(setAirports);
  }, []);

  useEffect(() => {
    if (selectedOut) bookingRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selectedOut, selectedRet]);

  const stage = bookings ? 3 : selectedOut ? 2 : outbound ? 1 : 0;

  function swap() {
    setOrigin(destination);
    setDestination(origin);
  }

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setSearching(true);
    setError(null);
    setOutbound(null);
    setReturnFlights([]);
    setSelectedOut(null);
    setSelectedRet(null);
    setBookings(null);
    try {
      const qs = new URLSearchParams({
        origin,
        destination,
        date,
        tripType,
        passengers: String(passengers),
      });
      if (tripType === "ROUND_TRIP") qs.set("returnDate", returnDate);
      const data = await api<{ outbound: Flight[]; return: Flight[] }>(`/api/flights/search?${qs}`);
      setOutbound(data.outbound);
      setReturnFlights(data.return);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed. Please try again.");
    } finally {
      setSearching(false);
    }
  }

  async function book(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedOut) return;
    if (tripType === "ROUND_TRIP" && returnFlights.length > 0 && !selectedRet) {
      setError("Please select a return flight as well, or switch to one-way.");
      return;
    }
    setBookingBusy(true);
    setError(null);
    try {
      const passenger = { firstName, lastName, email, phone: phone || undefined };
      const made: Booking[] = [];
      made.push(
        await api<Booking>("/api/bookings", {
          method: "POST",
          body: JSON.stringify({ flightId: selectedOut.id, seats: passengers, passenger }),
        }),
      );
      if (tripType === "ROUND_TRIP" && selectedRet) {
        made.push(
          await api<Booking>("/api/bookings", {
            method: "POST",
            body: JSON.stringify({ flightId: selectedRet.id, seats: passengers, passenger }),
          }),
        );
      }
      setBookings(made);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Booking failed. Please try again.");
    } finally {
      setBookingBusy(false);
    }
  }

  const total =
    (selectedOut ? Number(selectedOut.price) * passengers : 0) +
    (tripType === "ROUND_TRIP" && selectedRet ? Number(selectedRet.price) * passengers : 0);
  const currency = selectedOut?.currency ?? "NGN";

  return (
    <>
      <section className="hero">
        <svg className="hero-plane" width="120" height="120" viewBox="0 0 24 24" fill="#fff" aria-hidden="true">
          <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" stroke="#fff" strokeWidth="1.4" fill="none" strokeLinejoin="round" />
        </svg>
        <div className="hero-cloud" style={{ width: 220, height: 46, top: "18%", left: "8%" }} />
        <div className="hero-cloud" style={{ width: 150, height: 34, top: "62%", right: "10%", animationDelay: "-8s" }} />
        <h1>Where will Skyline take you?</h1>
        <p>
          Flights across Nigeria, West Africa and the world — book in minutes, manage your trip anytime.
        </p>
      </section>

      <main className="container">
        <div className="steps" aria-hidden="true">
          {["Search", "Select flight", "Passenger details", "Confirmed"].map((label, i) => (
            <span key={label} className={`step${stage === i ? " active" : ""}${stage > i ? " done" : ""}`}>
              <span className="dot">{stage > i ? "✓" : i + 1}</span>
              {label}
            </span>
          ))}
        </div>

        <form className="search-panel" onSubmit={search}>
          <div className="segmented" role="tablist" aria-label="Trip type">
            <button type="button" className={tripType === "ONE_WAY" ? "active" : ""} onClick={() => setTripType("ONE_WAY")}>
              One way
            </button>
            <button type="button" className={tripType === "ROUND_TRIP" ? "active" : ""} onClick={() => setTripType("ROUND_TRIP")}>
              Round trip
            </button>
          </div>

          <div className="field-grid">
            <label className="field">
              From
              <select value={origin} onChange={(e) => setOrigin(e.target.value)} required>
                {airports.map((a) => (
                  <option key={a.code} value={a.code} disabled={a.code === destination}>
                    {a.city} ({a.code}) — {a.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="swap-btn" onClick={swap} aria-label="Swap origin and destination" title="Swap">
              ⇄
            </button>
            <label className="field">
              To
              <select value={destination} onChange={(e) => setDestination(e.target.value)} required>
                {airports.map((a) => (
                  <option key={a.code} value={a.code} disabled={a.code === origin}>
                    {a.city} ({a.code}) — {a.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="field-grid-secondary">
            <label className="field">
              Departure
              <input type="date" value={date} min={datePlus(0)} onChange={(e) => setDate(e.target.value)} required />
            </label>
            {tripType === "ROUND_TRIP" && (
              <label className="field">
                Return
                <input type="date" value={returnDate} min={date} onChange={(e) => setReturnDate(e.target.value)} required />
              </label>
            )}
            <label className="field">
              Passengers
              <select value={passengers} onChange={(e) => setPassengers(Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? "passenger" : "passengers"}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <button type="submit" className="btn btn-primary" disabled={searching}>
            {searching ? (
              <>
                <span className="spinner" /> Searching flights…
              </>
            ) : (
              "Search flights"
            )}
          </button>
        </form>

        {error && <div className="error-box">{error}</div>}

        {searching && (
          <div style={{ marginTop: "2rem" }} aria-label="Loading results">
            <div className="skeleton" />
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        )}

        {outbound && !searching && (
          <>
            <div className="results-heading">
              <h2>
                {airportCity(airports, origin)} → {airportCity(airports, destination)}
              </h2>
              <span>
                {outbound.length} flight{outbound.length === 1 ? "" : "s"} · {formatDate(date)} · {passengers}{" "}
                passenger{passengers === 1 ? "" : "s"}
              </span>
            </div>
            {outbound.length === 0 && (
              <div className="empty-state">
                No flights on this route for that date yet. Try another date — we fly most routes daily.
              </div>
            )}
            {outbound.map((f, i) => (
              <FlightCard
                key={f.id}
                flight={f}
                airports={airports}
                index={i}
                selected={selectedOut?.id === f.id}
                onSelect={() => setSelectedOut(f)}
              />
            ))}
          </>
        )}

        {tripType === "ROUND_TRIP" && outbound && returnFlights.length > 0 && (
          <>
            <div className="results-heading">
              <h2>
                {airportCity(airports, destination)} → {airportCity(airports, origin)}
              </h2>
              <span>
                {returnFlights.length} return flight{returnFlights.length === 1 ? "" : "s"} · {formatDate(returnDate)}
              </span>
            </div>
            {returnFlights.map((f, i) => (
              <FlightCard
                key={f.id}
                flight={f}
                airports={airports}
                index={i}
                selected={selectedRet?.id === f.id}
                onSelect={() => setSelectedRet(f)}
              />
            ))}
          </>
        )}

        {selectedOut && !bookings && (
          <div ref={bookingRef}>
            <form className="panel" onSubmit={book}>
              <h2>Passenger details</h2>
              <p style={{ color: "var(--muted)", marginTop: "-0.4rem" }}>
                {selectedOut.flightNumber}: {selectedOut.origin} → {selectedOut.destination} ·{" "}
                {formatDate(selectedOut.departureAt)} · departs {formatTime(selectedOut.departureAt)}
                {tripType === "ROUND_TRIP" && selectedRet && (
                  <>
                    {" "}
                    · Return {selectedRet.flightNumber} on {formatDate(selectedRet.departureAt)}
                  </>
                )}
              </p>
              <div className="form-grid">
                <label className="field">
                  First name
                  <input value={firstName} onChange={(e) => setFirstName(e.target.value)} required autoComplete="given-name" />
                </label>
                <label className="field">
                  Last name
                  <input value={lastName} onChange={(e) => setLastName(e.target.value)} required autoComplete="family-name" />
                </label>
                <label className="field">
                  Email
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
                </label>
                <label className="field">
                  Phone (optional)
                  <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
                </label>
              </div>
              <div className="summary-box">
                <span>
                  {passengers} passenger{passengers === 1 ? "" : "s"} · {tripType === "ROUND_TRIP" && selectedRet ? "round trip" : "one way"}
                </span>
                <span>Total: {formatMoney(total, currency)}</span>
              </div>
              <div className="notice notice-amber">
                Demo checkout — payment is a stub in this build. No card is requested and no money will be
                collected; your booking is confirmed immediately.
              </div>
              <button type="submit" className="btn btn-primary" disabled={bookingBusy}>
                {bookingBusy ? (
                  <>
                    <span className="spinner" /> Confirming…
                  </>
                ) : (
                  `Confirm booking — ${formatMoney(total, currency)}`
                )}
              </button>
            </form>
          </div>
        )}

        {bookings && (
          <section className="panel confirmation">
            <div className="confirm-check">✓</div>
            <h2 style={{ margin: "0 0 0.2rem" }}>You&apos;re booked, {bookings[0].passenger.firstName}!</h2>
            <p style={{ color: "var(--muted)", margin: 0 }}>
              Keep your booking reference{bookings.length > 1 ? "s" : ""} — you&apos;ll need{" "}
              {bookings.length > 1 ? "them" : "it"} to manage your trip.
            </p>
            {bookings.map((b) => (
              <div key={b.reference}>
                <div className="booking-ref">{b.reference}</div>
                <dl className="detail-list">
                  <dt>Flight</dt>
                  <dd>
                    {b.flight.flightNumber} — {airportCity(airports, b.flight.origin)} ({b.flight.origin}) →{" "}
                    {airportCity(airports, b.flight.destination)} ({b.flight.destination})
                  </dd>
                  <dt>Departs</dt>
                  <dd>
                    {formatDate(b.flight.departureAt)} at {formatTime(b.flight.departureAt)}
                  </dd>
                  <dt>Passenger</dt>
                  <dd>
                    {b.passenger.firstName} {b.passenger.lastName} · {b.seats} seat{b.seats === 1 ? "" : "s"}
                  </dd>
                  <dt>Total</dt>
                  <dd>
                    {formatMoney(b.totalAmount, b.currency)}{" "}
                    <span className="badge badge-gold">Payment: not collected (demo)</span>
                  </dd>
                  <dt>Status</dt>
                  <dd>
                    <span className="badge badge-green">{b.status}</span>
                  </dd>
                </dl>
              </div>
            ))}
            <div style={{ marginTop: "1.4rem", display: "flex", gap: "0.7rem", justifyContent: "center", flexWrap: "wrap" }}>
              <Link className="btn btn-ghost" href="/manage">
                Manage your booking
              </Link>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setBookings(null);
                  setSelectedOut(null);
                  setSelectedRet(null);
                  setOutbound(null);
                }}
              >
                Book another flight
              </button>
            </div>
          </section>
        )}

        <section className="features">
          {[
            {
              title: "A growing network",
              body: "Daily flights linking Lagos, Abuja, Port Harcourt, Kano and Enugu — plus Accra, London, Dubai, New York, Atlanta and Johannesburg.",
              icon: "M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z",
            },
            {
              title: "Transparent fares",
              body: "The price you see is the price you pay — no surprise fees at checkout, and your seats are held the moment you confirm.",
              icon: "M12 2v20M17 6.5C17 4.6 14.8 4 12 4s-5 1-5 3.5 2 3.2 5 4 5 1.3 5 3.5-2.2 3.5-5 3.5-5-1-5-2.5",
            },
            {
              title: "Manage in seconds",
              body: "Changed plans? Retrieve your booking with your reference and cancel in a couple of taps — seats are released instantly.",
              icon: "M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6",
            },
          ].map((f, i) => (
            <article className="feature" key={f.title} style={{ animationDelay: `${i * 110}ms` }}>
              <div className="feature-icon">
                <svg width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d={f.icon} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </article>
          ))}
        </section>
      </main>
    </>
  );
}
