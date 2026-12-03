"use client";

import { useState } from "react";
import {
  Airport,
  Booking,
  api,
  airportCity,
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
                Online check-in is open from booking until departure in this demo. We&apos;ll assign
                your seat and issue your boarding pass right away.
              </p>
            </div>
          )}

          {booking.checkIn && booking.status === "CHECKED_IN" && <BoardingPass booking={booking} />}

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
