"use client";

// Phase 3 — stepped checkout, one URL per step:
//   /booking/passengers -> /booking/seats -> /booking/extras
//   -> /booking/payment -> /booking/confirmation
//
// Logic preservation: the booking submission below is the old
// homepage submitBooking() verbatim (same POST /api/bookings payload,
// duplicate-booking override, return-leg handling, seat attachment),
// and payment reuses the manage page's payNow() flow verbatim
// (POST /api/bookings/:ref/pay, sessionStorage stash, redirect to the
// gateway's hosted checkout — Flutterwave TEST / Paystack / stub,
// exactly as the backend is configured). Flights are re-fetched by id
// on every step so fares and inventory are live, and flow state in
// sessionStorage makes back/refresh safe. Guest-first: no account is
// required at any step.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import SeatMapPicker from "../SeatMap";
import BoardingPassCard from "../BoardingPass";
import {
  Airport,
  Booking,
  FALLBACK_AIRPORTS,
  FARE_CLASSES,
  FareClass,
  Flight,
  PASSENGER_TYPES,
  PassengerType,
  SeatMap,
  api,
  airportCity,
  bookingTicketsPdfUrl,
  fareClassLabel,
  fetchAirports,
  formatDate,
  formatMoney,
  formatTime,
  ticketPdfUrl,
} from "../../lib/api";
import {
  BookingFlowState,
  PAY_RETURN_REF_KEY,
  RESTRICTED_BAGGAGE_NOTICE,
  Traveller,
  baggageForTraveller,
  clearFlow,
  estimateTotal,
  loadFlow,
  saveFlow,
  searchHref,
} from "../../lib/booking-flow";
import styles from "./booking.module.css";

export type CheckoutStep = "passengers" | "seats" | "extras" | "payment" | "confirmation";

const STEPS: { key: CheckoutStep; label: string }[] = [
  { key: "passengers", label: "Passengers" },
  { key: "seats", label: "Seats" },
  { key: "extras", label: "Baggage" },
  { key: "payment", label: "Payment" },
  { key: "confirmation", label: "Confirmed" },
];

