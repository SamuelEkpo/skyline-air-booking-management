"use client";

import { useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

type Flight = {
  id: string;
  flightNumber: string;
  airline: string;
  origin: string;
  destination: string;
  departureAt: string;
  arrivalAt: string;
  durationMinutes: number;
  price: string;
  currency: string;
  availableSeats: number;
  status: string;
};

type Booking = {
  reference: string;
  status: string;
  seats: number;
  totalAmount: string;
  currency: string;
};

function defaultDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  return d.toISOString().slice(0, 10);
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function formatMoney(currency: string, amount: string | number): string {
  const n = typeof amount === "number" ? amount : Number(amount);
  if (Number.isNaN(n)) return `${currency} ${amount}`;
  return `${currency} ${n.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function HomePage() {
  const [origin, setOrigin] = useState("LOS");
  const [destination, setDestination] = useState("ABV");
  const [date, setDate] = useState(defaultDate());
  const [flights, setFlights] = useState<Flight[] | null>(null);
  const [selected, setSelected] = useState<Flight | null>(null);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [seats, setSeats] = useState(1);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<"search" | "book" | null>(null);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setBusy("search");
    setMessage(null);
    setBooking(null);
    setSelected(null);
    try {
      const qs = new URLSearchParams({ origin, destination, date });
      const res = await fetch(`${API}/api/flights/search?${qs}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Search failed");
      setFlights(data.outbound);
    } catch (err) {
      setFlights(null);
      setMessage(err instanceof Error ? err.message : "Search failed");
    } finally {
      setBusy(null);
    }
  }

  async function book(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setBusy("book");
    setMessage(null);
    try {
      const res = await fetch(`${API}/api/bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          flightId: selected.id,
          seats,
          passenger: { firstName, lastName, email },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Booking failed");
      setBooking(data);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Booking failed");
    } finally {
      setBusy(null);
    }
  }

  function swapRoute() {
    setOrigin(destination);
    setDestination(origin);
  }

  const estimatedTotal =
    selected && !Number.isNaN(Number(selected.price)) ? Number(selected.price) * seats : null;

  return (
    <>
      <section className="hero">
        <p className="hero-eyebrow">Fly Skyline</p>
        <h1>Search flights</h1>
        <p className="hero-sub">
          Compare Skyline Air flights, pick your seats and book in a couple of minutes — no account
          needed.
        </p>
      </section>

      <form className="card" onSubmit={search} aria-label="Search flights">
        <div className="search-grid">
          <label>
            From
            <input
              value={origin}
              onChange={(e) => setOrigin(e.target.value.toUpperCase())}
              autoComplete="off"
              maxLength={3}
              required
            />
          </label>
          <div className="swap-wrap">
            <button
              type="button"
              className="swap-button"
              onClick={swapRoute}
              aria-label="Swap origin and destination"
              title="Swap origin and destination"
            >
              ⇄
            </button>
          </div>
          <label>
            To
            <input
              value={destination}
              onChange={(e) => setDestination(e.target.value.toUpperCase())}
              autoComplete="off"
              maxLength={3}
              required
            />
          </label>
          <label className="field-date">
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <button type="submit" className="btn-primary" disabled={busy !== null}>
            {busy === "search" ? "Searching…" : "Search"}
          </button>
        </div>
      </form>

      {message && (
        <p className="alert alert-error" role="alert">
          {message}
        </p>
      )}

      {flights !== null && flights.length === 0 && !message && (
        <div className="card empty-state" role="status">
          <strong>No flights found</strong>
          <p>
            There are no Skyline Air flights from {origin} to {destination} on that date. Try a
            different date or route.
          </p>
        </div>
      )}

      {flights !== null && flights.length > 0 && (
        <section aria-label="Available flights">
          <div className="results-heading">
            <h2>Available flights</h2>
            <span className="results-count">
              {flights.length} flight{flights.length === 1 ? "" : "s"} · {origin} → {destination}
            </span>
          </div>
          <div className="flight-list">
            {flights.map((f, i) => {
              const isSelected = selected?.id === f.id;
              const lowSeats = f.availableSeats > 0 && f.availableSeats < 10;
              return (
                <article
                  className={`flight-card${isSelected ? " is-selected" : ""}`}
                  key={f.id}
                  style={{ animationDelay: `${Math.min(i, 6) * 60}ms` }}
                >
                  <div className="flight-meta">
                    <span className="flight-number">{f.flightNumber}</span>
                    <span className="flight-airline">{f.airline}</span>
                    <span className="status-pill">{f.status}</span>
                  </div>
                  <div className="route-wrap">
                    <div className="route">
                      <div className="route-point">
                        <span className="route-time">{formatTime(f.departureAt)}</span>
                        <span className="route-code">{f.origin}</span>
                        <span className="route-date">{formatDay(f.departureAt)}</span>
                      </div>
                      <div className="route-line" aria-hidden="true">
                        <span className="route-plane">✈</span>
                      </div>
                      <div className="route-point">
                        <span className="route-time">{formatTime(f.arrivalAt)}</span>
                        <span className="route-code">{f.destination}</span>
                        <span className="route-date">{formatDay(f.arrivalAt)}</span>
                      </div>
                    </div>
                    <p className="route-duration">{formatDuration(f.durationMinutes)} · Direct</p>
                  </div>
                  <div className="flight-buy">
                    <div className="price-block">
                      <span className="price">{formatMoney(f.currency, f.price)}</span>
                      <span className="price-caption">
                        per person ·{" "}
                        <span className={`seats-left${lowSeats ? " seats-low" : ""}`}>
                          {f.availableSeats} seats left
                        </span>
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn-book"
                      aria-pressed={isSelected}
                      onClick={() => setSelected(f)}
                    >
                      {isSelected ? "Selected" : "Book this flight"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {selected && !booking && (
        <form className="card" onSubmit={book} aria-label="Booking details">
          <h2>Passenger details</h2>
          <p className="card-intro">Almost done — tell us who is flying and confirm your booking.</p>
          <div className="booking-summary">
            <span>
              {selected.flightNumber} · {selected.origin} → {selected.destination}
            </span>
            <span>
              {formatDay(selected.departureAt)} · {formatTime(selected.departureAt)} –{" "}
              {formatTime(selected.arrivalAt)}
            </span>
            <span>{formatDuration(selected.durationMinutes)}</span>
          </div>
          <div className="form-grid">
            <label>
              First name
              <input
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                autoComplete="given-name"
                required
              />
            </label>
            <label>
              Last name
              <input
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                autoComplete="family-name"
                required
              />
            </label>
            <label className="field-wide">
              Email
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
            </label>
            <label>
              Seats
              <input
                type="number"
                min={1}
                max={selected.availableSeats}
                value={seats}
                onChange={(e) => setSeats(Number(e.target.value))}
                required
              />
            </label>
          </div>
          {estimatedTotal !== null && (
            <p className="booking-total">
              Estimated total:{" "}
              <strong>{formatMoney(selected.currency, estimatedTotal)}</strong> for {seats} seat
              {seats === 1 ? "" : "s"}
            </p>
          )}
          <button type="submit" className="btn-primary" disabled={busy !== null}>
            {busy === "book" ? "Confirming…" : "Confirm booking"}
          </button>
        </form>
      )}

      {booking && (
        <div className="card confirmation" role="status">
          <span className="confirmation-icon" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M4 12.5l5 5L20 6.5"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <h2>Booking confirmed</h2>
          <p>Your Skyline Air booking is confirmed. Keep your reference — you will need it to view or cancel your booking.</p>
          <span className="booking-reference">{booking.reference}</span>
          <div className="confirmation-details">
            <span>Status: {booking.status}</span>
            <span>
              {booking.seats} seat{booking.seats === 1 ? "" : "s"}
            </span>
            <span>Total: {formatMoney(booking.currency, booking.totalAmount)}</span>
          </div>
        </div>
      )}
    </>
  );
}
