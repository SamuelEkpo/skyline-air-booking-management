"use client";

import { useState } from "react";
import {
  Airport,
  Booking,
  FareClass,
  Flight,
  SeatMap,
  api,
  airportCity,
  fareClassLabel,
  FARE_CLASSES,
  fetchAirports,
  formatDate,
  formatMoney,
  formatTime,
  FALLBACK_AIRPORTS,
} from "../../lib/api";
import { useEffect } from "react";

// QR-style visual generated locally from the booking reference + seat:
// a deterministic 21x21 module grid with finder squares, drawn as inline
// SVG. It is a decorative code visual for this demo build — no external
// QR service is called and it is not a scannable IATA barcode.
function QrStyleCode({ seed }: { seed: string }) {
  const size = 21;
  let h = 2166136261;
  const next = () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    h >>>= 0;
    return h / 4294967295;
  };
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i) * (i + 1);
    next();
  }
  const inFinder = (x: number, y: number) =>
    (x < 8 && y < 8) || (x >= size - 8 && y < 8) || (x < 8 && y >= size - 8);
  const finderOn = (x: number, y: number) => {
    const lx = x >= size - 8 ? x - (size - 7) : x;
    const ly = y >= size - 8 ? y - (size - 7) : y;
    const border = lx === 0 || ly === 0 || lx === 6 || ly === 6;
    const core = lx >= 2 && lx <= 4 && ly >= 2 && ly <= 4;
    return border || core;
  };
  const cells = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const on = inFinder(x, y) ? finderOn(x, y) : next() > 0.52;
      if (on) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} />);
    }
  }
  return (
    <svg className="bp-qr" width={104} height={104} viewBox={`0 0 ${size} ${size}`} fill="#12212f" aria-label="Boarding pass code" role="img">
      {cells}
    </svg>
  );
}

function BoardingPass({ booking }: { booking: Booking }) {
  const f = booking.flight;
  const ci = booking.checkIn!;
  return (
    <div className="boarding-pass">
      <div className="boarding-pass-main">
        <div className="boarding-pass-head">
          <strong style={{ letterSpacing: "0.08em" }}>BOARDING PASS</strong>
          <span className="badge badge-sky">{f.airline}</span>
        </div>
        <div className="boarding-pass-route">
          <span className="code">{f.origin}</span>
          <span className="arrow">✈</span>
          <span className="code">{f.destination}</span>
        </div>
        <div className="boarding-pass-grid">
          <div>
            <div className="bp-label">Passenger</div>
            <div className="bp-value">
              {booking.passenger.lastName.toUpperCase()}/{booking.passenger.firstName.toUpperCase()}
            </div>
          </div>
          <div>
            <div className="bp-label">Flight</div>
            <div className="bp-value">{f.flightNumber}</div>
          </div>
          <div>
            <div className="bp-label">Date</div>
            <div className="bp-value">{formatDate(f.departureAt)}</div>
          </div>
          <div>
            <div className="bp-label">Boards</div>
            <div className="bp-value">{formatTime(ci.boardingAt)}</div>
          </div>
          <div>
            <div className="bp-label">Departs</div>
            <div className="bp-value">{formatTime(f.departureAt)}</div>
          </div>
          <div>
            <div className="bp-label">Booking ref</div>
            <div className="bp-value">{booking.reference}</div>
          </div>
        </div>
      </div>
      <div className="boarding-pass-stub">
        <div>
          <div className="bp-label" style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--muted)" }}>Seat</div>
          <div className="bp-seat">{ci.seat}</div>
        </div>
        <div>
          <div className="bp-label" style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--muted)" }}>Gate</div>
          <div className="bp-value" style={{ fontWeight: 800, fontSize: "1.15rem" }}>{ci.gate}</div>
        </div>
        <QrStyleCode seed={`${booking.reference}:${ci.seat}`} />
        <span style={{ fontSize: "0.72rem", color: "var(--muted)" }}>Checked in ✓</span>
      </div>
    </div>
  );
}