export default function Checkout({ step }: { step: CheckoutStep }) {
  const router = useRouter();
  const [flow, setFlow] = useState<BookingFlowState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  const [outbound, setOutbound] = useState<Flight | null>(null);
  const [returnFlight, setReturnFlight] = useState<Flight | null>(null);
  const [flightError, setFlightError] = useState<string | null>(null);
  const [seatMap, setSeatMap] = useState<SeatMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [duplicate, setDuplicate] = useState<{ message: string; duplicateOf?: string } | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    fetchAirports().then(setAirports);
    setFlow(loadFlow());
    setLoaded(true);
  }, []);

  const update = useCallback((patch: Partial<BookingFlowState>) => {
    setFlow((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      saveFlow(next);
      return next;
    });
  }, []);

  // Re-fetch the chosen flights by id (live fares/inventory).
  useEffect(() => {
    if (!flow?.outboundId) return;
    let live = true;
    api<Flight>(`/api/flights/${flow.outboundId}`)
      .then((f) => live && setOutbound(f))
      .catch(() => live && setFlightError("We couldn't reload your selected flight. Please search again."));
    if (flow.returnId) {
      api<Flight>(`/api/flights/${flow.returnId}`)
        .then((f) => live && setReturnFlight(f))
        .catch(() => live && setFlightError("We couldn't reload your return flight. Please search again."));
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow?.outboundId, flow?.returnId]);

  // Seat map for the outbound flight (same endpoint as before).
  useEffect(() => {
    if (step !== "seats" || !flow?.outboundId) return;
    let live = true;
    api<SeatMap>(`/api/flights/${flow.outboundId}/seats`)
      .then((m) => live && setSeatMap(m))
      .catch(() => live && setSeatMap(null));
    return () => {
      live = false;
    };
  }, [step, flow?.outboundId]);

  const travellers = useMemo(() => flow?.travellers ?? [], [flow]);
  const seatedCount = travellers.filter((t) => t.type !== "INFANT").length;
  const currency = outbound?.currency ?? "NGN";
  const total = flow ? estimateTotal(outbound, returnFlight, flow.fareClass, travellers) : 0;
  const stepIndex = STEPS.findIndex((s) => s.key === step);

  function setTraveller(i: number, patch: Partial<Traveller>) {
    if (!flow) return;
    update({ travellers: flow.travellers.map((t, idx) => (idx === i ? { ...t, ...patch } : t)) });
  }

  function toggleSeat(seat: string) {
    if (!flow) return;
    const prev = flow.seats;
    if (prev.includes(seat)) update({ seats: prev.filter((s) => s !== seat) });
    else if (prev.length < seatedCount) update({ seats: [...prev, seat] });
  }

  // --- passengers-step validation (inline; server re-validates) ---
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(flow?.email ?? "");
  const infants = travellers.filter((t) => t.type === "INFANT").length;
  const adults = travellers.filter((t) => t.type === "ADULT").length;
  const nameError = (t: Traveller) =>
    touched && (!t.firstName.trim() || !t.lastName.trim()) ? "Enter the traveller's full name as on their ID." : null;
  const passengersValid =
    travellers.length > 0 &&
    travellers.every((t) => t.firstName.trim() && t.lastName.trim()) &&
    emailValid &&
    infants <= adults;

  // --- booking submission: verbatim from the old homepage flow ---
  async function submitBooking(allowDuplicate: boolean) {
    if (!flow || !outbound) return;
    setBusy(true);
    setError(null);
    try {
      // The booker/contact is the first traveller; seat picks attach to
      // seated travellers in order (infants hold no seat). The return
      // leg books the same travellers and class; seats there are
      // assigned at check-in.
      const contact = {
        firstName: travellers[0]?.firstName ?? "",
        lastName: travellers[0]?.lastName ?? "",
        email: flow.email,
        phone: flow.phone || undefined,
      };
      let seatedIdx = -1;
      const paxWithSeats = travellers.map((t) => {
        if (t.type === "INFANT") return { ...t };
        seatedIdx += 1;
        const seat = flow.seats[seatedIdx];
        return seat ? { ...t, seat } : { ...t };
      });
      const paxNoSeats = travellers.map((t) => ({ ...t }));
      const made: Booking[] = [];
      made.push(
        await api<Booking>("/api/bookings", {
          method: "POST",
          body: JSON.stringify({
            flightId: outbound.id,
            fareClass: flow.fareClass,
            passengers: paxWithSeats,
            passenger: contact,
            allowDuplicate: allowDuplicate || undefined,
          }),
        }),
      );
      if (flow.search.tripType === "ROUND_TRIP" && returnFlight) {
        made.push(
          await api<Booking>("/api/bookings", {
            method: "POST",
            body: JSON.stringify({
              flightId: returnFlight.id,
              fareClass: flow.fareClass,
              passengers: paxNoSeats,
              passenger: contact,
              allowDuplicate: allowDuplicate || undefined,
            }),
          }),
        );
      }
      update({ bookings: made });
      setDuplicate(null);
      setNotice(
        "Your booking is confirmed and your seats are held. Pay now below, or continue — you can also pay later from Manage booking.",
      );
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
      setBusy(false);
    }
  }

  // --- payment: verbatim payNow() flow from the manage page ---
  async function payNow(booking: Booking) {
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
        // for the return page to reconcile against. If storage is
        // unavailable the return page simply asks for the reference
        // and verifies on lookup instead.
        try {
          window.sessionStorage.setItem(PAY_RETURN_REF_KEY, booking.reference);
        } catch {
          /* storage unavailable */
        }
        window.location.assign(data.authorizationUrl);
        return;
      }
      const note = data.note ?? "No payment gateway is configured, so nothing was charged.";
      update({ paymentNote: note });
      setNotice(note);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payment could not be started.");
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) {
    return (
      <main className="container" id="main">
        <div className="skeleton-stack" aria-label="Loading checkout">
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      </main>
    );
  }

  if (!flow || !flow.outboundId || (step === "confirmation" && !flow.bookings)) {
    return (
      <main className="container" id="main">
        <h1 className="page-title">Your booking session</h1>
        <div className="empty-state">
          {step === "confirmation"
            ? "There's no completed booking in this session. If you've already booked, retrieve it with your reference."
            : "No flight is selected yet — search first, pick a flight and cabin, and we'll bring you back here."}{" "}
          <Link href="/#book">Search flights</Link> · <Link href="/manage">Manage a booking</Link>
        </div>
      </main>
    );
  }

  const summary = (
    <aside className={styles.summary} aria-label="Trip summary">
      <h2 className={styles.summaryTitle}>Trip summary</h2>
      {outbound ? (
        <>
          {[outbound, ...(returnFlight ? [returnFlight] : [])].map((f, i) => (
            <div key={f.id} className={styles.summaryLeg}>
              <span className={styles.summaryRoute}>
                {airportCity(airports, f.origin)} ({f.origin}) → {airportCity(airports, f.destination)} (
                {f.destination})
              </span>
              <span className={styles.summaryMeta}>
                {i === 0 ? "Outbound" : "Return"} · {f.flightNumber} · {formatDate(f.departureAt)} ·{" "}
                {formatTime(f.departureAt)}–{formatTime(f.arrivalAt)}
              </span>
            </div>
          ))}
          <dl className={styles.summaryList}>
            <dt>Cabin</dt>
            <dd>{fareClassLabel(flow.fareClass)}</dd>
            <dt>Travellers</dt>
            <dd>
              {travellers.length} ({travellers.map((t) => t.type.toLowerCase()).join(", ")})
            </dd>
            <dt>Seats</dt>
            <dd>{flow.seats.length ? flow.seats.join(", ") : "Assigned at check-in"}</dd>
          </dl>
          <div className={styles.summaryTotal}>
            <span>{flow.bookings ? "Booked total" : "Estimated total"}</span>
            <strong>
              {flow.bookings
                ? formatMoney(
                    flow.bookings.reduce((s, b) => s + Number(b.totalAmount), 0),
                    flow.bookings[0].currency,
                  )
                : formatMoney(total, currency)}
            </strong>
          </div>
          {!flow.bookings && (
            <p className={styles.summaryNote}>
              Estimate from published class fares (child 75%, infant 10%). The exact total is confirmed by
              the server when you book — no surprise fees are added later.
            </p>
          )}
        </>
      ) : (
        <p className={styles.summaryNote}>{flightError ?? "Loading your flight…"}</p>
      )}
    </aside>
  );

  return (
    <main className="container" id="main">
      <h1 className="page-title">Complete your booking</h1>
      <p className="page-sub">
        Guest checkout — no account needed.{" "}
        <Link href={searchHref(flow.search)}>Back to flight results</Link>
      </p>

      <ol className={styles.stepper} aria-label="Checkout progress">
        {STEPS.map((s, i) => (
          <li
            key={s.key}
            className={`${styles.step}${i === stepIndex ? ` ${styles.active}` : ""}${i < stepIndex ? ` ${styles.done}` : ""}`}
            aria-current={i === stepIndex ? "step" : undefined}
          >
            <span className={styles.dot}>{i < stepIndex ? "✓" : i + 1}</span>
            {s.label}
          </li>
        ))}
      </ol>

      {error && <div className="error-box">{error}</div>}
      {flightError && <div className="error-box">{flightError}</div>}
      {notice && step !== "confirmation" && (
        <div className="notice notice-sky" role="status">
          {notice}
        </div>
      )}

      <div className={styles.layout}>
        <section className={styles.main}>
          {step === "passengers" && (
            <form
              className="panel"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                setTouched(true);
                if (passengersValid) router.push("/booking/seats");
              }}
            >
              <h2>Passenger details</h2>
              <p className="panel-sub">Names as they appear on each traveller&apos;s ID.</p>
              <div className="form-grid">
                <label className="field">
                  Cabin class
                  <select
                    value={flow.fareClass}
                    onChange={(e) => update({ fareClass: e.target.value as FareClass, seats: [] })}
                  >
                    {FARE_CLASSES.map((c) => {
                      const info = outbound?.fareClasses?.find((x) => x.fareClass === c.value);
                      const soldOut = info ? info.available < seatedCount : false;
                      return (
                        <option key={c.value} value={c.value} disabled={soldOut}>
                          {c.label}
                          {info
                            ? ` — ${formatMoney(info.price, currency)} per adult${soldOut ? " (sold out)" : ` · ${info.available} left`}`
                            : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
                <label className="field">
                  Contact email
                  <input
                    type="email"
                    value={flow.email}
                    onChange={(e) => update({ email: e.target.value })}
                    autoComplete="email"
                    aria-invalid={touched && !emailValid}
                  />
                  {touched && !emailValid && (
                    <span className={styles.fieldError}>Enter a valid email — your e-ticket goes here.</span>
                  )}
                </label>
                <label className="field">
                  Contact phone (optional)
                  <input
                    type="tel"
                    value={flow.phone}
                    onChange={(e) => update({ phone: e.target.value })}
                    autoComplete="tel"
                  />
                </label>
              </div>

              {travellers.map((t, i) => (
                <div className="form-grid form-grid-spaced" key={i}>
                  <label className="field">
                    Passenger {i + 1} — first name
                    <input
                      value={t.firstName}
                      onChange={(e) => setTraveller(i, { firstName: e.target.value })}
                      autoComplete={i === 0 ? "given-name" : "off"}
                      aria-invalid={Boolean(nameError(t))}
                    />
                  </label>
                  <label className="field">
                    Passenger {i + 1} — last name
                    <input
                      value={t.lastName}
                      onChange={(e) => setTraveller(i, { lastName: e.target.value })}
                      autoComplete={i === 0 ? "family-name" : "off"}
                      aria-invalid={Boolean(nameError(t))}
                    />
                    {nameError(t) && <span className={styles.fieldError}>{nameError(t)}</span>}
                  </label>
                  <label className="field">
                    Passenger {i + 1} — type
                    <select
                      value={t.type}
                      onChange={(e) => setTraveller(i, { type: e.target.value as PassengerType })}
                    >
                      {PASSENGER_TYPES.map((pt) => (
                        <option key={pt.value} value={pt.value}>
                          {pt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ))}
              {touched && infants > adults && (
                <div className="error-box">Each infant travels on an adult&apos;s lap — one infant per adult.</div>
              )}
              <p className="muted-note">
                Children pay 75% of the class fare; infants pay 10% and travel on an adult&apos;s lap (no
                seat, one infant per adult). These are Skyline&apos;s published fare rules — the server
                applies them and the confirmation shows the exact total.
              </p>
              <div className={styles.actions}>
                <Link className="btn btn-ghost btn-auto" href={searchHref(flow.search)}>
                  ← Flights
                </Link>
                <button type="submit" className="btn btn-primary btn-auto">
                  Continue to seats →
                </button>
              </div>
            </form>
          )}

          {step === "seats" && (
            <div className="panel">
              <h2>Choose your seats</h2>
              <p className="panel-sub">
                {outbound
                  ? `${outbound.flightNumber}: ${outbound.origin} → ${outbound.destination} · ${formatDate(outbound.departureAt)}`
                  : "Loading flight…"}
              </p>
              {seatMap && seatedCount > 0 ? (
                <SeatMapPicker
                  map={seatMap}
                  fareClass={flow.fareClass}
                  selected={flow.seats}
                  max={seatedCount}
                  onToggle={toggleSeat}
                />
              ) : (
                <p className="muted-note">
                  {seatedCount === 0
                    ? "Lap infants don't need a seat."
                    : "The seat map couldn't be loaded — seats will be assigned at check-in."}
                </p>
              )}
              {returnFlight && (
                <p className="muted-note">
                  Seat picks apply to the outbound flight; return seats are assigned at check-in.
                </p>
              )}
              <div className={styles.actions}>
                <Link className="btn btn-ghost btn-auto" href="/booking/passengers">
                  ← Passengers
                </Link>
                <button type="button" className="btn btn-primary btn-auto" onClick={() => router.push("/booking/extras")}>
                  {flow.seats.length ? "Continue to baggage →" : "Skip — assign at check-in →"}
                </button>
              </div>
            </div>
          )}

          {step === "extras" && (
            <div className="panel">
              <h2>Baggage &amp; extras</h2>
              <p className="panel-sub">
                Your {fareClassLabel(flow.fareClass)} fare already includes the allowance below — it is
                printed on your e-ticket.
              </p>
              <ul className={styles.baggageList}>
                {travellers.map((t, i) => (
                  <li key={i}>
                    <strong>
                      {t.firstName || `Passenger ${i + 1}`} {t.lastName}
                    </strong>{" "}
                    <span className={styles.baggageMeta}>
                      {PASSENGER_TYPES.find((pt) => pt.value === t.type)?.label} ·{" "}
                      {baggageForTraveller(flow.fareClass, t.type)}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="notice notice-sky">
                Paid extras such as additional bags aren&apos;t sold online yet — excess baggage is charged
                at check-in. Nothing is added to your total on this step.
              </div>
              <p className="muted-note">{RESTRICTED_BAGGAGE_NOTICE}</p>
              <div className={styles.actions}>
                <Link className="btn btn-ghost btn-auto" href="/booking/seats">
                  ← Seats
                </Link>
                <button type="button" className="btn btn-primary btn-auto" onClick={() => router.push("/booking/payment")}>
                  Continue to payment →
                </button>
              </div>
            </div>
          )}

          {step === "payment" && (
            <div className="panel">
              <h2>Review &amp; payment</h2>
              {!flow.bookings ? (
                <>
                  <p className="panel-sub">
                    Confirming holds your seats immediately and creates your booking reference. Payment is
                    then taken through our payment provider&apos;s hosted checkout — card details never touch
                    this site.
                  </p>
                  <dl className="detail-list">
                    <dt>Travellers</dt>
                    <dd>
                      {travellers
                        .map((t) => `${t.firstName} ${t.lastName} (${t.type.toLowerCase()})`)
                        .join(", ")}
                    </dd>
                    <dt>Contact</dt>
                    <dd>
                      {flow.email}
                      {flow.phone ? ` · ${flow.phone}` : ""}
                    </dd>
                    <dt>Seats</dt>
                    <dd>{flow.seats.length ? flow.seats.join(", ") : "Assigned at check-in"}</dd>
                    <dt>Estimated total</dt>
                    <dd>{formatMoney(total, currency)}</dd>
                  </dl>
                  {duplicate && (
                    <div className="notice notice-amber notice-row" role="alert">
                      <span className="notice-strong">{duplicate.message}</span>
                      <button
                        type="button"
                        className="btn btn-gold btn-sm"
                        disabled={busy}
                        onClick={() => void submitBooking(true)}
                      >
                        Book anyway
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDuplicate(null)}>
                        Review details
                      </button>
                    </div>
                  )}
                  <div className={styles.actions}>
                    <Link className="btn btn-ghost btn-auto" href="/booking/extras">
                      ← Baggage
                    </Link>
                    <button
                      type="button"
                      className="btn btn-primary btn-auto"
                      disabled={busy || !outbound}
                      onClick={() => void submitBooking(false)}
                    >
                      {busy ? (
                        <>
                          <span className="spinner" /> Confirming…
                        </>
                      ) : (
                        `Confirm booking — ${formatMoney(total, currency)}`
                      )}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="panel-sub">
                    Booking{flow.bookings.length > 1 ? "s" : ""} confirmed:{" "}
                    <strong>{flow.bookings.map((b) => b.reference).join(", ")}</strong>. Pay now to make your
                    e-ticket{flow.bookings.length > 1 ? "s" : ""} valid for travel, or continue and pay later
                    from Manage booking.
                  </p>
                  {flow.bookings.map((b) => (
                    <div key={b.reference} className={styles.payRow}>
                      <span>
                        <strong>{b.reference}</strong> · {b.flight.flightNumber} {b.flight.origin} →{" "}
                        {b.flight.destination} · {formatMoney(b.totalAmount, b.currency)}
                        {b.payment && (
                          <>
                            {" "}
                            <span className={`badge ${b.payment.collected ? "badge-green" : "badge-amber"}`}>
                              {b.payment.collected
                                ? `Paid via ${b.payment.provider}`
                                : b.payment.provider === "STUB"
                                  ? "No gateway configured — nothing collected"
                                  : "Not paid yet"}
                            </span>
                          </>
                        )}
                      </span>
                      {!b.payment?.collected && (
                        <button
                          type="button"
                          className="btn btn-gold btn-sm"
                          disabled={busy}
                          onClick={() => void payNow(b)}
                        >
                          Pay now
                        </button>
                      )}
                    </div>
                  ))}
                  {flow.paymentNote && <div className="notice notice-amber">{flow.paymentNote}</div>}
                  <div className={styles.actions}>
                    <span />
                    <button
                      type="button"
                      className="btn btn-primary btn-auto"
                      onClick={() => router.push("/booking/confirmation")}
                    >
                      Continue to confirmation →
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {step === "confirmation" && flow.bookings && (
            <section className="panel confirmation">
              <div className="confirm-check">✓</div>
              <h2 className="confirm-title">You&apos;re booked, {flow.bookings[0].passenger.firstName}!</h2>
              <p className="confirm-sub">
                Keep your booking reference{flow.bookings.length > 1 ? "s" : ""} — you&apos;ll need{" "}
                {flow.bookings.length > 1 ? "them" : "it"} to manage your trip and check in.
              </p>
              {flow.paymentNote && <div className="notice notice-amber">{flow.paymentNote}</div>}
              {flow.bookings.map((b) => (
                <div key={b.reference} className={styles.confirmBlock}>
                  <div className={styles.passVisual} aria-label={`Booking summary for ${b.reference}`}>
                    <div className={styles.passHead}>
                      <span>E-TICKET / BOOKING SUMMARY</span>
                      <span className={`badge ${b.status === "CANCELLED" ? "badge-red" : "badge-green"}`}>
                        {b.status}
                      </span>
                    </div>
                    <div className={styles.passRoute}>
                      <span>
                        <strong>{b.flight.origin}</strong>
                        <small>{airportCity(airports, b.flight.origin)}</small>
                      </span>
                      <span className={styles.passPlane} aria-hidden="true">
                        ✈
                      </span>
                      <span>
                        <strong>{b.flight.destination}</strong>
                        <small>{airportCity(airports, b.flight.destination)}</small>
                      </span>
                    </div>
                    <dl className={styles.passGrid}>
                      <div>
                        <dt>Reference</dt>
                        <dd className={styles.passRef}>{b.reference}</dd>
                      </div>
                      <div>
                        <dt>Flight</dt>
                        <dd>{b.flight.flightNumber}</dd>
                      </div>
                      <div>
                        <dt>Departs</dt>
                        <dd>
                          {formatDate(b.flight.departureAt)} · {formatTime(b.flight.departureAt)}
                        </dd>
                      </div>
                      <div>
                        <dt>Class</dt>
                        <dd>{fareClassLabel(b.fareClass)}</dd>
                      </div>
                      <div>
                        <dt>Total</dt>
                        <dd>
                          {formatMoney(b.totalAmount, b.currency)}{" "}
                          {b.payment?.collected ? (
                            <span className="badge badge-green">Paid via {b.payment.provider}</span>
                          ) : (
                            <span className="badge badge-gold">
                              {b.payment?.provider === "STUB"
                                ? "Payment not collected — no gateway configured"
                                : "Payment not collected yet"}
                            </span>
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Check-in</dt>
                        <dd>Opens 48 hours before departure</dd>
                      </div>
                    </dl>
                    <ul className={styles.passTravellers}>
                      {(b.passengers ?? []).map((p) => (
                        <li key={p.id}>
                          {p.firstName} {p.lastName} —{" "}
                          {PASSENGER_TYPES.find((pt) => pt.value === p.type)?.label ?? p.type}
                          {p.seat
                            ? ` · Seat ${p.seat}`
                            : p.type === "INFANT"
                              ? " · Lap infant"
                              : " · Seat at check-in"}
                          {" · "}
                          {formatMoney(p.fareAmount, b.currency)}
                        </li>
                      ))}
                    </ul>
                  </div>

                  {b.tickets && b.tickets.length > 0 && (
                    <div className={styles.ticketLinks}>
                      {b.tickets.map((t) => (
                        <span key={t.ticketNumber}>
                          E-ticket <strong>{t.ticketNumber}</strong>{" "}
                          {t.validForTravel ? (
                            <span className="badge badge-green">Valid for travel</span>
                          ) : (
                            <span className="badge badge-amber">{t.validityNote}</span>
                          )}{" "}
                          <a className="linklike" href={ticketPdfUrl(t.ticketNumber, b.passenger.lastName)}>
                            Download PDF
                          </a>
                        </span>
                      ))}
                      <a className="linklike" href={bookingTicketsPdfUrl(b.reference, b.passenger.lastName)}>
                        Download all tickets (PDF)
                      </a>
                    </div>
                  )}
                  {b.boardingPasses?.map((pass) => (
                    <BoardingPassCard key={pass.id} booking={b} pass={pass} />
                  ))}
                </div>
              ))}
              <div className="confirm-actions">
                <Link className="btn btn-primary btn-auto" href={`/manage?ref=${flow.bookings[0].reference}`}>
                  Manage / check in
                </Link>
                <button
                  type="button"
                  className="btn btn-ghost btn-auto"
                  onClick={() => {
                    clearFlow();
                    router.push("/#book");
                  }}
                >
                  Book another flight
                </button>
              </div>
            </section>
          )}
        </section>
        {summary}
      </div>
    </main>
  );
}
