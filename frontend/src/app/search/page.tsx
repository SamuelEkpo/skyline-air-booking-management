"use client";

// Phase 3 — dedicated search results route. Same search call the
// homepage widget used (GET /api/flights/search with the same query
// params); filters/sort below operate only on the returned flights.
// Selecting a flight + cabin stores ids in sessionStorage and hands
// off to /booking/passengers — no booking is created here.
import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import FareCard from "../../components/FareCard";
import {
  Airport,
  FARE_CLASSES,
  FALLBACK_AIRPORTS,
  FareClass,
  Flight,
  api,
  airportCity,
  datePlus,
  fareClassLabel,
  fetchAirports,
  formatDate,
  formatMoney,
} from "../../lib/api";
import { BookingFlowState, SearchParams, loadFlow, saveFlow } from "../../lib/booking-flow";
import styles from "./search.module.css";

type TimeBucket = "any" | "morning" | "afternoon" | "evening";
type SortKey = "price" | "departure" | "duration";

function bucketOf(iso: string): Exclude<TimeBucket, "any"> {
  const h = new Date(iso).getHours();
  return h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
}

function SearchResults() {
  const router = useRouter();
  const params = useSearchParams();
  const search: SearchParams = useMemo(
    () => ({
      origin: (params.get("origin") ?? "LOS").toUpperCase(),
      destination: (params.get("destination") ?? "ABV").toUpperCase(),
      date: params.get("date") ?? datePlus(7),
      returnDate: params.get("returnDate") ?? datePlus(9),
      tripType: params.get("tripType") === "ROUND_TRIP" ? "ROUND_TRIP" : "ONE_WAY",
      passengers: Math.min(9, Math.max(1, Number(params.get("passengers") ?? 1) || 1)),
    }),
    [params],
  );

  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [outbound, setOutbound] = useState<Flight[]>([]);
  const [returnFlights, setReturnFlights] = useState<Flight[]>([]);
  const [selectedOut, setSelectedOut] = useState<Flight | null>(null);
  const [selectedRet, setSelectedRet] = useState<Flight | null>(null);
  const [fareClass, setFareClass] = useState<FareClass>("ECONOMY");

  // Filter rail state (client-side over returned data only).
  const [timeBucket, setTimeBucket] = useState<TimeBucket>("any");
  const [classFilter, setClassFilter] = useState<FareClass | "ANY">("ANY");
  const [maxPrice, setMaxPrice] = useState<number | null>(null);
  const [sort, setSort] = useState<SortKey>("price");

  useEffect(() => {
    fetchAirports().then(setAirports);
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    setSelectedOut(null);
    setSelectedRet(null);
    const qs = new URLSearchParams({
      origin: search.origin,
      destination: search.destination,
      date: search.date,
      tripType: search.tripType,
      passengers: String(search.passengers),
    });
    if (search.tripType === "ROUND_TRIP") qs.set("returnDate", search.returnDate);
    api<{ outbound: Flight[]; return: Flight[] }>(`/api/flights/search?${qs}`)
      .then((data) => {
        if (!live) return;
        setOutbound(data.outbound);
        setReturnFlights(data.return);
      })
      .catch((err) => {
        if (live) setError(err instanceof Error ? err.message : "Search failed. Please try again.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [search]);

  const priceCeiling = useMemo(() => {
    const all = [...outbound, ...returnFlights];
    return all.length ? Math.ceil(Math.max(...all.map((f) => Number(f.price)))) : 0;
  }, [outbound, returnFlights]);

  function applyFilters(list: Flight[]): Flight[] {
    const filtered = list.filter((f) => {
      if (timeBucket !== "any" && bucketOf(f.departureAt) !== timeBucket) return false;
      if (maxPrice !== null && Number(f.price) > maxPrice) return false;
      if (classFilter !== "ANY") {
        const info = f.fareClasses?.find((c) => c.fareClass === classFilter);
        if (!info || info.available < search.passengers) return false;
      }
      return true;
    });
    return [...filtered].sort((a, b) =>
      sort === "price"
        ? Number(a.price) - Number(b.price)
        : sort === "duration"
          ? a.durationMinutes - b.durationMinutes
          : +new Date(a.departureAt) - +new Date(b.departureAt),
    );
  }

  const shownOut = applyFilters(outbound);
  const shownRet = applyFilters(returnFlights);
  const currency = selectedOut?.currency ?? outbound[0]?.currency ?? "NGN";
  const classFare = (f: Flight | null) =>
    f ? Number(f.fareClasses?.find((c) => c.fareClass === fareClass)?.price ?? f.price) : 0;
  const estimatedTotal =
    (classFare(selectedOut) + (search.tripType === "ROUND_TRIP" ? classFare(selectedRet) : 0)) *
    search.passengers;
  const needsReturn = search.tripType === "ROUND_TRIP" && returnFlights.length > 0 && !selectedRet;
  const canContinue = Boolean(selectedOut) && !needsReturn;

  function pickOut(flight: Flight, cls: FareClass) {
    setSelectedOut(flight);
    setFareClass(cls);
  }
  function pickRet(flight: Flight, cls: FareClass) {
    setSelectedRet(flight);
    setFareClass(cls);
  }

  function continueToBooking() {
    if (!selectedOut) return;
    const prev = loadFlow();
    const sameTrip =
      prev &&
      prev.search.origin === search.origin &&
      prev.search.destination === search.destination &&
      prev.search.date === search.date &&
      prev.outboundId === selectedOut.id;
    const state: BookingFlowState = {
      search,
      outboundId: selectedOut.id,
      returnId: search.tripType === "ROUND_TRIP" ? (selectedRet?.id ?? null) : null,
      fareClass,
      travellers: sameTrip
        ? prev.travellers
        : Array.from({ length: search.passengers }, () => ({
            firstName: "",
            lastName: "",
            type: "ADULT" as const,
          })),
      email: sameTrip ? prev.email : "",
      phone: sameTrip ? prev.phone : "",
      seats: sameTrip && prev.fareClass === fareClass ? prev.seats : [],
      bookings: null,
      paymentNote: null,
    };
    saveFlow(state);
    router.push("/booking/passengers");
  }

  const legHeading = (from: string, to: string, count: number, date: string, label: string) => (
    <div className="results-heading">
      <h2>
        {airportCity(airports, from)} → {airportCity(airports, to)}
      </h2>
      <span>
        {label} · {count} flight{count === 1 ? "" : "s"} · {formatDate(date)} · {search.passengers}{" "}
        passenger{search.passengers === 1 ? "" : "s"}
      </span>
    </div>
  );

  return (
    <main className="container" id="main">
      <h1 className="page-title">
        {airportCity(airports, search.origin)} to {airportCity(airports, search.destination)}
      </h1>
      <p className="page-sub">
        {search.tripType === "ROUND_TRIP" ? "Round trip" : "One way"} · {formatDate(search.date)}
        {search.tripType === "ROUND_TRIP" && <> → {formatDate(search.returnDate)}</>} ·{" "}
        {search.passengers} passenger{search.passengers === 1 ? "" : "s"} ·{" "}
        <Link href="/#book">Change search</Link>
      </p>

      <div className={styles.layout}>
        <aside className={styles.rail} aria-label="Filter results">
          <h2 className={styles.railTitle}>Filters</h2>

          <fieldset className={styles.group}>
            <legend>Stops</legend>
            <label className={styles.check}>
              <input type="checkbox" checked disabled /> Non-stop
            </label>
            <p className={styles.note}>Every flight in these results is non-stop — Skyline schedules no connecting legs on this search.</p>
          </fieldset>

          <fieldset className={styles.group}>
            <legend>Cabin class available</legend>
            <label className={styles.check}>
              <input
                type="radio"
                name="class-filter"
                checked={classFilter === "ANY"}
                onChange={() => setClassFilter("ANY")}
              />{" "}
              Any class
            </label>
            {FARE_CLASSES.map((c) => (
              <label key={c.value} className={styles.check}>
                <input
                  type="radio"
                  name="class-filter"
                  checked={classFilter === c.value}
                  onChange={() => setClassFilter(c.value)}
                />{" "}
                {c.label}
              </label>
            ))}
          </fieldset>

          <fieldset className={styles.group}>
            <legend>Departure time</legend>
            {(
              [
                ["any", "Any time"],
                ["morning", "Morning (before 12:00)"],
                ["afternoon", "Afternoon (12:00–18:00)"],
                ["evening", "Evening (after 18:00)"],
              ] as [TimeBucket, string][]
            ).map(([value, label]) => (
              <label key={value} className={styles.check}>
                <input
                  type="radio"
                  name="time-filter"
                  checked={timeBucket === value}
                  onChange={() => setTimeBucket(value)}
                />{" "}
                {label}
              </label>
            ))}
          </fieldset>

          {priceCeiling > 0 && (
            <fieldset className={styles.group}>
              <legend>Max Economy fare</legend>
              <input
                type="range"
                className={styles.range}
                min={0}
                max={priceCeiling}
                step={1000}
                value={maxPrice ?? priceCeiling}
                onChange={(e) => setMaxPrice(Number(e.target.value))}
                aria-label="Maximum Economy fare per passenger"
              />
              <p className={styles.note}>
                Up to {formatMoney(maxPrice ?? priceCeiling, currency)} per passenger
                {maxPrice !== null && (
                  <>
                    {" · "}
                    <button type="button" className="linklike" onClick={() => setMaxPrice(null)}>
                      Clear
                    </button>
                  </>
                )}
              </p>
            </fieldset>
          )}

          <fieldset className={styles.group}>
            <legend>Sort by</legend>
            <select
              className={styles.sort}
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              aria-label="Sort results"
            >
              <option value="price">Lowest price</option>
              <option value="departure">Earliest departure</option>
              <option value="duration">Shortest duration</option>
            </select>
          </fieldset>
        </aside>

        <section className={styles.results} aria-live="polite">
          {error && <div className="error-box">{error}</div>}
          {loading && (
            <div className="skeleton-stack" aria-label="Loading results">
              <div className="skeleton" />
              <div className="skeleton" />
              <div className="skeleton" />
            </div>
          )}

          {!loading && !error && (
            <>
              {legHeading(search.origin, search.destination, shownOut.length, search.date, "Outbound")}
              {outbound.length === 0 && (
                <div className="empty-state">
                  No flights on this route for that date yet. Try another date — we fly most routes daily.{" "}
                  <Link href="/#book">Search again</Link>
                </div>
              )}
              {outbound.length > 0 && shownOut.length === 0 && (
                <div className="empty-state">No flights match those filters. Loosen a filter to see more.</div>
              )}
              {shownOut.map((f) => (
                <FareCard
                  key={f.id}
                  flight={f}
                  airports={airports}
                  passengers={search.passengers}
                  selected={selectedOut?.id === f.id}
                  selectedClass={fareClass}
                  onSelect={() => pickOut(f, "ECONOMY")}
                  onSelectClass={(cls) => pickOut(f, cls)}
                />
              ))}

              {search.tripType === "ROUND_TRIP" && (
                <>
                  {legHeading(search.destination, search.origin, shownRet.length, search.returnDate, "Return")}
                  {returnFlights.length === 0 && (
                    <div className="empty-state">
                      No return flights on {formatDate(search.returnDate)} yet. You can continue with the
                      outbound flight only, or <Link href="/#book">search different dates</Link>.
                    </div>
                  )}
                  {returnFlights.length > 0 && shownRet.length === 0 && (
                    <div className="empty-state">No return flights match those filters.</div>
                  )}
                  {shownRet.map((f) => (
                    <FareCard
                      key={f.id}
                      flight={f}
                      airports={airports}
                      passengers={search.passengers}
                      selected={selectedRet?.id === f.id}
                      selectedClass={fareClass}
                      onSelect={() => pickRet(f, "ECONOMY")}
                      onSelectClass={(cls) => pickRet(f, cls)}
                    />
                  ))}
                  <p className="muted-note">
                    One cabin class applies to both legs of a round trip — picking a class on either leg
                    sets it for the whole booking.
                  </p>
                </>
              )}
            </>
          )}
        </section>
      </div>

      {selectedOut && (
        <div className={styles.stickyBar} role="region" aria-label="Selected flights summary">
          <div className={styles.stickyText}>
            <strong>
              {selectedOut.flightNumber} {selectedOut.origin} → {selectedOut.destination}
              {selectedRet && (
                <>
                  {" · "}
                  {selectedRet.flightNumber} {selectedRet.origin} → {selectedRet.destination}
                </>
              )}
            </strong>
            <span>
              {fareClassLabel(fareClass)} · {search.passengers} passenger
              {search.passengers === 1 ? "" : "s"} · estimated total{" "}
              <strong>{formatMoney(estimatedTotal, currency)}</strong>
              {needsReturn && " · pick a return flight to continue"}
            </span>
          </div>
          <button type="button" className="btn btn-primary btn-auto" disabled={!canContinue} onClick={continueToBooking}>
            Continue to passengers →
          </button>
        </div>
      )}
    </main>
  );
}

export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <main className="container" id="main">
          <div className="skeleton-stack" aria-label="Loading search">
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        </main>
      }
    >
      <SearchResults />
    </Suspense>
  );
}
