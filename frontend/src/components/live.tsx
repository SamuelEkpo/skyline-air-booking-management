"use client";

// Live-data building blocks for the 2026-12 redesign: the public flight
// status board and the flight progress panel. Both render ONLY data
// served by Skyline's own API (GET /api/flights/board and the flight
// records on bookings) — when a feed has nothing to show, the caller
// renders an honest empty state instead of sample rows.
//
// FlightAware enrichment is deliberately NOT wired in yet: no
// FlightAware credentials are configured, so panels are labelled as
// Skyline operations data and the progress panel says plainly that its
// position is estimated from the schedule. The board response shape
// (departures/arrivals + generatedAt) is where a FlightAware feed
// slots in later without UI changes.

import { useEffect, useRef, useState } from "react";
import { Flight, api, airportCity, formatTime, type Airport } from "../lib/api";

export type FlightBoard = {
  date: string;
  generatedAt: string;
  departures: Flight[];
  arrivals: Flight[];
};

export async function fetchBoard(date?: string): Promise<FlightBoard> {
  const qs = date ? `?date=${date}` : "";
  return api<FlightBoard>(`/api/flights/board${qs}`);
}

// Human label + pill colour for the spec's eight flight statuses.
export function statusPill(status: string): { label: string; cls: string } {
  switch (status) {
    case "SCHEDULED":
      return { label: "On time", cls: "badge-green" };
    case "BOARDING":
      return { label: "Boarding", cls: "badge-amber" };
    case "DEPARTED":
      return { label: "Departed", cls: "badge-sky" };
    case "IN_TRANSIT":
      return { label: "In transit", cls: "badge-sky" };
    case "DELAYED":
      return { label: "Delayed", cls: "badge-red" };
    case "LANDED":
      return { label: "Landed", cls: "badge-sky" };
    case "COMPLETED":
      return { label: "Completed", cls: "badge-grey" };
    case "CANCELLED":
      return { label: "Cancelled", cls: "badge-red" };
    default:
      return { label: status.replace(/_/g, " "), cls: "badge-grey" };
  }
}

export function LiveBoard({
  board,
  airports,
  loading,
}: {
  board: FlightBoard | null;
  airports: Airport[];
  loading: boolean;
}) {
  const [mode, setMode] = useState<"departures" | "arrivals">("departures");
  const rows = board ? (mode === "departures" ? board.departures : board.arrivals) : [];
  const hub = rows[0] ? (mode === "departures" ? rows[0].origin : rows[0].destination) : null;

  return (
    <div className="board-card" id="board">
      <div className="board-head">
        <span className="live-badge">
          <span className="live-dot" /> Live
        </span>
        <div>
          <h3>
            Live {mode} {hub ? `— ${airportCity(airports, hub)} (${hub})` : ""}
          </h3>
          <span className="live-src">
            Skyline Air operations
            {board ? ` · Updated ${formatTime(board.generatedAt)}` : ""}
          </span>
        </div>
        <div className="board-toggle" role="tablist" aria-label="Board mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "departures"}
            className={mode === "departures" ? "active" : ""}
            onClick={() => setMode("departures")}
          >
            Departures
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "arrivals"}
            className={mode === "arrivals" ? "active" : ""}
            onClick={() => setMode("arrivals")}
          >
            Arrivals
          </button>
        </div>
      </div>

      {loading && !board && (
        <div className="board-skeletons">
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      )}

      {board && rows.length === 0 && (
        <div className="board-empty">
          No {mode} on the board today yet — flights appear here as operations publish them.
        </div>
      )}

      {rows.length > 0 && (
        <div className="board-cols" aria-hidden="true">
          <span>Flight</span>
          <span>Route</span>
          <span>{mode === "departures" ? "Departs" : "Arrives"}</span>
          <span>Status</span>
        </div>
      )}

      {rows.slice(0, 8).map((f) => {
        const pill = statusPill(f.status);
        const time = mode === "departures" ? f.departureAt : f.arrivalAt;
        return (
          <div className="flight-row" key={`${mode}-${f.id}`}>
            <span className="fr-flight">{f.flightNumber}</span>
            <span>
              <span className="fr-route">
                {airportCity(airports, f.origin)} → {airportCity(airports, f.destination)}
              </span>
              <span className="fr-sub">
                {f.aircraft ?? f.airline} · {f.origin} → {f.destination}
              </span>
            </span>
            <span className="fr-time">{formatTime(time)}</span>
            <span className={`badge ${pill.cls}`}>{pill.label}</span>
          </div>
        );
      })}

      <div className="board-foot">
        Times and statuses come from Skyline Air&apos;s live operations system and refresh automatically.
        Live satellite tracking enrichment (FlightAware) will appear here once that feed is connected.
      </div>
    </div>
  );
}

// Schedule-based progress for one flight. Returns null for cancelled
// flights (nothing meaningful to draw).
export function flightProgress(flight: {
  departureAt: string;
  arrivalAt: string;
  status: string;
}): { fraction: number; flownLabel: string; stateLabel: string } | null {
  if (flight.status === "CANCELLED") return null;
  const dep = new Date(flight.departureAt).getTime();
  const arr = new Date(flight.arrivalAt).getTime();
  const now = Date.now();
  const total = Math.max(1, arr - dep);
  if (flight.status === "LANDED" || flight.status === "COMPLETED") {
    return { fraction: 1, flownLabel: "Flight complete", stateLabel: "Arrived" };
  }
  if (now < dep) {
    return { fraction: 0, flownLabel: "Not yet departed", stateLabel: statusPill(flight.status).label };
  }
  const fraction = Math.min(1, Math.max(0, (now - dep) / total));
  const flownMs = now - dep;
  const h = Math.floor(flownMs / 3600000);
  const m = Math.round((flownMs % 3600000) / 60000);
  return {
    fraction,
    flownLabel: `${Math.round(fraction * 100)}% · ${h}h ${m.toString().padStart(2, "0")}m flown`,
    stateLabel: statusPill(flight.status).label,
  };
}

