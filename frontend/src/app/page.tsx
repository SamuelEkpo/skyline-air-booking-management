"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FlightBoard, LiveBoard, fetchBoard } from "../components/live";
import { DestinationCard, OfferCard } from "../components/cards";
import { CABIN_IMAGES, EXPERIENCE_IMAGES, HERO_IMAGE } from "../lib/images";
import {
  Airport,
  FareClass,
  Flight,
  api,
  airportCity,
  datePlus,
  FARE_CLASSES,
  fetchAirports,
  formatDate,
  formatDuration,
  formatMoney,
  FALLBACK_AIRPORTS,
} from "../lib/api";
import { searchHref } from "../lib/booking-flow";

export default function HomePage() {
  const router = useRouter();
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);
  // Booking widget tabs (Book / My Flight / Check-in): My Flight and
  // Check-in hand off to the manage page's real lookup via ?ref=.
  const [widgetTab, setWidgetTab] = useState<"book" | "flight" | "checkin">("book");
  const [retrieveRef, setRetrieveRef] = useState("");
  const widgetRef = useRef<HTMLDivElement>(null);
  // Live status board + offers + routes: all read from Skyline's own
  // API (board endpoint + search), refreshed on a timer. Nothing here
  // renders sample numbers.
  const [board, setBoard] = useState<FlightBoard | null>(null);
  const [boardLoading, setBoardLoading] = useState(true);
  const [offers, setOffers] = useState<{ origin: string; destination: string; flight: Flight }[]>([]);
  const [tripType, setTripType] = useState<"ONE_WAY" | "ROUND_TRIP">("ONE_WAY");
  const [origin, setOrigin] = useState("LOS");
  const [destination, setDestination] = useState("ABV");
  const [date, setDate] = useState(datePlus(7));
  const [returnDate, setReturnDate] = useState(datePlus(9));
  const [passengers, setPassengers] = useState(1);


  useEffect(() => {
    fetchAirports().then(setAirports);
  }, []);

  // Live board: today's departures/arrivals from the operations
  // system, refreshed every minute.
  useEffect(() => {
    let live = true;
    const loadBoard = () =>
      fetchBoard()
        .then((d) => {
          if (live) {
            setBoard(d);
            setBoardLoading(false);
          }
        })
        .catch(() => {
          if (live) setBoardLoading(false);
        });
    loadBoard();
    const id = setInterval(loadBoard, 60000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  // Best offers: the cheapest real flight on each featured route for
  // next week, straight from search — routes with no flights that day
  // simply don't appear.
  useEffect(() => {
    let live = true;
    const routes: [string, string][] = [
      ["LOS", "LHR"],
      ["LOS", "DXB"],
      ["LOS", "ACC"],
      ["ABV", "LOS"],
    ];
    Promise.all(
      routes.map(async ([o, d]) => {
        try {
          const data = await api<{ outbound: Flight[] }>(
            `/api/flights/search?origin=${o}&destination=${d}&date=${datePlus(7)}&tripType=ONE_WAY&passengers=1`,
          );
          if (!data.outbound.length) return null;
          const best = data.outbound.reduce((a, b) => (Number(a.price) <= Number(b.price) ? a : b));
          return { origin: o, destination: d, flight: best };
        } catch {
          return null;
        }
      }),
    ).then((list) => {
      if (live) setOffers(list.filter((x): x is { origin: string; destination: string; flight: Flight } => x !== null));
    });
    return () => {
      live = false;
    };
  }, []);

  function retrieve(e: React.FormEvent) {
    e.preventDefault();
    const ref = retrieveRef.trim().toUpperCase();
    if (ref) router.push(`/manage?ref=${encodeURIComponent(ref)}`);
  }

  function bookOffer(o: { origin: string; destination: string }) {
    router.push(
      searchHref({
        origin: o.origin,
        destination: o.destination,
        date: datePlus(7),
        returnDate: datePlus(9),
        tripType: "ONE_WAY",
        passengers: 1,
      }),
    );
  }

  function swap() {
    setOrigin(destination);
    setDestination(origin);
  }

  // Phase 3: the widget hands off to the dedicated /search route
  // with the search in the URL (shareable, back/refresh safe).
  function search(e: React.FormEvent) {
    e.preventDefault();
    router.push(searchHref({ origin, destination, date, returnDate, tripType, passengers }));
  }

  // Popular routes & one-way fares, computed from today's live board:
  // cheapest departure per route, with the operating aircraft.
  const routeMap = new Map<
    string,
    { origin: string; destination: string; aircraft: string | null; duration: number; price: string; currency: string }
  >();
  for (const f of board?.departures ?? []) {
    const key = `${f.origin}-${f.destination}`;
    const cur = routeMap.get(key);
    if (!cur || Number(f.price) < Number(cur.price)) {
      routeMap.set(key, {
        origin: f.origin,
        destination: f.destination,
        aircraft: f.aircraft,
        duration: f.durationMinutes,
        price: f.price,
        currency: f.currency,
      });
    }
  }
  const routeRows = [...routeMap.values()].slice(0, 8);

  const offerCategory = (o: { origin: string; destination: string }): string => {
    const dest = airports.find((a) => a.code === o.destination);
    if (dest?.country === "Nigeria") return "Domestic";
    if (dest?.country === "Ghana") return "West Africa";
    return "International";
  };

  // Cheapest live fare into each destination, from today's board
  // routes first, then this week's searched offers. Destinations
  // with neither simply invite a search — no fare is invented.
  function destinationFare(code: string): { price: string; currency: string; fromCity: string } | null {
    const route = routeRows
      .filter((r) => r.destination === code)
      .sort((a, b) => Number(a.price) - Number(b.price))[0];
    if (route) return { price: route.price, currency: route.currency, fromCity: airportCity(airports, route.origin) };
    const offer = offers.find((o) => o.destination === code);
    if (offer)
      return { price: offer.flight.price, currency: offer.flight.currency, fromCity: airportCity(airports, offer.origin) };
    return null;
  }

  // Checked-baggage allowance per cabin, mirroring the e-ticket
  // policy in backend/src/tickets.ts (baggageFor).
  const cabinBaggage: Record<FareClass, string> = {
    ECONOMY: "1 checked bag (23 kg) + 1 carry-on (7 kg)",
    PREMIUM_ECONOMY: "2 checked bags (23 kg each) + 1 carry-on (7 kg)",
    BUSINESS: "2 checked bags (32 kg each) + 1 carry-on (10 kg)",
    FIRST: "3 checked bags (32 kg each) + 1 carry-on (10 kg)",
  };

  return (
    <>
      <main className="container" id="main">
        <section className="hero">
          {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
          <img className="hero-img" src={HERO_IMAGE.src} alt={HERO_IMAGE.alt} width={1600} height={900} fetchPriority="high" decoding="async" />
          <div className="hero-copy">
            <span className="hero-pill">Book &middot; Manage &middot; Operate &middot; Grow</span>
            <h1 className="display">
              Nigeria&apos;s Wings,
              <br />
              <span>The World&apos;s Sky.</span>
            </h1>
            <p>
              From Lagos to London, Abuja to Accra — search live fares, choose your seat, check in
              online and manage your whole trip in one place.
            </p>
            <div className="hero-stats">
              <div>
                <b>{airports.length}</b>
                <span>Destinations</span>
              </div>
              {board && board.departures.length > 0 && (
                <div>
                  <b>{board.departures.length}</b>
                  <span>Flights today</span>
                </div>
              )}
              <div>
                <b>{FARE_CLASSES.length}</b>
                <span>Cabin classes</span>
              </div>
              <div>
                <b>23 kg</b>
                <span>Economy checked bag</span>
              </div>
            </div>
            <p className="hero-tagline">
              Fly smarter. <em>Manage better.</em>
            </p>
          </div>
        </section>

        <div className="widget-overlap">
        <div className="booking-widget" id="book" ref={widgetRef}>
          <div className="widget-tabs" role="tablist" aria-label="Booking widget">
            {(
              [
                ["book", "Book"],
                ["flight", "My Flight"],
                ["checkin", "Check-in"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={widgetTab === key}
                className={widgetTab === key ? "active" : ""}
                onClick={() => setWidgetTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {widgetTab !== "book" ? (
            <div className="widget-pane">
              <form className="retrieve-grid" onSubmit={retrieve}>
                <label className="field">
                  Booking reference
                  <input
                    value={retrieveRef}
                    onChange={(e) => setRetrieveRef(e.target.value)}
                    placeholder="SKY-XXXXXX"
                    required
                    autoComplete="off"
                  />
                </label>
                <button
                  type="submit"
                  className={`btn btn-auto ${widgetTab === "checkin" ? "btn-gold" : "btn-primary"}`}
                >
                  {widgetTab === "checkin" ? "Check in" : "Retrieve booking"}
                </button>
              </form>
              <p className="live-src retrieve-note">
                {widgetTab === "checkin"
                  ? "Online check-in opens 48 hours before departure and closes 60 minutes before. Enter your booking reference to continue to check-in."
                  : "Enter the reference from your confirmation to view your trip, change your flight or cancel."}
              </p>
            </div>
          ) : (
            <div className="widget-pane">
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

          <button type="submit" className="btn btn-primary">
            Search flights
          </button>
              </form>
            </div>
          )}
        </div>

        </div>

        <LiveBoard board={board} airports={airports} loading={boardLoading} />

        {offers.length > 0 && (
          <section id="offers">
            <div className="section-head section-head-row">
              <div>
                <span className="label">Hand-picked for you</span>
                <h2 className="display">Best offers this week</h2>
              </div>
              <span className="live-src section-head-note">
                Live fares from search · {formatDate(datePlus(7))}
              </span>
            </div>
            <div className="offers-grid">
              {offers.map((o) => (
                <OfferCard
                  key={`${o.origin}-${o.destination}`}
                  offer={o}
                  airports={airports}
                  category={offerCategory(o)}
                  onBook={() => bookOffer(o)}
                />
              ))}
            </div>
          </section>
        )}

        <div className="trust-strip">
          <span><span className="tick">✓</span>Seats held the moment you confirm</span>
          <span><span className="tick">✓</span>Online check-in opens 48 hours before departure</span>
          <span><span className="tick">✓</span>E-ticket with QR boarding pass</span>
          <span><span className="tick">✓</span>Manage or cancel online with your reference</span>
        </div>

        <section id="destinations">
          <div className="section-head">
            <span className="label">Where we fly</span>
            <h2 className="display">Destinations</h2>
          </div>
          <div className="dest-grid">
            {airports.map((a) => (
              <DestinationCard
                key={a.code}
                airport={a}
                fare={destinationFare(a.code)}
                href={`/destinations/${a.code.toLowerCase()}`}
              />
            ))}
          </div>
        </section>

        <section id="cabins">
          <div className="section-head">
            <span className="label">On board</span>
            <h2 className="display">Cabin classes</h2>
          </div>
          <div className="cabin-grid">
            {FARE_CLASSES.map((c) => (
              <article className="cabin-card" key={c.value}>
                {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
                <img src={CABIN_IMAGES[c.value].src} alt={CABIN_IMAGES[c.value].alt} loading="lazy" width={800} height={500} decoding="async" />
                <div className="cabin-body">
                  <h3>{c.label}</h3>
                  <p>Checked baggage: {cabinBaggage[c.value]}.</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        {routeRows.length > 0 && (
          <section>
            <div className="section-head">
              <span className="label">Live from today&apos;s schedule</span>
              <h2 className="display">Popular routes &amp; one-way fares</h2>
            </div>
            <div className="table-wrap routes-wrap" id="routes">
              <table className="data">
                <thead>
                  <tr>
                    <th scope="col">Route</th>
                    <th scope="col">Aircraft</th>
                    <th scope="col">Duration</th>
                    <th scope="col">One-way from</th>
                  </tr>
                </thead>
                <tbody>
                  {routeRows.map((r) => (
                    <tr key={`${r.origin}-${r.destination}`}>
                      <td>
                        <strong>
                          {airportCity(airports, r.origin)} → {airportCity(airports, r.destination)}
                        </strong>{" "}
                        <span className="route-codes">
                          ({r.origin} → {r.destination})
                        </span>
                      </td>
                      <td>{r.aircraft ?? "—"}</td>
                      <td>{formatDuration(r.duration)}</td>
                      <td>
                        <strong>{formatMoney(r.price, r.currency)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="table-note">
                Fares are the cheapest seats on today&apos;s live schedule for each route — search above for
                the date you want to fly.
              </p>
            </div>
          </section>
        )}

        <section className="features">
          {[
            {
              title: "A growing network",
              body: "Flights linking Lagos, Abuja, Port Harcourt, Kano and Enugu — plus Accra, London, Dubai, New York, Atlanta and Johannesburg.",
              img: EXPERIENCE_IMAGES.boarding,
            },
            {
              title: "Transparent fares",
              body: "Cabin prices are shown side by side before you book, the estimated total updates as you choose, and your seats are held the moment you confirm.",
              img: EXPERIENCE_IMAGES.baggage,
            },
            {
              title: "Manage in seconds",
              body: "Changed plans? Retrieve your booking with your reference, check in online from 48 hours before departure, or cancel in a couple of taps.",
              img: EXPERIENCE_IMAGES.checkin,
            },
          ].map((f) => (
            <article className="feature" key={f.title}>
              {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
              <img className="feature-img" src={f.img.src} alt={f.img.alt} loading="lazy" width={800} height={500} decoding="async" />
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </article>
          ))}
        </section>
      </main>
    </>
  );
}
