"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Airport,
  Booking,
  FareClass,
  Flight,
  PassengerType,
  SeatMap,
  SeatMapEntry,
  api,
  airportCity,
  datePlus,
  fareClassLabel,
  FARE_CLASSES,
  PASSENGER_TYPES,
  PASSENGER_TYPE_MULTIPLIERS,
  fetchAirports,
  formatDate,
  formatDuration,
  formatMoney,
  formatTime,
  FALLBACK_AIRPORTS,
} from "../lib/api";

// Phase 4 — seat picker for one cabin zone of a flight's seat map.
// Seats are optional at booking: anything not picked here is assigned
// at check-in. Taken seats are disabled; only the booked class's zone
// is shown (the server validates the zone again on submit).
function SeatPicker({
  map,
  fareClass,
  selected,
  max,
  onToggle,
}: {
  map: SeatMap;
  fareClass: FareClass;
  selected: string[];
  max: number;
  onToggle: (seat: string) => void;
}) {
  const zone = map.seats.filter((s) => s.fareClass === fareClass);
  const rows = new Map<number, SeatMapEntry[]>();
  for (const s of zone) {
    const row = parseInt(s.seat, 10);
    rows.set(row, [...(rows.get(row) ?? []), s]);
  }
  return (
    <div className="seat-picker">
      <div className="seat-picker-head">
        Choose seats — {fareClassLabel(fareClass)} cabin · {selected.length}/{max} picked
        <span>Optional: skip and seats are assigned at check-in.</span>
      </div>
      {[...rows.entries()].map(([row, seats]) => (
        <div className="seat-row" key={row}>
          <span className="seat-row-num">{row}</span>
          {seats.map((s) => {
            const isSelected = selected.includes(s.seat);
            return (
              <button
                type="button"
                key={s.seat}
                className={`seat-btn${isSelected ? " selected" : ""}${s.status === "TAKEN" ? " taken" : ""}`}
                disabled={s.status === "TAKEN"}
                onClick={() => onToggle(s.seat)}
                title={s.status === "TAKEN" ? `Seat ${s.seat} (taken)` : `Seat ${s.seat}`}
                aria-pressed={isSelected}
              >
                {s.seat.slice(-1)}
              </button>
            );
          })}
        </div>
      ))}
      <div className="seat-legend">
        <span><span className="seat-swatch" /> Available</span>
        <span><span className="seat-swatch selected" /> Your pick</span>
        <span><span className="seat-swatch taken" /> Taken</span>
      </div>
    </div>
  );
}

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

  // Phase 4 booking state: the contact email/phone belong to the
  // booker; every traveller is named individually with a type.
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [fareClass, setFareClass] = useState<FareClass>("ECONOMY");
  const [travellers, setTravellers] = useState<
    { firstName: string; lastName: string; type: PassengerType }[]
  >([{ firstName: "", lastName: "", type: "ADULT" }]);
  const [seatMap, setSeatMap] = useState<SeatMap | null>(null);
  const [selectedSeats, setSelectedSeats] = useState<string[]>([]);
  const [duplicate, setDuplicate] = useState<{ message: string; duplicateOf?: string } | null>(null);
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const bookingRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetchAirports().then(setAirports);
  }, []);

  // Keep one traveller row per passenger chosen in the search form.
  useEffect(() => {
    setTravellers((prev) => {
      const next = [...prev];
      while (next.length < passengers) next.push({ firstName: "", lastName: "", type: "ADULT" });
      return next.slice(0, passengers);
    });
  }, [passengers]);

  // Load the seat map whenever the outbound flight changes; picked
  // seats never carry across flights or cabins.
  useEffect(() => {
    setSelectedSeats([]);
    setDuplicate(null);
    if (!selectedOut) {
      setSeatMap(null);
      return;
    }
    let live = true;
    api<SeatMap>(`/api/flights/${selectedOut.id}/seats`)
      .then((m) => {
        if (live) setSeatMap(m);
      })
      .catch(() => {
        if (live) setSeatMap(null);
      });
    return () => {
      live = false;
    };
  }, [selectedOut]);

  useEffect(() => {
    setSelectedSeats([]);
  }, [fareClass]);

  const seatedTravellers = travellers.filter((t) => t.type !== "INFANT");
  const seatedCount = seatedTravellers.length;

  function toggleSeat(seat: string) {
    setSelectedSeats((prev) => {
      if (prev.includes(seat)) return prev.filter((s) => s !== seat);
      if (prev.length >= seatedCount) return prev;
      return [...prev, seat];
    });
  }

  function setTraveller(i: number, patch: Partial<{ firstName: string; lastName: string; type: PassengerType }>) {
    setTravellers((prev) => prev.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));
  }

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

  async function submitBooking(allowDuplicate: boolean) {
    if (!selectedOut) return;
    setBookingBusy(true);
    setError(null);
    try {
      // The booker/contact is the first traveller; seat picks attach to
      // seated travellers in order (infants hold no seat). The return
      // leg books the same travellers and class; seats there are
      // assigned at check-in.
      const contact = {
        firstName: travellers[0]?.firstName ?? "",
        lastName: travellers[0]?.lastName ?? "",
        email,
        phone: phone || undefined,
      };
      let seatedIdx = -1;
      const paxWithSeats = travellers.map((t) => {
        if (t.type === "INFANT") return { ...t };
        seatedIdx += 1;
        const seat = selectedSeats[seatedIdx];
        return seat ? { ...t, seat } : { ...t };
      });
      const paxNoSeats = travellers.map((t) => ({ ...t }));
      const made: Booking[] = [];
      made.push(
        await api<Booking>("/api/bookings", {
          method: "POST",
          body: JSON.stringify({
            flightId: selectedOut.id,
            fareClass,
            passengers: paxWithSeats,
            passenger: contact,
            allowDuplicate: allowDuplicate || undefined,
          }),
        }),
      );
      if (tripType === "ROUND_TRIP" && selectedRet) {
        made.push(
          await api<Booking>("/api/bookings", {
            method: "POST",
            body: JSON.stringify({
              flightId: selectedRet.id,
              fareClass,
              passengers: paxNoSeats,
              passenger: contact,
              allowDuplicate: allowDuplicate || undefined,
            }),
          }),
        );
      }
      setBookings(made);
      setDuplicate(null);
    } catch (err) {
      const e = err as Error & { code?: string; duplicateOf?: string };
      if (e.code === "DUPLICATE_BOOKING" && !allowDuplicate) {
        // Not a dead end: show what it duplicates and let the passenger
        // confirm the second booking is intentional.
        setDuplicate({ message: e.message, duplicateOf: e.duplicateOf });
      } else {
        setError(err instanceof Error ? err.message : "Booking failed. Please try again.");
      }
    } finally {
      setBookingBusy(false);
    }
  }

  async function book(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedOut) return;
    if (tripType === "ROUND_TRIP" && returnFlights.length > 0 && !selectedRet) {
      setError("Please select a return flight as well, or switch to one-way.");
      return;
    }
    await submitBooking(false);
  }

  // Display estimate from the server's published class fares and the
  // fare-policy multipliers; the confirmation shows the server's
  // authoritative total.
  function classPrice(flight: Flight | null): number {
    if (!flight) return 0;
    const info = flight.fareClasses?.find((c) => c.fareClass === fareClass);
    return info ? Number(info.price) : Number(flight.price);
  }
  const perFlightEstimate = (flight: Flight | null) =>
    travellers.reduce((s, t) => s + classPrice(flight) * PASSENGER_TYPE_MULTIPLIERS[t.type], 0);
  const total =
    perFlightEstimate(selectedOut) +
    (tripType === "ROUND_TRIP" && selectedRet ? perFlightEstimate(selectedRet) : 0);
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
                  Cabin class
                  <select value={fareClass} onChange={(e) => setFareClass(e.target.value as FareClass)}>
                    {FARE_CLASSES.map((c) => {
                      const info = selectedOut.fareClasses?.find((x) => x.fareClass === c.value);
                      const soldOut = info ? info.available < seatedCount : false;
                      return (
                        <option key={c.value} value={c.value} disabled={soldOut}>
                          {c.label}
                          {info ? ` — ${formatMoney(info.price, currency)} per adult${soldOut ? " (sold out)" : ` · ${info.available} left`}` : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
                <label className="field">
                  Contact email
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
                </label>
                <label className="field">
                  Contact phone (optional)
                  <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
                </label>
              </div>

              {travellers.map((t, i) => (
                <div className="form-grid" key={i} style={{ marginTop: "0.8rem" }}>
                  <label className="field">
                    Passenger {i + 1} — first name
                    <input
                      value={t.firstName}
                      onChange={(e) => setTraveller(i, { firstName: e.target.value })}
                      required
                      autoComplete={i === 0 ? "given-name" : "off"}
                    />
                  </label>
                  <label className="field">
                    Passenger {i + 1} — last name
                    <input
                      value={t.lastName}
                      onChange={(e) => setTraveller(i, { lastName: e.target.value })}
                      required
                      autoComplete={i === 0 ? "family-name" : "off"}
                    />
                  </label>
                  <label className="field">
                    Passenger {i + 1} — type
                    <select value={t.type} onChange={(e) => setTraveller(i, { type: e.target.value as PassengerType })}>
                      {PASSENGER_TYPES.map((pt) => (
                        <option key={pt.value} value={pt.value}>
                          {pt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ))}
              <p style={{ color: "var(--muted)", fontSize: "0.88rem" }}>
                Children pay 75% of the class fare; infants pay 10% and travel on an adult&apos;s lap
                (no seat, one infant per adult). These are Skyline&apos;s published fare rules — the
                server applies them and the confirmation shows the exact total.
              </p>

              {seatMap && seatedCount > 0 && (
                <SeatPicker map={seatMap} fareClass={fareClass} selected={selectedSeats} max={seatedCount} onToggle={toggleSeat} />
              )}
              {tripType === "ROUND_TRIP" && selectedRet && (
                <p style={{ color: "var(--muted)", fontSize: "0.88rem" }}>
                  Seat picks apply to the outbound flight; return seats are assigned at check-in.
                </p>
              )}

              {duplicate && (
                <div className="notice notice-amber" role="alert" style={{ display: "flex", gap: "0.7rem", alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 600 }}>{duplicate.message}</span>
                  <button type="button" className="btn btn-gold btn-sm" disabled={bookingBusy} onClick={() => void submitBooking(true)}>
                    Book anyway
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDuplicate(null)}>
                    Review details
                  </button>
                </div>
              )}

              <div className="summary-box">
                <span>
                  {passengers} passenger{passengers === 1 ? "" : "s"} · {fareClassLabel(fareClass)} ·{" "}
                  {tripType === "ROUND_TRIP" && selectedRet ? "round trip" : "one way"}
                </span>
                <span>Estimated total: {formatMoney(total, currency)}</span>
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
                  <dt>Class</dt>
                  <dd>{fareClassLabel(b.fareClass)}</dd>
                  <dt>Travellers</dt>
                  <dd>
                    {b.passengers && b.passengers.length > 0 ? (
                      <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
                        {b.passengers.map((p) => (
                          <li key={p.id}>
                            {p.firstName} {p.lastName} — {PASSENGER_TYPES.find((pt) => pt.value === p.type)?.label ?? p.type}
                            {p.seat ? ` · Seat ${p.seat}` : p.type === "INFANT" ? " · Lap infant" : " · Seat at check-in"}
                            {" · "}
                            {formatMoney(p.fareAmount, b.currency)}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <>
                        {b.passenger.firstName} {b.passenger.lastName} · {b.seats} seat{b.seats === 1 ? "" : "s"}
                      </>
                    )}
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
