"use client";

// Phase 8 (Module M) admin analytics: charts and tables fed by the
// /api/admin/reports/* endpoints, plus PDF/Excel export buttons.
//
// Everything shown is computed by the backend from the live rows at
// request time — the charts plot the report series verbatim, nothing
// is hardcoded or cached. The section loads under its own permission
// gate (reports:read): a credential without it simply doesn't see the
// section, like the other admin sections. Export buttons call the
// reports:export endpoints; a credential without that permission gets
// the API's 403 surfaced as an error message, not a fake download.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AircraftReportData,
  BookingsReportData,
  FlightsReportData,
  RefundsReportData,
  RevenueReportData,
  RoutesReportData,
  TransactionsReportData,
  REPORT_NAMES,
  ReportName,
  api,
  apiDownload,
  formatMoney,
} from "../../lib/api";

// A minimal SVG bar chart in the dashboard's palette. Values are the
// report's own series numbers; the axis is scaled to the series max.
function BarChart({ points, color = "#0e6ba8", format }: {
  points: { label: string; value: number }[];
  color?: string;
  format?: (v: number) => string;
}) {
  const max = Math.max(1, ...points.map((p) => p.value));
  const width = 640;
  const height = 180;
  const gap = 4;
  const barWidth = Math.max(3, (width - gap * (points.length + 1)) / Math.max(points.length, 1));
  if (points.length === 0) {
    return <p style={{ color: "var(--muted)", padding: "0 1.2rem" }}>No data in this period.</p>;
  }
  return (
    <div style={{ padding: "0.4rem 1.2rem 0.8rem", overflowX: "auto" }}>
      <svg viewBox={`0 0 ${width} ${height + 18}`} style={{ width: "100%", minWidth: 420 }} role="img">
        {points.map((p, i) => {
          const h = Math.max(2, (p.value / max) * height);
          const x = gap + i * (barWidth + gap);
          const y = height - h;
          return (
            <g key={`${p.label}-${i}`}>
              <rect x={x} y={y} width={barWidth} height={h} rx={2} fill={color}>
                <title>{`${p.label}: ${format ? format(p.value) : p.value}`}</title>
              </rect>
              <text x={x + barWidth / 2} y={height + 13} fontSize={8.5} fill="#5b6b7f" textAnchor="middle">
                {p.label.slice(5)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

const REPORT_LABELS: Record<ReportName, string> = {
  revenue: "Revenue",
  bookings: "Bookings",
  passengers: "Passengers",
  flights: "Flights",
  routes: "Routes",
  "aircraft-utilization": "Aircraft utilization",
  employees: "Employees",
  refunds: "Refunds",
  transactions: "Transactions",
};

export default function AnalyticsSection() {
  const [visible, setVisible] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [range, setRange] = useState("");
  const [revenue, setRevenue] = useState<RevenueReportData | null>(null);
  const [bookings, setBookings] = useState<BookingsReportData | null>(null);
  const [flights, setFlights] = useState<FlightsReportData | null>(null);
  const [routes, setRoutes] = useState<RoutesReportData | null>(null);
  const [aircraft, setAircraft] = useState<AircraftReportData | null>(null);
  const [refunds, setRefunds] = useState<RefundsReportData | null>(null);
  const [transactions, setTransactions] = useState<TransactionsReportData | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (qs: string) => {
    try {
      const r = await api<RevenueReportData>(`/api/admin/reports/revenue?granularity=day${qs}`);
      setRevenue(r);
      setVisible(true);
    } catch {
      // No reports:read on this credential — the section stays hidden.
      setVisible(false);
      return;
    }
    try { setBookings(await api<BookingsReportData>(`/api/admin/reports/bookings?${qs.slice(1)}`)); } catch { setBookings(null); }
    try { setFlights(await api<FlightsReportData>(`/api/admin/reports/flights?${qs.slice(1)}`)); } catch { setFlights(null); }
    try { setRoutes(await api<RoutesReportData>(`/api/admin/reports/routes?${qs.slice(1)}`)); } catch { setRoutes(null); }
    try { setAircraft(await api<AircraftReportData>(`/api/admin/reports/aircraft-utilization?${qs.slice(1)}`)); } catch { setAircraft(null); }
    try { setRefunds(await api<RefundsReportData>(`/api/admin/reports/refunds?${qs.slice(1)}`)); } catch { setRefunds(null); }
    try { setTransactions(await api<TransactionsReportData>(`/api/admin/reports/transactions?limit=15${qs}`)); } catch { setTransactions(null); }
  }, []);

  useEffect(() => {
    void load("");
  }, [load]);

  function applyRange(e: React.FormEvent) {
    e.preventDefault();
    const parts: string[] = [];
    if (from) parts.push(`from=${from}`);
    if (to) parts.push(`to=${to}`);
    const qs = parts.length ? `&${parts.join("&")}` : "";
    setRange(qs);
    void load(qs);
  }

  async function download(name: ReportName, format: "pdf" | "xlsx") {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiDownload(
        `/api/admin/reports/${name}/export?format=${format}${range}`,
        `skyline-${name}-report.${format}`,
      );
      setNotice(`${REPORT_LABELS[name]} report downloaded (${format.toUpperCase()}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The download failed.");
    } finally {
      setBusy(false);
    }
  }

  const revenueCurrency = useMemo(() => {
    if (!revenue) return null;
    const keys = Object.keys(revenue.totals);
    return keys.length ? keys[0] : null;
  }, [revenue]);

  const revenuePoints = useMemo(() => {
    if (!revenue || !revenueCurrency) return [];
    return revenue.series.map((row) => ({
      label: row.period,
      value: Number(row.currencies[revenueCurrency]?.collected ?? 0),
    }));
  }, [revenue, revenueCurrency]);

  const bookingPoints = useMemo(() => {
    if (!bookings) return [];
    return bookings.series.map((row) => ({ label: row.date, value: row.bookings }));
  }, [bookings]);

  if (!visible) return null;

  const pctText = (r: number | null) => (r === null ? "—" : `${(r * 100).toFixed(1)}%`);

  return (
    <>
      <section className="table-wrap" style={{ paddingBottom: "1.1rem" }}>
        <h3>Analytics &amp; reports (Module M)</h3>
        <p style={{ color: "var(--muted)", padding: "0 1.2rem" }}>
          Computed from live records for the selected period — revenue counts only payments that
          actually reached PAID; booked value is labelled separately and is not revenue.
        </p>
        {notice && <p className="notice">{notice}</p>}
        {error && <p className="error">{error}</p>}
        <form onSubmit={applyRange} style={{ display: "flex", gap: "0.6rem", alignItems: "end", padding: "0.2rem 1.2rem 0.4rem", flexWrap: "wrap" }}>
          <label>
            <span className="stat-label">From</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            <span className="stat-label">To</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button type="submit" disabled={busy}>Apply period</button>
          {(from || to) && (
            <button
              type="button"
              disabled={busy}
              onClick={() => { setFrom(""); setTo(""); setRange(""); void load(""); }}
            >
              Clear
            </button>
          )}
        </form>

        {revenue && revenueCurrency && (
          <>
            <div className="stat-grid" style={{ padding: "0.6rem 1.2rem 0" }}>
              <div className="stat-card">
                <div className="stat-label">Collected ({revenueCurrency})</div>
                <div className="stat-value">{formatMoney(revenue.totals[revenueCurrency].collected, revenueCurrency)}</div>
                <div className="stat-sub">{revenue.paymentsCount} payments reached PAID</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Refunds processed</div>
                <div className="stat-value">{formatMoney(revenue.totals[revenueCurrency].refunds, revenueCurrency)}</div>
                <div className="stat-sub">net {formatMoney(revenue.totals[revenueCurrency].net, revenueCurrency)}</div>
              </div>
              {bookings && (
                <div className="stat-card">
                  <div className="stat-label">Bookings</div>
                  <div className="stat-value">{bookings.totals.bookings}</div>
                  <div className="stat-sub">
                    cancellation rate {pctText(bookings.totals.cancellationRate)} · booked value{" "}
                    {Object.entries(bookings.totals.bookedValue).map(([c, amt]) => formatMoney(amt, c)).join(", ") || "—"} (not collected)
                  </div>
                </div>
              )}
              {flights && (
                <div className="stat-card">
                  <div className="stat-label">Occupancy</div>
                  <div className="stat-value">{pctText(flights.totals.occupancyRate)}</div>
                  <div className="stat-sub">{flights.totals.seatsSold} of {flights.totals.capacity} seats sold across {flights.totals.flights} flights</div>
                </div>
              )}
            </div>
            <h4 style={{ padding: "0.8rem 1.2rem 0" }}>Collected revenue over time ({revenueCurrency})</h4>
            <BarChart points={revenuePoints} format={(v) => formatMoney(v, revenueCurrency)} />
          </>
        )}
        <h4 style={{ padding: "0.4rem 1.2rem 0" }}>Bookings over time</h4>
        <BarChart points={bookingPoints} color="#b98a1c" />
      </section>

      {routes && routes.rows.length > 0 && (
        <section className="table-wrap">
          <h3>Top routes</h3>
          <table className="data">
            <thead>
              <tr><th>Route</th><th>Flights</th><th>Bookings</th><th>Occupancy</th><th>Collected</th></tr>
            </thead>
            <tbody>
              {routes.rows.slice(0, 10).map((r) => (
                <tr key={r.route}>
                  <td>{r.route}</td>
                  <td>{r.flights}</td>
                  <td>{r.bookings}</td>
                  <td>{pctText(r.occupancyRate)}</td>
                  <td>{Object.entries(r.collected).map(([c, amt]) => formatMoney(amt, c)).join(", ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {aircraft && (
        <section className="table-wrap">
          <h3>Aircraft utilization</h3>
          <p style={{ color: "var(--muted)", padding: "0 1.2rem" }}>
            Fleet of {aircraft.fleet.totalAircraft} aircraft · {aircraft.fleet.assignedFlights} assigned flights
            and {aircraft.fleet.unassignedFlights} unassigned in the period. Operational records only — not a
            certified maintenance system.
          </p>
          <table className="data">
            <thead>
              <tr><th>Aircraft</th><th>Status</th><th>Flights</th><th>Flight hours</th><th>Occupancy</th><th>Maintenance open / overdue</th></tr>
            </thead>
            <tbody>
              {aircraft.rows.slice(0, 10).map((a) => (
                <tr key={a.registration}>
                  <td>{a.registration} ({a.model})</td>
                  <td>{a.status}</td>
                  <td>{a.flights}</td>
                  <td>{(a.flightMinutes / 60).toFixed(1)}</td>
                  <td>{pctText(a.occupancyRate)}</td>
                  <td>{a.maintenanceOpen} / {a.maintenanceOverdue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {transactions && (
        <section className="table-wrap">
          <h3>Latest transactions</h3>
          {Object.entries(transactions.totals).map(([currency, t]) => (
            <p key={currency} style={{ color: "var(--muted)", padding: "0 1.2rem" }}>
              {currency}: inflow {formatMoney(t.inflow, currency)} · outflow {formatMoney(t.outflow, currency)} ·
              net {formatMoney(t.net, currency)} (settled money only — PENDING payments and unprocessed refunds excluded)
            </p>
          ))}
          <table className="data">
            <thead>
              <tr><th>Date</th><th>Type</th><th>Status</th><th>Amount</th><th>Description</th></tr>
            </thead>
            <tbody>
              {transactions.rows.map((t) => (
                <tr key={t.id}>
                  <td>{t.date.slice(0, 10)}</td>
                  <td>{t.type}</td>
                  <td>{t.status}</td>
                  <td>{formatMoney(t.signedAmount, t.currency)}</td>
                  <td>{t.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {refunds && (
            <p style={{ color: "var(--muted)", padding: "0.4rem 1.2rem 0" }}>
              Refund rate: {Object.entries(refunds.totals.refundRate).map(([c, r]) => `${c} ${pctText(r)}`).join(", ") || "—"}
              {" "}({refunds.totals.refunds} refunds on record, {refunds.totals.createdInPeriod} created in the period)
            </p>
          )}
        </section>
      )}

      <section className="table-wrap" style={{ paddingBottom: "1.1rem" }}>
        <h3>Export reports</h3>
        <p style={{ color: "var(--muted)", padding: "0 1.2rem" }}>
          Downloads are generated from the same computed reports as this page (same period and filters),
          and require the reports:export permission.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem", padding: "0.2rem 1.2rem 0" }}>
          {REPORT_NAMES.map((name) => (
            <div key={name} style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <span style={{ minWidth: 170 }}>{REPORT_LABELS[name]}</span>
              <button type="button" disabled={busy} onClick={() => void download(name, "pdf")}>PDF</button>
              <button type="button" disabled={busy} onClick={() => void download(name, "xlsx")}>Excel</button>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
