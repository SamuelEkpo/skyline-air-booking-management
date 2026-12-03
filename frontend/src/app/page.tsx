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
  const [busy, setBusy] = useState(false);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    setBooking(null);
    setSelected(null);
    try {
      const qs = new URLSearchParams({ origin, destination, date });
      const res = await fetch(`${API}/api/flights/search?${qs}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Search failed");
      setFlights(data.outbound);
      if (data.outbound.length === 0) setMessage("No flights found for that search.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Search failed");
    } finally {
      setBusy(false);
    }
  }

  async function book(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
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
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Search flights</h1>
      <form className="card" onSubmit={search}>
        <div className="row">
          <label>
            From
            <input value={origin} onChange={(e) => setOrigin(e.target.value.toUpperCase())} required />
          </label>
          <label>
            To
            <input value={destination} onChange={(e) => setDestination(e.target.value.toUpperCase())} required />
          </label>
          <label>
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
        </div>
        <button type="submit" disabled={busy}>
          Search
        </button>
      </form>

      {message && <p className="error">{message}</p>}

      {flights &&
        flights.map((f) => (
          <div className="card" key={f.id}>
            <strong>
              {f.flightNumber} — {f.origin} → {f.destination}
            </strong>
            <p>
              {new Date(f.departureAt).toLocaleString()} → {new Date(f.arrivalAt).toLocaleString()} ·{" "}
              {f.durationMinutes} min · {f.currency} {f.price} · {f.availableSeats} seats left
            </p>
            <button type="button" onClick={() => setSelected(f)}>
              Book this flight
            </button>
          </div>
        ))}

      {selected && !booking && (
        <form className="card" onSubmit={book}>
          <h2>
            Book {selected.flightNumber} ({selected.origin} → {selected.destination})
          </h2>
          <div className="row">
            <label>
              First name
              <input value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
            </label>
            <label>
              Last name
              <input value={lastName} onChange={(e) => setLastName(e.target.value)} required />
            </label>
            <label>
              Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label>
              Seats
              <input
                type="number"
                min={1}
                value={seats}
                onChange={(e) => setSeats(Number(e.target.value))}
                required
              />
            </label>
          </div>
          <button type="submit" disabled={busy}>
            Confirm booking
          </button>
        </form>
      )}

      {booking && (
        <div className="card">
          <h2>Booking confirmed</h2>
          <p>
            Your booking reference is <strong>{booking.reference}</strong> — status {booking.status},{" "}
            {booking.seats} seat(s), total {booking.currency} {booking.totalAmount}. Keep the reference to
            view or cancel your booking via the API (see docs/api-spec.md).
          </p>
        </div>
      )}
    </>
  );
}
