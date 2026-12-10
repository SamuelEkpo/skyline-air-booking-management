"use client";

import { useState } from "react";
import {
  Airport,
  BoardingPass,
  Booking,
  FareClass,
  Flight,
  SeatMap,
  api,
  airportCity,
  fareClassLabel,
  FARE_CLASSES,
  fetchAirports,
  fetchBoardingPass,
  formatDate,
  formatMoney,
  formatTime,
  ticketPdfUrl,
  bookingTicketsPdfUrl,
  resendTickets,
  FALLBACK_AIRPORTS,
} from "../../lib/api";
import { useEffect } from "react";

// Where payNow() leaves the booking reference just before redirecting
// to the provider's hosted checkout. The gateway's return URL carries
// only the gateway's own params (Flutterwave: status / tx_ref /
// transaction_id) — never our booking reference — so the stash is how
// the return page knows which booking to reconcile. sessionStorage
// (not localStorage): the stash belongs to this tab's checkout
// session and dies with it.
const PAY_RETURN_REF_KEY = "skyline.pendingPaymentRef";

// Phase 5 — per-traveller boarding pass. The QR image is a real,
// scannable code rendered server-side from the pass's signed
// verification payload (see /api/bookings/:ref/passengers/:id/
// boarding-pass); gate staff verify the same payload when it is
// scanned. The Phase 3 decorative SVG is gone.
function BoardingPassCard({ booking, pass }: { booking: Booking; pass: BoardingPass }) {
  const [qrImage, setQrImage] = useState<string | null>(pass.qrImage ?? null);
  const passengerId = pass.passenger?.id;
  useEffect(() => {
    if (qrImage || !passengerId) return;
    let live = true;
    fetchBoardingPass(booking.reference, passengerId, booking.passenger.lastName)
      .then((full) => {
        if (live) setQrImage(full.qrImage ?? null);
      })
      .catch(() => {
        /* the ticket number below still identifies the pass */
      });
    return () => {
      live = false;
    };
  }, [booking.reference, passengerId, qrImage]);

  const f = pass.flight;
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
              {pass.passenger
                ? `${pass.passenger.lastName.toUpperCase()}/${pass.passenger.firstName.toUpperCase()}`
                : "—"}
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
            <div className="bp-value">{formatTime(pass.boardingAt)}</div>
          </div>
          <div>
            <div className="bp-label">Departs</div>
            <div className="bp-value">{formatTime(f.departureAt)}</div>
          </div>
          <div>
            <div className="bp-label">Ticket</div>
            <div className="bp-value">{pass.ticketNumber ?? "—"}</div>
          </div>
        </div>
      </div>
      <div className="boarding-pass-stub">
        <div>
          <div className="bp-label" style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--muted)" }}>Seat</div>
          <div className="bp-seat">{pass.seat ?? "Lap"}</div>
        </div>
        <div>
          <div className="bp-label" style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--muted)" }}>Gate</div>
          <div className="bp-value" style={{ fontWeight: 800, fontSize: "1.15rem" }}>{pass.gate}</div>
        </div>
        {qrImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="bp-qr" width={104} height={104} src={qrImage} alt="Boarding pass QR code — present at the gate" />
        ) : (
          <span style={{ fontSize: "0.72rem", color: "var(--muted)" }}>QR loading…</span>
        )}
        <span style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
          {pass.boardedAt ? `Boarded ✓ ${formatTime(pass.boardedAt)}` : "Checked in ✓"}
        </span>
      </div>
    </div>
  );
}