export default function ManagePage() {
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  const [reference, setReference] = useState("");
  const [booking, setBooking] = useState<Booking | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Phase 4 — booking modification state.
  const [modOpen, setModOpen] = useState(false);
  const [modDate, setModDate] = useState("");
  const [modFlights, setModFlights] = useState<Flight[] | null>(null);
  const [modFlightId, setModFlightId] = useState<string>("");
  const [modClass, setModClass] = useState<FareClass>("ECONOMY");
  const [modSeatMap, setModSeatMap] = useState<SeatMap | null>(null);
  const [modSeats, setModSeats] = useState<(string | null)[]>([]);
  const [modDuplicate, setModDuplicate] = useState<string | null>(null);

  useEffect(() => {
    fetchAirports().then(setAirports);
    // Deep link from My bookings: /manage?ref=SKY-XXXXXX
    const ref = new URLSearchParams(window.location.search).get("ref");
    if (ref) {
      setReference(ref.toUpperCase());
      void doLookup(ref);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function doLookup(refValue: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    setBooking(null);
    setConfirmingCancel(false);
    try {
      const data = await api<Booking>(`/api/bookings/${encodeURIComponent(refValue.trim().toUpperCase())}`);
      setBooking(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't find that booking.");
    } finally {
      setBusy(false);
    }
  }

  async function lookup(e: React.FormEvent) {
    e.preventDefault();
    await doLookup(reference);
  }

  async function checkIn() {
    if (!booking) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api<Booking>(`/api/bookings/${booking.reference}/check-in`, { method: "POST" });
      setBooking(data);
      setNotice(`You're checked in — seat ${data.checkIn?.seat}, gate ${data.checkIn?.gate}. Your boarding pass is below.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check-in failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  // Phase 4 — modification helpers. Seat holds do not transfer to the
  // new flight: travellers re-pick from the new flight's seat map (one
  // dropdown per seated traveller) or leave seats to check-in.
  const seatedTravellers = (booking?.passengers ?? []).filter((p) => p.type !== "INFANT");

  async function findModFlights() {
    if (!booking || !modDate) return;
    setBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        origin: booking.flight.origin,
        destination: booking.flight.destination,
        date: modDate,
        passengers: String(Math.max(booking.seats, 1)),
      });
      const data = await api<{ outbound: Flight[] }>(`/api/flights/search?${qs}`);
      setModFlights(data.outbound);
      setModFlightId("");
      setModSeatMap(null);
      setModSeats([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not search flights.");
    } finally {
      setBusy(false);
    }
  }

  async function pickModFlight(flightId: string) {
    setModFlightId(flightId);
    setModSeatMap(null);
    setModSeats(seatedTravellers.map(() => null));
    setModDuplicate(null);
    if (!flightId) return;
    try {
      const map = await api<SeatMap>(`/api/flights/${flightId}/seats`);
      setModSeatMap(map);
    } catch {
      setModSeatMap(null);
    }
  }

  async function submitModify(allowDuplicate: boolean) {
    if (!booking || !modFlightId) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api<Booking>(`/api/bookings/${booking.reference}/modify`, {
        method: "POST",
        body: JSON.stringify({
          flightId: modFlightId,
          fareClass: modClass,
          seatAssignments: modSeats.length > 0 ? modSeats : undefined,
          allowDuplicate: allowDuplicate || undefined,
        }),
      });
      setBooking(data);
      setModOpen(false);
      setModDuplicate(null);
      const diff = Number(data.modification?.fareDifference ?? 0);
      setNotice(
        `Your booking was moved to flight ${data.flight.flightNumber} (${fareClassLabel(data.fareClass)}). ` +
          (diff > 0
            ? `Fare difference: ${formatMoney(diff, data.currency)} — payment is a stub in this demo, so nothing was charged.`
            : diff < 0
              ? `Fare difference: −${formatMoney(Math.abs(diff), data.currency)} — payment is a stub in this demo, so nothing was refunded.`
              : "No fare difference."),
      );
    } catch (err) {
      const e = err as Error & { code?: string };
      if (e.code === "DUPLICATE_BOOKING" && !allowDuplicate) {
        setModDuplicate(e.message);
      } else {
        setError(err instanceof Error ? err.message : "Modification failed. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!booking) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api<Booking>(`/api/bookings/${booking.reference}/cancel`, { method: "POST" });
      setBooking(data);
      setConfirmingCancel(false);
      setNotice("Your booking has been cancelled and the seats have been released.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cancellation failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const f = booking?.flight;

  return (
    <main className="container">
      <h1 className="page-title">Manage your booking</h1>
      <p className="page-sub">Enter the booking reference from your confirmation (it looks like SKY-7K2QX9).</p>

      <form className="panel" style={{ marginTop: 0 }} onSubmit={lookup}>
        <div className="form-grid">
          <label className="field">
            Booking reference
            <input
              value={reference}
              onChange={(e) => setReference(e.target.value.toUpperCase())}
              placeholder="SKY-XXXXXX"
              required
              style={{ letterSpacing: "0.06em" }}
            />
          </label>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? (
            <>
              <span className="spinner" /> Finding your booking…
            </>
          ) : (
            "Retrieve booking"
          )}
        </button>
      </form>

      {error && <div className="error-box">{error}</div>}
      {notice && (
        <div className="notice notice-sky" role="status">
          {notice}
        </div>
      )}

      {booking && f && (
        <section className="panel">
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "0.6rem", alignItems: "center" }}>
            <h2 style={{ margin: 0 }}>{booking.reference}</h2>
            <span className={`badge ${booking.status === "CONFIRMED" || booking.status === "CHECKED_IN" ? "badge-green" : booking.status === "CANCELLED" ? "badge-red" : "badge-amber"}`}>
              {booking.status === "CHECKED_IN" ? "CHECKED IN" : booking.status}
            </span>
          </div>

          <div className="flight-main" style={{ marginTop: "1.1rem" }}>
            <div className="time-block">
              <div className="time">{formatTime(f.departureAt)}</div>
              <div className="code">{f.origin}</div>
              <div className="city">{airportCity(airports, f.origin)}</div>
            </div>
            <div className="flight-path">
              {f.flightNumber} · {f.airline}
              <div className="line" />
              {formatDate(f.departureAt)}
            </div>
            <div className="time-block">
              <div className="time">{formatTime(f.arrivalAt)}</div>
              <div className="code">{f.destination}</div>
              <div className="city">{airportCity(airports, f.destination)}</div>
            </div>
          </div>

          <dl className="detail-list" style={{ marginLeft: 0 }}>
            <dt>Passenger</dt>
            <dd>
              {booking.passenger.firstName} {booking.passenger.lastName} ({booking.passenger.email})
            </dd>
            <dt>Class</dt>
            <dd>{fareClassLabel(booking.fareClass)}</dd>
            {booking.passengers && booking.passengers.length > 0 && (
              <>
                <dt>Travellers</dt>
                <dd>
                  <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
                    {booking.passengers.map((p) => (
                      <li key={p.id}>
                        {p.firstName} {p.lastName} — {p.type.charAt(0) + p.type.slice(1).toLowerCase()}
                        {p.seat ? ` · Seat ${p.seat}` : p.type === "INFANT" ? " · Lap infant" : " · Seat at check-in"}
                        {" · "}
                        {formatMoney(p.fareAmount, booking.currency)}
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            )}
            <dt>Seats</dt>
            <dd>{booking.seats}</dd>
            <dt>Aircraft</dt>
            <dd>{f.aircraft ?? "—"}</dd>
            <dt>Total</dt>
            <dd>{formatMoney(booking.totalAmount, booking.currency)}</dd>
            <dt>Payment</dt>
            <dd>
              {booking.payment ? (
                <>
                  {booking.payment.status}{" "}
                  <span className="badge badge-gold">Stub — no money collected in this demo</span>
                </>
              ) : (
                "—"
              )}
            </dd>
            <dt>Booked on</dt>
            <dd>{formatDate(booking.createdAt)}</dd>
            {booking.checkIn && (
              <>
                <dt>Seat</dt>
                <dd>
                  {booking.checkIn.seat} · Gate {booking.checkIn.gate}
                </dd>
                <dt>Checked in</dt>
                <dd>{formatDate(booking.checkIn.checkedInAt)}</dd>
              </>
            )}
          </dl>

          {booking.status === "CONFIRMED" && (
            <div style={{ marginTop: "1.2rem" }}>
              <button type="button" className="btn btn-primary" onClick={checkIn} disabled={busy}>
                {busy ? "Checking in…" : "Check in online"}
              </button>
              <p style={{ color: "var(--muted)", fontSize: "0.88rem", marginTop: "0.55rem" }}>
                Online check-in is open from booking until departure in this demo. Seats you picked
                at booking are kept; any traveller without one is assigned a seat in your cabin
                class, and your boarding pass is issued right away.
              </p>
            </div>
          )}

          {booking.checkIn && booking.status === "CHECKED_IN" && <BoardingPass booking={booking} />}

          {booking.status === "CONFIRMED" && (
            <div style={{ marginTop: "1.2rem" }}>
              {!modOpen ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setModOpen(true);
                    setModDate(booking.flight.departureAt.slice(0, 10));
                    setModClass(booking.fareClass);
                    setModFlights(null);
                    setModFlightId("");
                    setModDuplicate(null);
                  }}
                >
                  Change flight or class
                </button>
              ) : (
                <div className="panel" style={{ marginTop: 0 }}>
                  <h3 style={{ marginTop: 0 }}>Change flight or class</h3>
                  <p style={{ color: "var(--muted)", fontSize: "0.9rem" }}>
                    Your travellers stay the same. Seat picks do not transfer — re-pick below or
                    leave seats to check-in. Any fare difference is shown before you confirm; with
                    the demo payment stub, no money is charged or refunded.
                  </p>
                  <div className="form-grid">
                    <label className="field">
                      New date
                      <input type="date" value={modDate} onChange={(e) => setModDate(e.target.value)} />
                    </label>
                    <label className="field">
                      Cabin class
                      <select value={modClass} onChange={(e) => setModClass(e.target.value as FareClass)}>
                        {FARE_CLASSES.map((c) => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void findModFlights()} disabled={busy || !modDate}>
                    Find flights on this route
                  </button>
                  {modFlights !== null && (
                    <div style={{ marginTop: "0.8rem" }}>
                      {modFlights.length === 0 && (
                        <p style={{ color: "var(--muted)" }}>No flights on this route for that date.</p>
                      )}
                      {modFlights.map((mf) => (
                        <label key={mf.id} style={{ display: "flex", gap: "0.6rem", alignItems: "center", padding: "0.45rem 0" }}>
                          <input
                            type="radio"
                            name="mod-flight"
                            checked={modFlightId === mf.id}
                            onChange={() => void pickModFlight(mf.id)}
                          />
                          <span>
                            {mf.flightNumber} · {formatTime(mf.departureAt)} → {formatTime(mf.arrivalAt)} ·{" "}
                            {formatDate(mf.departureAt)} · {mf.availableSeats} seats left
                            {mf.id === booking.flight.id ? " · (current flight)" : ""}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                  {modSeatMap && modFlightId && seatedTravellers.length > 0 && (
                    <div className="form-grid" style={{ marginTop: "0.8rem" }}>
                      {seatedTravellers.map((p, i) => (
                        <label className="field" key={p.id}>
                          Seat for {p.firstName} {p.lastName} (optional)
                          <select
                            value={modSeats[i] ?? ""}
                            onChange={(e) => {
                              const v = e.target.value || null;
                              setModSeats((prev) => prev.map((s, idx) => (idx === i ? v : s)));
                            }}
                          >
                            <option value="">Assign at check-in</option>
                            {modSeatMap.seats
                              .filter((s) => s.fareClass === modClass && (s.status === "AVAILABLE" || modSeats[i] === s.seat))
                              .map((s) => (
                                <option key={s.seat} value={s.seat} disabled={modSeats.some((x, idx) => idx !== i && x === s.seat)}>
                                  Seat {s.seat}
                                </option>
                              ))}
                          </select>
                        </label>
                      ))}
                    </div>
                  )}
                  {modDuplicate && (
                    <div className="notice notice-amber" role="alert" style={{ marginTop: "0.8rem", display: "flex", gap: "0.7rem", alignItems: "center", flexWrap: "wrap" }}>
                      <span style={{ fontWeight: 600 }}>{modDuplicate}</span>
                      <button type="button" className="btn btn-gold btn-sm" disabled={busy} onClick={() => void submitModify(true)}>
                        Move anyway
                      </button>
                    </div>
                  )}
                  <div style={{ marginTop: "1rem", display: "flex", gap: "0.7rem", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary" disabled={busy || !modFlightId} onClick={() => void submitModify(false)}>
                      {busy ? "Moving…" : "Confirm change"}
                    </button>
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setModOpen(false)}>
                      Keep my flight
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {booking.status !== "CANCELLED" &&
            (confirmingCancel ? (
              <div className="notice notice-amber" style={{ display: "flex", gap: "0.7rem", alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700 }}>
                  Cancel this booking? This can&apos;t be undone.
                  {booking.status === "CHECKED_IN" &&
                    ` It will also cancel your check-in and release seat ${booking.checkIn?.seat}.`}
                </span>
                <button type="button" className="btn btn-danger btn-sm" onClick={cancel} disabled={busy}>
                  {busy ? "Cancelling…" : "Yes, cancel it"}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmingCancel(false)} disabled={busy}>
                  Keep my booking
                </button>
              </div>
            ) : (
              <button type="button" className="btn btn-danger" style={{ marginTop: "1.2rem" }} onClick={() => setConfirmingCancel(true)}>
                Cancel this booking
              </button>
            ))}
          {booking.status === "CANCELLED" && (
            <p style={{ color: "var(--muted)", marginTop: "1.2rem" }}>
              This booking is cancelled. The seats were released back for sale.
            </p>
          )}
        </section>
      )}
    </main>
  );
}