// Point on the panel's cubic route curve at fraction t (matches the
// SVG path drawn below, so the marker sits exactly on the arc).
function arcPoint(t: number): { x: number; y: number } {
  const p0 = { x: 70, y: 170 };
  const p1 = { x: 260, y: 40 };
  const p2 = { x: 460, y: 40 };
  const p3 = { x: 650, y: 60 };
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

export function FlightProgressPanel({
  flight,
  airports,
  title,
}: {
  flight: Flight;
  airports: Airport[];
  title?: string;
}) {
  const [, setTick] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    timer.current = setInterval(() => setTick((n) => n + 1), 60000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, []);

  const progress = flightProgress(flight);
  const marker = progress ? arcPoint(progress.fraction) : { x: 70, y: 170 };

  return (
    <section className="track-panel" aria-label="Flight progress">
      <div className="track-head">
        <span className="live-badge">
          <span className="live-dot" /> Live
        </span>
        <h3>
          {title ??
            `Flight details — ${flight.flightNumber} · ${airportCity(airports, flight.origin)} → ${airportCity(airports, flight.destination)}`}
        </h3>
        <span className="live-src">Skyline Air flight data · Updated {formatTime(new Date().toISOString())}</span>
      </div>

      <div className="track-map">
        <svg viewBox="0 0 720 220" width="100%" role="img" aria-label={`Route ${flight.origin} to ${flight.destination}`}>
          <defs>
            <pattern id="track-grid" width="36" height="36" patternUnits="userSpaceOnUse">
              <path d="M36 0H0V36" fill="none" stroke="#d6e4ef" strokeWidth="1" />
            </pattern>
          </defs>
          <rect x="0" y="0" width="720" height="220" fill="url(#track-grid)" />
          <path d="M70 170 C 260 40, 460 40, 650 60" fill="none" stroke="#cbdcea" strokeWidth="3" strokeDasharray="7 7" />
          {progress && progress.fraction > 0 && (
            <path
              d="M70 170 C 260 40, 460 40, 650 60"
              fill="none"
              stroke="#0b5fa5"
              strokeWidth="3.5"
              pathLength={100}
              strokeDasharray={`${progress.fraction * 100} 100`}
            />
          )}
          <circle cx="70" cy="170" r="7" fill="#0b5fa5" />
          <circle cx="650" cy="60" r="7" fill="#f59e0b" />
          <text x="70" y="198" textAnchor="middle" fontSize="13" fontWeight="700" fill="#132638">
            {flight.origin} · {airportCity(airports, flight.origin)}
          </text>
          <text x="650" y="38" textAnchor="middle" fontSize="13" fontWeight="700" fill="#132638">
            {flight.destination} · {airportCity(airports, flight.destination)}
          </text>
          {progress && progress.fraction > 0 && progress.fraction < 1 && (
            <g>
              <circle cx={marker.x} cy={marker.y} r="17" fill="#fff" stroke="#f59e0b" strokeWidth="2.5" />
              <text x={marker.x} y={marker.y + 6} textAnchor="middle" fontSize="15">
                ✈
              </text>
              <text x={marker.x} y={marker.y - 26} textAnchor="middle" fontSize="12" fontWeight="700" fill="#132638">
                {flight.flightNumber}
                {flight.aircraft ? ` · ${flight.aircraft}` : ""}
              </text>
            </g>
          )}
        </svg>
      </div>

      {progress ? (
        <>
          <svg
            className="progress-svg"
            viewBox="0 0 100 9"
            preserveAspectRatio="none"
            role="progressbar"
            aria-label="Flight progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress.fraction * 100)}
          >
            <rect width="100" height="9" rx="4.5" fill="#e6eef4" />
            <rect width={Math.round(progress.fraction * 100)} height="9" rx="4.5" fill="#0b5fa5" />
          </svg>
          <div className="track-readouts">
            <div className="meta-tile">
              <div className="mt-label">Progress</div>
              <div className="mt-value">{progress.flownLabel}</div>
            </div>
            <div className="meta-tile">
              <div className="mt-label">Status</div>
              <div className="mt-value">{progress.stateLabel}</div>
            </div>
            <div className="meta-tile">
              <div className="mt-label">Departure</div>
              <div className="mt-value">
                {flight.origin} · {formatTime(flight.departureAt)}
              </div>
            </div>
            <div className="meta-tile">
              <div className="mt-label">Scheduled arrival</div>
              <div className="mt-value">
                {flight.destination} · {formatTime(flight.arrivalAt)}
              </div>
            </div>
          </div>
          <p className="track-note">
            Position is estimated from the flight&apos;s schedule and live status in Skyline Air&apos;s
            operations system. Live satellite tracking (FlightAware) is not connected yet — when it is,
            this panel will show the aircraft&apos;s real position, altitude and speed.
          </p>
        </>
      ) : (
        <p className="track-cancelled">
          This flight was cancelled — no progress to show. See Manage booking for your options.
        </p>
      )}
    </section>
  );
}