export default function ManagePage() {
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  const [reference, setReference] = useState("");
  const [surname, setSurname] = useState("");
  const [booking, setBooking] = useState<Booking | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  // Payment-return reconciliation: `confirming` while the backend is
  // asking the provider what actually happened; `awaitingRefAfterReturn`
  // when the customer came back from a gateway but we don't know which
  // booking (no ?ref= and no stash) — the next lookup then verifies.
  const [confirming, setConfirming] = useState(false);
  const [awaitingRefAfterReturn, setAwaitingRefAfterReturn] = useState(false);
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
    const params = new URLSearchParams(window.location.search);
    // Deep link from My bookings: /manage?ref=SKY-XXXXXX
    const refParam = params.get("ref");
    // A return from a hosted checkout carries the gateway's own params
    // (Flutterwave: status/tx_ref/transaction_id; Paystack: trxref).
    // Their presence — never their values — is the signal to reconcile:
    // the booking is only marked paid when the backend's verify call
    // gets provider evidence, so a "successful" in the URL is treated
    // as a claim to check, not a fact.
    const returnedFromGateway = Boolean(
      params.get("tx_ref") || params.get("transaction_id") || params.get("trxref"),
    );
    let stashed: string | null = null;
    try {
      stashed = window.sessionStorage.getItem(PAY_RETURN_REF_KEY);
    } catch {
      /* storage unavailable — the reference is asked for instead */
    }
    const knownRef = refParam ?? (returnedFromGateway ? stashed : null);
    if (returnedFromGateway) {
      // Consume the gateway params exactly once: strip them (keeping
      // ?ref=) so a refresh or a later unrelated lookup on this page
      // doesn't re-trigger verification, and drop the spent stash.
      const clean = new URLSearchParams(params);
      for (const key of ["status", "tx_ref", "transaction_id", "trxref", "reference"]) {
        clean.delete(key);
      }
      const qs = clean.toString();
      window.history.replaceState(null, "", qs ? `/manage?${qs}` : "/manage");
      try {
        window.sessionStorage.removeItem(PAY_RETURN_REF_KEY);
      } catch {
        /* ignore */
      }
    }
    if (knownRef) {
      setReference(knownRef.toUpperCase());
      if (returnedFromGateway) {
        void confirmPaymentFor(knownRef);
      } else {
        void doLookup(knownRef);
      }
    } else if (returnedFromGateway) {
      // Back from the gateway but the booking is unknown (e.g. the
      // checkout opened in another tab or browser): the next lookup
      // the customer submits verifies as part of retrieving.
      setAwaitingRefAfterReturn(true);
      setNotice(
        "Welcome back from the payment page. Enter your booking reference above and we'll confirm your payment with the provider straight away — a booking is only marked paid when the provider confirms it.",
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function doLookup(refValue: string): Promise<Booking | null> {
    setBusy(true);
    setError(null);
    setNotice(null);
    setBooking(null);
    setConfirmingCancel(false);
    try {
      const data = await api<Booking>("/api/bookings/lookup", {
        method: "POST",
        body: JSON.stringify({
          reference: refValue.trim().toUpperCase(),
          lastName: surname.trim() || booking?.passenger.lastName || undefined,
        }),
      });
      setBooking(data);
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't find that booking.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function lookup(e: React.FormEvent) {
    e.preventDefault();
    if (awaitingRefAfterReturn) {
      setAwaitingRefAfterReturn(false);
      await confirmPaymentFor(reference);
    } else {
      await doLookup(reference);
    }
  }

  async function checkIn() {
    if (!booking) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api<Booking>(`/api/bookings/${booking.reference}/check-in`, { method: "POST" });
      setBooking(data);
      setNotice(`You're checked in — seat ${data.checkIn?.seat}, gate ${data.checkIn?.gate}. Your boarding passes are below.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check-in failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  // Phase 5 — check in a single traveller; the response carries the
  // refreshed booking (with the new pass in boardingPasses).
  async function checkInPassenger(passengerId: string, firstName: string) {
    if (!booking) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api<{ boardingPass: BoardingPass; booking: Booking }>(
        `/api/bookings/${booking.reference}/passengers/${passengerId}/check-in`,
        { method: "POST" },
      );
      setBooking(data.booking);
      setNotice(
        `${firstName} is checked in — seat ${data.boardingPass.seat ?? "lap infant"}, gate ${data.boardingPass.gate}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check-in failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  // Phase 6 — payment actions. "Pay now" asks the backend to start
  // (or resume) the provider checkout: with a gateway configured it
  // redirects to the hosted checkout page; under the stub provider
  // the backend honestly reports that nothing is collected. "Check
  // status" is the server-side verify — the booking is only marked
  // paid when the provider confirms it.
  async function payNow() {
    if (!booking) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api<{ authorizationUrl: string | null; note?: string }>(
        `/api/bookings/${booking.reference}/pay`,
        { method: "POST" },
      );
      if (data.authorizationUrl) {
        // The gateway returns the customer to /manage with only its
        // own params — no booking reference — so leave ours behind
        // for the return page to reconcile against (see the mount
        // effect). If storage is unavailable the return page simply
        // asks for the reference and verifies on lookup instead.
        try {
          window.sessionStorage.setItem(PAY_RETURN_REF_KEY, booking.reference);
        } catch {
          /* storage unavailable */
        }
        window.location.assign(data.authorizationUrl);
        return;
      }
      setNotice(data.note ?? "No payment gateway is configured, so nothing was charged.");
      await doLookup(booking.reference);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payment could not be started.");
    } finally {
      setBusy(false);
    }
  }

  // Ask the backend to verify a booking's payment with the provider,
  // then re-read the booking so everything on screen is the backend's
  // state. Returns the backend-reported payment status (or null).
  // The verify endpoint is idempotent and applies a payment only on
  // genuine provider evidence (exact amount/currency match) — the
  // redirect params that brought the customer back are never trusted.
  async function verifyAndRefresh(refValue: string): Promise<string | null> {
    const result = await api<{ payment: { status: string } | null }>(
      `/api/bookings/${encodeURIComponent(refValue)}/pay/verify`,
      { method: "POST" },
    );
    await doLookup(refValue);
    return result.payment?.status ?? null;
  }

  async function verifyPayment() {
    if (!booking) return;
    setBusy(true);
    setError(null);
    try {
      const status = await verifyAndRefresh(booking.reference);
      setNotice(
        status === "PAID"
          ? "Payment confirmed by the provider — your tickets are now valid for travel."
          : "The provider has not confirmed a payment for this booking yet.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payment status could not be verified.");
    } finally {
      setBusy(false);
    }
  }

  // Return-from-checkout reconciliation: load the booking, and if its
  // payment is still unconfirmed but a gateway transaction exists,
  // verify it with the provider right away. Whatever the backend then
  // reports is what the customer sees — PAID is announced only when
  // the backend says PAID; a still-PENDING payment is stated plainly,
  // with the check-status button below as the way to check again.
  async function confirmPaymentFor(refValue: string) {
    setConfirming(true);
    setError(null);
    try {
      const data = await doLookup(refValue);
      if (!data) return; // the lookup already surfaced the error
      if (data.payment?.status === "PAID") {
        // Already reconciled (e.g. the webhook landed first).
        setNotice("Payment confirmed by the provider — your tickets are now valid for travel.");
        return;
      }
      const p = data.payment;
      if (
        p &&
        (p.status === "PENDING" || p.status === "FAILED") &&
        p.provider !== "STUB" &&
        p.providerReference
      ) {
        const status = await verifyAndRefresh(data.reference);
        setNotice(
          status === "PAID"
            ? "Payment confirmed by the provider — your tickets are now valid for travel."
            : "We've checked with the provider: this payment has not been confirmed yet. If you've just paid, give it a moment, then use “I have paid — check status” below to check again.",
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payment status could not be verified.");
    } finally {
      setConfirming(false);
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
            ? `Fare difference: ${formatMoney(diff, data.currency)}.`
            : diff < 0
              ? `Fare difference: −${formatMoney(Math.abs(diff), data.currency)}.`
              : "No fare difference.") +
          (data.modification?.paymentNote ? ` ${data.modification.paymentNote}` : ""),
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
      <p className="page-sub">Enter your booking reference (it looks like SKY-7K2QX9) and the lead passenger surname.</p>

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
          <label className="field">
            Lead passenger surname
            <input
              value={surname}
              onChange={(e) => setSurname(e.target.value)}
              placeholder="Surname"
              autoComplete="family-name"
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
      {confirming && (
        <div className="notice notice-sky" role="status">
          <span className="spinner" /> Confirming your payment with the provider…
        </div>
      )}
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
                  {booking.payment.collected ? (
                    <span className="badge badge-green">Paid via {booking.payment.provider}</span>
                  ) : booking.payment.provider === "STUB" ? (
                    <span className="badge badge-gold">Stub — no money collected (no gateway configured)</span>
                  ) : (
                    <span className="badge badge-amber">Not paid yet</span>
                  )}
                  {(booking.payment.status === "PENDING" || booking.payment.status === "FAILED") &&
                    booking.status !== "CANCELLED" && (
                      <div style={{ marginTop: "0.5rem", display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void payNow()}>
                          Pay now
                        </button>
                        {booking.payment.provider !== "STUB" && booking.payment.providerReference && (
                          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void verifyPayment()}>
                            I have paid — check status
                          </button>
                        )}
                      </div>
                    )}
                </>
              ) : (
                "—"
              )}
            </dd>
            {booking.tickets && booking.tickets.length > 0 && (
              <>
                <dt>E-tickets</dt>
                <dd>
                  <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
                    {booking.tickets.map((t) => (
                      <li key={t.ticketNumber}>
                        <strong>{t.ticketNumber}</strong>
                        {t.passenger ? ` — ${t.passenger.firstName} ${t.passenger.lastName}` : ""} ·{" "}
                        {formatMoney(t.fare.amount, t.fare.currency)} ·{" "}
                        {t.status === "VOID" ? (
                          <span className="badge badge-red">VOID</span>
                        ) : t.validForTravel ? (
                          <span className="badge badge-green">Valid for travel</span>
                        ) : (
                          <span className="badge badge-amber">
                            {t.payment?.provider === "STUB" ? "Payment not collected — stub" : "Payment not collected yet"}
                          </span>
                        )}{" "}
                        <a className="linklike" href={ticketPdfUrl(t.ticketNumber, booking.passenger.lastName)}>
                          Download PDF
                        </a>
                      </li>
                    ))}
                  </ul>
                  <span style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                    {booking.tickets[0]?.validityNote}
                    {booking.tickets[0]?.baggage ? ` Baggage: ${booking.tickets[0].baggage.summary}.` : ""}
                  </span>
                  <div style={{ marginTop: "0.5rem", display: "flex", gap: "0.8rem", flexWrap: "wrap" }}>
                    <a className="linklike" href={bookingTicketsPdfUrl(booking.reference, booking.passenger.lastName)}>
                      Download all tickets (PDF)
                    </a>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const deliveries = await resendTickets(booking.reference, booking.passenger.lastName);
                          const sent = deliveries.filter((d) => d.status === "SENT").length;
                          setNotice(sent > 0
                            ? "Your ticket has been resent by email/WhatsApp."
                            : "Resend recorded — delivery channels are not configured yet, so nothing was sent. Download the PDF above instead.");
                        } catch (err) {
                          setError(err instanceof Error ? err.message : "Resend failed.");
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Resend by email / WhatsApp
                    </button>
                  </div>
                </dd>
              </>
            )}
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

          {(booking.status === "CONFIRMED" || booking.status === "CHECKED_IN") && (
            <div style={{ marginTop: "1.2rem" }}>
              <h3 style={{ margin: "0 0 0.4rem" }}>Check-in &amp; boarding passes</h3>
              <p style={{ color: "var(--muted)", fontSize: "0.88rem", marginTop: 0 }}>
                {booking.checkInWindow?.state === "NOT_OPEN" &&
                  `Online check-in opens ${formatDate(booking.checkInWindow.opensAt)} at ${formatTime(booking.checkInWindow.opensAt)} — 48 hours before departure — and closes 60 minutes before the flight.`}
                {booking.checkInWindow?.state === "OPEN" &&
                  `Online check-in is open now and closes ${formatTime(booking.checkInWindow.closesAt)}. Seats picked at booking are kept; a traveller without one is assigned a seat in your cabin class.`}
                {booking.checkInWindow?.state === "CLOSED" &&
                  "Online check-in has closed for this flight (it closes 60 minutes before departure). Please check in at the airport."}
                {!booking.checkInWindow && "Each traveller checks in individually and gets their own boarding pass."}
              </p>
              <ul style={{ margin: "0.4rem 0 0", paddingLeft: "1.1rem" }}>
                {booking.passengers.map((p) => {
                  const pass = booking.boardingPasses?.find((bp) => bp.passenger?.id === p.id);
                  return (
                    <li key={p.id} style={{ marginBottom: "0.35rem" }}>
                      {p.firstName} {p.lastName} —{" "}
                      {pass ? (
                        <>
                          checked in · Seat {pass.seat ?? "lap infant"} · Gate {pass.gate}
                          {pass.boardedAt ? " · Boarded" : ""}
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy || booking.checkInWindow?.open === false}
                          onClick={() => void checkInPassenger(p.id, p.firstName)}
                        >
                          Check in {p.firstName}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {booking.passengers.length > 1 &&
                booking.status === "CONFIRMED" &&
                booking.checkInWindow?.open !== false && (
                  <button type="button" className="btn btn-primary" onClick={checkIn} disabled={busy} style={{ marginTop: "0.6rem" }}>
                    {busy ? "Checking in…" : "Check in everyone"}
                  </button>
                )}
            </div>
          )}

          {booking.boardingPasses?.map((pass) => (
            <BoardingPassCard key={pass.id} booking={booking} pass={pass} />
          ))}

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
                    leave seats to check-in. Any fare difference is shown before you confirm; an
                    unpaid payment follows the new total, and a paid booking is never silently
                    re-charged — differences on paid bookings settle through the refund flow.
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
